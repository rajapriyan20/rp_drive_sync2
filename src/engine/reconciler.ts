import {
  ConflictPolicy,
  FolderFilters,
  FolderPair,
  LocalFileSnapshot,
  ManifestEntry,
  PendingMutationPlan,
  ReconcileAction,
  RemoteFileSnapshot,
} from '../types/sync';

const MTIME_TOLERANCE_MS = 2000;

/**
 * Converts a simple glob pattern (*.tmp, node_modules/**, .git/*) into a RegExp.
 */
export function globToRegExp(pattern: string): RegExp {
  const trimmed = pattern.trim();
  const escaped = trimmed
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '::DOUBLE_STAR::')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/::DOUBLE_STAR::/g, '.*');
  if (trimmed.includes('/')) {
    return new RegExp(`^${escaped}$`, 'i');
  }
  // Match either full relative path or basename
  return new RegExp(`(^|/)${escaped}$`, 'i');
}

export function matchesExclusionFilter(
  relativePath: string,
  sizeBytes: number,
  filters: FolderFilters
): string | null {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const segments = normalized.split('/');
  const basename = segments[segments.length - 1] ?? normalized;

  if (!filters.includeHidden && segments.some((s) => s.startsWith('.') && s !== '.')) {
    return 'Hidden file excluded by filter';
  }

  for (const pattern of filters.excludePatterns) {
    const clean = pattern.trim();
    if (!clean) continue;
    const regex = globToRegExp(clean);
    if (regex.test(normalized) || regex.test(basename)) {
      return `Excluded by pattern "${clean}"`;
    }
  }

  if (filters.minFileSizeMB > 0 && sizeBytes < filters.minFileSizeMB * 1024 * 1024) {
    return `Below minimum size (${filters.minFileSizeMB} MB)`;
  }

  if (filters.maxFileSizeMB > 0 && sizeBytes > filters.maxFileSizeMB * 1024 * 1024) {
    return `Exceeds maximum size (${filters.maxFileSizeMB} MB)`;
  }

  return null;
}

/**
 * Determines whether a local file and a remote Google Drive file are already identical
 * (including files previously uploaded by other apps like DriveSync, Google Drive Desktop, or web UI).
 */
export function areFilesAlreadySynced(
  local: LocalFileSnapshot,
  remote: RemoteFileSnapshot,
  verifyMd5: boolean
): { matched: boolean; reason: string } {
  if (local.size !== remote.size) {
    return { matched: false, reason: 'File size differs' };
  }

  // If both sides have MD5 checksums, exact content comparison is authoritative!
  if (local.md5Checksum && remote.md5Checksum) {
    if (local.md5Checksum.toLowerCase() === remote.md5Checksum.toLowerCase()) {
      return { matched: true, reason: 'Matched existing Drive file via MD5 checksum & size' };
    }
    return { matched: false, reason: 'MD5 checksum differs despite identical size' };
  }

  if (verifyMd5 && remote.md5Checksum && !local.md5Checksum) {
    // Caller must compute local MD5 before treating as matched when strict verification is active
    return { matched: false, reason: 'Awaiting local MD5 verification' };
  }

  // Path + identical byte size (works across apps that don't preserve mtime on Drive)
  const timeDelta = Math.abs(local.lastModified - remote.modifiedTime);
  if (timeDelta <= MTIME_TOLERANCE_MS) {
    return { matched: true, reason: 'Matched existing Drive file via path, size & timestamp' };
  }

  return {
    matched: true,
    reason: 'Already synced in Drive (matched by path & exact byte size across apps)',
  };
}

export function buildConflictCopyPath(relativePath: string, timestampMs: number): string {
  const date = new Date(timestampMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(
    date.getHours()
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  const slashIdx = relativePath.lastIndexOf('/');
  const dir = slashIdx >= 0 ? relativePath.slice(0, slashIdx + 1) : '';
  const name = slashIdx >= 0 ? relativePath.slice(slashIdx + 1) : relativePath;
  const dotIdx = name.lastIndexOf('.');
  if (dotIdx > 0) {
    return `${dir}${name.slice(0, dotIdx)} (conflict ${stamp})${name.slice(dotIdx)}`;
  }
  return `${dir}${name} (conflict ${stamp})`;
}

export interface ReconcileInput {
  pair: FolderPair;
  localFiles: LocalFileSnapshot[];
  remoteFiles: RemoteFileSnapshot[];
  manifestEntries: ManifestEntry[];
  conflictPolicy: ConflictPolicy;
}

/**
 * Pure 3-way reconciliation engine comparing:
 *   1. Local Current State
 *   2. Remote Current State (Google Drive / WebDAV)
 *   3. Last Synced Manifest State
 *
 * Automatically detects files already synced via this app OR any other app
 * and schedules only remaining/changed files for transfer.
 */
export function reconcileFolderPair(input: ReconcileInput): PendingMutationPlan {
  const { pair, localFiles, remoteFiles, manifestEntries, conflictPolicy } = input;
  const { syncMode, filters } = pair;

  const localMap = new Map<string, LocalFileSnapshot>();
  for (const f of localFiles) {
    localMap.set(f.relativePath.replace(/\\/g, '/').replace(/^\/+/, ''), f);
  }

  const remoteMap = new Map<string, RemoteFileSnapshot>();
  for (const r of remoteFiles) {
    if (r.trashed) continue;
    remoteMap.set(r.relativePath.replace(/\\/g, '/').replace(/^\/+/, ''), r);
  }

  const manifestMap = new Map<string, ManifestEntry>();
  for (const m of manifestEntries) {
    if (m.pairId === pair.id) {
      manifestMap.set(m.relativePath.replace(/\\/g, '/').replace(/^\/+/, ''), m);
    }
  }

  const allPaths = new Set<string>([
    ...localMap.keys(),
    ...remoteMap.keys(),
    ...manifestMap.keys(),
  ]);

  const actions: ReconcileAction[] = [];

  for (const relativePath of Array.from(allPaths).sort()) {
    const local = localMap.get(relativePath);
    const remote = remoteMap.get(relativePath);
    const manifest = manifestMap.get(relativePath);

    // Check exclusion filters for active files
    const activeSize = local?.size ?? remote?.size ?? 0;
    const filterReason = matchesExclusionFilter(relativePath, activeSize, filters);
    if (filterReason) {
      if (local || remote) {
        actions.push({
          type: 'skip_filtered',
          relativePath,
          reason: filterReason,
          localFile: local,
          remoteFile: remote,
          manifest,
          isDestructive: false,
        });
      }
      continue;
    }

    const localChangedSinceManifest =
      Boolean(local && manifest) &&
      (local!.size !== manifest!.localSize ||
        Math.abs(local!.lastModified - manifest!.localMtime) > MTIME_TOLERANCE_MS ||
        (Boolean(local!.md5Checksum && manifest!.md5Checksum) &&
          local!.md5Checksum !== manifest!.md5Checksum));

    const remoteChangedSinceManifest =
      Boolean(remote && manifest) &&
      (remote!.size !== manifest!.remoteSize ||
        Math.abs(remote!.modifiedTime - manifest!.remoteMtime) > MTIME_TOLERANCE_MS ||
        (Boolean(remote!.md5Checksum && manifest!.md5Checksum) &&
          remote!.md5Checksum !== manifest!.md5Checksum));

    // CASE 1: Present on BOTH local and remote
    if (local && remote) {
      // Unchanged since last manifest -> already synced, no action needed
      if (manifest && !localChangedSinceManifest && !remoteChangedSinceManifest) {
        continue;
      }

      // Not in our manifest yet (e.g., first sync or synced previously by another app!)
      if (!manifest && filters.skipAlreadySyncedByOtherApps) {
        const matchCheck = areFilesAlreadySynced(
          local,
          remote,
          filters.verifyMd5ForExistingMatches
        );
        if (matchCheck.matched) {
          actions.push({
            type: 'adopt_existing',
            relativePath,
            reason: matchCheck.reason,
            localFile: local,
            remoteFile: remote,
            isDestructive: false,
          });
          if (syncMode === 'upload_then_delete') {
            actions.push({
              type: 'delete_local',
              relativePath,
              reason: 'Already backed up in Drive; removing local copy per Upload-then-delete mode',
              localFile: local,
              remoteFile: remote,
              isDestructive: true,
            });
          } else if (syncMode === 'download_then_delete') {
            actions.push({
              type: 'delete_remote',
              relativePath,
              reason: 'Already present locally; removing Drive copy per Download-then-delete mode',
              localFile: local,
              remoteFile: remote,
              isDestructive: true,
            });
          }
          continue;
        }
      }

      // Check directional modes first
      if (syncMode === 'upload_only' || syncMode === 'mirror') {
        if (localChangedSinceManifest || !manifest) {
          actions.push({
            type: 'upload_update',
            relativePath,
            reason: 'Local file is newer/different; updating remote file',
            localFile: local,
            remoteFile: remote,
            manifest,
            isDestructive: true, // overwrites existing remote file
          });
        }
        continue;
      }

      if (syncMode === 'upload_then_delete') {
        actions.push({
          type: 'upload_update',
          relativePath,
          reason: 'Uploading modified local file before local cleanup',
          localFile: local,
          remoteFile: remote,
          manifest,
          isDestructive: true,
        });
        actions.push({
          type: 'delete_local',
          relativePath,
          reason: 'Removing local file after verified upload',
          localFile: local,
          remoteFile: remote,
          manifest,
          isDestructive: true,
        });
        continue;
      }

      if (syncMode === 'download_only') {
        if (remoteChangedSinceManifest || !manifest) {
          actions.push({
            type: 'download_update',
            relativePath,
            reason: 'Remote file changed; updating local copy',
            localFile: local,
            remoteFile: remote,
            manifest,
            isDestructive: true,
          });
        }
        continue;
      }

      if (syncMode === 'download_then_delete') {
        actions.push({
          type: 'download_update',
          relativePath,
          reason: 'Downloading updated remote file before remote cleanup',
          localFile: local,
          remoteFile: remote,
          manifest,
          isDestructive: true,
        });
        actions.push({
          type: 'delete_remote',
          relativePath,
          reason: 'Removing Drive file after verified download',
          localFile: local,
          remoteFile: remote,
          manifest,
          isDestructive: true,
        });
        continue;
      }

      // Two-way mode reconciliation
      if (manifest && localChangedSinceManifest && !remoteChangedSinceManifest) {
        actions.push({
          type: 'upload_update',
          relativePath,
          reason: 'Modified locally since last sync',
          localFile: local,
          remoteFile: remote,
          manifest,
          isDestructive: true,
        });
        continue;
      }

      if (manifest && !localChangedSinceManifest && remoteChangedSinceManifest) {
        actions.push({
          type: 'download_update',
          relativePath,
          reason: 'Modified in Google Drive since last sync',
          localFile: local,
          remoteFile: remote,
          manifest,
          isDestructive: true,
        });
        continue;
      }

      // Both changed (or differed without manifest) -> Conflict resolution!
      if (conflictPolicy === 'keep_both') {
        actions.push({
          type: 'conflict_keep_both',
          relativePath,
          reason: 'Both local and remote changed; keeping both with timestamp suffix',
          localFile: local,
          remoteFile: remote,
          manifest,
          isDestructive: false,
        });
      } else if (conflictPolicy === 'newer_wins') {
        if (local.lastModified >= remote.modifiedTime) {
          actions.push({
            type: 'upload_update',
            relativePath,
            reason: 'Conflict resolved: local copy is newer',
            localFile: local,
            remoteFile: remote,
            manifest,
            isDestructive: true,
          });
        } else {
          actions.push({
            type: 'download_update',
            relativePath,
            reason: 'Conflict resolved: remote copy is newer',
            localFile: local,
            remoteFile: remote,
            manifest,
            isDestructive: true,
          });
        }
      } else if (conflictPolicy === 'larger_wins') {
        if (local.size >= remote.size) {
          actions.push({
            type: 'upload_update',
            relativePath,
            reason: 'Conflict resolved: local copy is larger',
            localFile: local,
            remoteFile: remote,
            manifest,
            isDestructive: true,
          });
        } else {
          actions.push({
            type: 'download_update',
            relativePath,
            reason: 'Conflict resolved: remote copy is larger',
            localFile: local,
            remoteFile: remote,
            manifest,
            isDestructive: true,
          });
        }
      } else {
        actions.push({
          type: 'skip_conflict',
          relativePath,
          reason: 'Conflict detected; skipped per policy',
          localFile: local,
          remoteFile: remote,
          manifest,
          isDestructive: false,
        });
      }
      continue;
    }

    // CASE 2: Present ONLY locally (missing on remote)
    if (local && !remote) {
      if (syncMode === 'download_only' || syncMode === 'download_then_delete') {
        continue;
      }

      // In two-way mode, if it was previously synced and is now gone from Drive (and unmodified locally), propagate deletion!
      if (syncMode === 'two_way' && manifest && !localChangedSinceManifest) {
        actions.push({
          type: 'delete_local',
          relativePath,
          reason: 'Deleted in Google Drive since last sync',
          localFile: local,
          manifest,
          isDestructive: true,
        });
        continue;
      }

      actions.push({
        type: 'upload_new',
        relativePath,
        reason: manifest
          ? 'Local file modified after remote deletion; re-uploading'
          : 'New local file not yet in Google Drive',
        localFile: local,
        manifest,
        isDestructive: false,
      });

      if (syncMode === 'upload_then_delete') {
        actions.push({
          type: 'delete_local',
          relativePath,
          reason: 'Removing local file after verified upload',
          localFile: local,
          manifest,
          isDestructive: true,
        });
      }
      continue;
    }

    // CASE 3: Present ONLY remotely (missing locally)
    if (!local && remote) {
      if (syncMode === 'upload_only' || syncMode === 'upload_then_delete') {
        continue;
      }

      if (syncMode === 'mirror') {
        actions.push({
          type: 'delete_remote',
          relativePath,
          reason: 'Removed locally; deleting remote file to keep exact mirror',
          remoteFile: remote,
          manifest,
          isDestructive: true,
        });
        continue;
      }

      // In two-way mode, if it existed in manifest and remote wasn't modified, propagate deletion to Drive!
      if (syncMode === 'two_way' && manifest && !remoteChangedSinceManifest) {
        actions.push({
          type: 'delete_remote',
          relativePath,
          reason: 'Deleted on device since last sync',
          remoteFile: remote,
          manifest,
          isDestructive: true,
        });
        continue;
      }

      actions.push({
        type: 'download_new',
        relativePath,
        reason: manifest
          ? 'Remote file modified after local deletion; re-downloading'
          : 'New file in Google Drive not yet on device',
        remoteFile: remote,
        manifest,
        isDestructive: false,
      });

      if (syncMode === 'download_then_delete') {
        actions.push({
          type: 'delete_remote',
          relativePath,
          reason: 'Removing Drive file after verified download',
          remoteFile: remote,
          manifest,
          isDestructive: true,
        });
      }
    }
  }

  let uploadsCount = 0;
  let overwritesCount = 0;
  let downloadsCount = 0;
  let localDeletesCount = 0;
  let remoteDeletesCount = 0;
  let alreadySyncedCount = 0;
  let skippedCount = 0;

  for (const a of actions) {
    if (a.type === 'upload_new') uploadsCount++;
    else if (a.type === 'upload_update') {
      uploadsCount++;
      overwritesCount++;
    } else if (a.type === 'download_new') downloadsCount++;
    else if (a.type === 'download_update') {
      downloadsCount++;
      overwritesCount++;
    } else if (a.type === 'delete_local') localDeletesCount++;
    else if (a.type === 'delete_remote') remoteDeletesCount++;
    else if (a.type === 'adopt_existing') alreadySyncedCount++;
    else if (a.type === 'skip_filtered' || a.type === 'skip_conflict') skippedCount++;
    else if (a.type === 'conflict_keep_both') {
      uploadsCount++;
      downloadsCount++;
    }
  }

  return {
    pair,
    actions,
    uploadsCount,
    overwritesCount,
    downloadsCount,
    localDeletesCount,
    remoteDeletesCount,
    alreadySyncedCount,
    skippedCount,
  };
}
