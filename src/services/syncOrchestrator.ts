import { alignChunkSizeBytes, formatBytes } from '../engine/chunking';
import { applyTransferMutationToIndex } from '../engine/folderIndex';
import { computeBlobMD5 } from '../engine/md5';
import { runParallelPool } from '../engine/parallelPool';
import { buildConflictCopyPath, reconcileFolderPair } from '../engine/reconciler';
import { pruneCompletedQueueActions } from '../engine/savedQueue';
import {
  ActiveFileTransfer,
  AppSettings,
  CloudAccount,
  FolderIndexSnapshot,
  FolderPair,
  LiveSyncProgress,
  ManifestEntry,
  PendingMutationPlan,
  RecentChangesSummary,
  ReconcileAction,
  SavedPairQueue,
  SavedSyncQueue,
  SyncLogEntry,
  TransferCheckpoint,
} from '../types/sync';
import { getAccessToken } from './auth';
import { sanitizeRelativePath } from './crypto';
import {
  clearSyncQueue,
  deleteCheckpoint,
  deleteManifestKey,
  getDirectoryHandle,
  getFolderIndex,
  saveCheckpoint,
  saveFolderIndex,
  saveManifestEntries,
  saveSyncQueue,
} from './db';
import {
  deleteDriveFile,
  downloadDriveFileChunked,
  ensureDriveFolderPath,
  isDriveAuthExpiredError,
  listDriveFilesRecursive,
  resumableUploadFile,
} from './driveApi';
import {
  deleteLocalFile,
  ensureDirectoryPermission,
  getMobileFolderFiles,
  openLocalFileWritable,
  readLocalFileByRelativePath,
  scanLocalDirectory,
  scanMobileSelectedFiles,
  scanMobileSelectedFilesAsync,
  triggerBrowserDownload,
} from './localFs';

export interface PairExecutionContext {
  pair: FolderPair;
  accessToken: string;
  dirHandle?: FileSystemDirectoryHandle;
  fileHandles: Map<string, FileSystemFileHandle>;
  mobileFiles?: Map<string, File>;
  folderIdMap: Map<string, string>;
  plan: PendingMutationPlan;
  folderIndex?: FolderIndexSnapshot;
  scannedLocalCount?: number;
  scannedRemoteCount?: number;
}

export type LiveProgressPatch = Partial<LiveSyncProgress> & {
  logEvent?: string;
};

export interface SyncRunCallbacks {
  onLog: (entry: SyncLogEntry) => void;
  onCheckpointUpdate: (checkpoint: TransferCheckpoint) => void;
  onCheckpointRemoved: (transferId: string) => void;
  onStatusMessage: (message: string) => void;
  onLiveProgress?: (patch: LiveProgressPatch) => void;
  onSummaryUpdate?: (summary: RecentChangesSummary) => void;
  onSavedQueueChange?: (queue: SavedSyncQueue | null) => void;
  onFolderIndexUpdate?: (index: FolderIndexSnapshot) => void;
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Phase 1: Scan real on-device folders & live Google Drive folders for all target pairs
 * and compute a 3-way reconciliation plan. Persists an encrypted on-device folder index
 * immediately after each scan phase so app reloads never need to re-scan from scratch.
 */
export async function buildSyncPlans(opts: {
  pairs: FolderPair[];
  accounts: CloudAccount[];
  manifest: ManifestEntry[];
  settings: AppSettings;
  signal?: AbortSignal;
  allowPermissionPrompt?: boolean;
  onProgress?: (message: string) => void;
  onLiveProgress?: (patch: LiveProgressPatch) => void;
  onFolderIndexUpdate?: (index: FolderIndexSnapshot) => void;
  onSavedQueueChange?: (queue: SavedSyncQueue | null) => void;
}): Promise<{ contexts: PairExecutionContext[]; errors: SyncLogEntry[] }> {
  const {
    pairs,
    accounts,
    manifest,
    settings,
    signal,
    allowPermissionPrompt = true,
    onProgress,
    onLiveProgress,
    onFolderIndexUpdate,
    onSavedQueueChange,
  } = opts;
  const contexts: PairExecutionContext[] = [];
  const errors: SyncLogEntry[] = [];
  const accountMap = new Map(accounts.map((a) => [a.id, a]));

  for (let pairIdx = 0; pairIdx < pairs.length; pairIdx++) {
    const pair = pairs[pairIdx];
    if (signal?.aborted) throw new DOMException('Sync paused', 'AbortError');
    onProgress?.(`Scanning "${pair.name}"...`);
    onLiveProgress?.({
      phase: 'scanning_local',
      pairName: pair.name,
      pairIndex: pairIdx + 1,
      totalPairs: pairs.length,
      headline: `Scanning device folder "${pair.name}"`,
      currentItem: pair.localPath,
      localFilesScanned: 0,
      localFilesExpected: undefined,
      localBytesScanned: 0,
      remoteFilesScanned: 0,
      remoteFoldersScanned: 0,
      checksumsCompleted: 0,
      checksumsTotal: 0,
      logEvent: `Starting scan for "${pair.name}"`,
    });

    const account = accountMap.get(pair.accountId);
    if (!account) {
      errors.push({
        id: makeId('err'),
        sessionId: 'planning',
        pairId: pair.id,
        pairName: pair.name,
        kind: 'error',
        title: 'Account required',
        subtitle: 'Sign in with Google Drive before syncing this folder pair.',
        filePath: pair.remotePath,
        timestamp: new Date().toISOString(),
        severity: 'error',
      });
      continue;
    }

    const accessToken = getAccessToken(account.email);
    if (!accessToken) {
      errors.push({
        id: makeId('err'),
        sessionId: 'planning',
        pairId: pair.id,
        pairName: pair.name,
        kind: 'error',
        title: 'Session expired',
        subtitle: `Reconnect Google Drive (${account.email}) to authorize this sync cycle.`,
        filePath: pair.remotePath,
        timestamp: new Date().toISOString(),
        severity: 'error',
      });
      continue;
    }

    const dirHandle = pair.localHandleKey
      ? await getDirectoryHandle(pair.localHandleKey)
      : undefined;
    const mobileSelection = getMobileFolderFiles(pair.id);

    if (!dirHandle && !mobileSelection) {
      errors.push({
        id: makeId('err'),
        sessionId: 'planning',
        pairId: pair.id,
        pairName: pair.name,
        kind: 'error',
        title: 'Local folder not linked',
        subtitle:
          'Select a local folder on your device in Synced folders before running sync.',
        filePath: pair.localPath,
        timestamp: new Date().toISOString(),
        severity: 'error',
      });
      continue;
    }

    try {
      let localScan;
      if (dirHandle) {
        const permStatus = await ensureDirectoryPermission(
          dirHandle,
          pair.syncMode === 'upload_only' ? 'read' : 'readwrite',
          { allowPrompt: allowPermissionPrompt }
        );
        if (permStatus === 'needs_user_activation') {
          errors.push({
            id: makeId('err'),
            sessionId: 'planning',
            pairId: pair.id,
            pairName: pair.name,
            kind: 'error',
            title: 'Folder permission needed',
            subtitle: `Browser security requires a quick tap to re-authorize local folder "${pair.localPath}" after an app update or refresh. Tap Resume sync to grant access.`,
            filePath: pair.localPath,
            timestamp: new Date().toISOString(),
            severity: 'warning',
          });
          continue;
        }
        if (permStatus === 'denied') {
          throw new Error(`Permission denied for local folder "${pair.localPath}"`);
        }
        localScan = await scanLocalDirectory(dirHandle, signal, (info) => {
          onProgress?.(
            `Scanning device "${pair.name}" (${info.filesFound.toLocaleString()} files)...`
          );
          onLiveProgress?.({
            phase: 'scanning_local',
            headline: `Scanning device folder "${pair.name}"`,
            localFilesScanned: info.filesFound,
            localFilesExpected: info.totalExpected,
            localBytesScanned: info.bytesFound,
            currentItem: info.currentItem,
          });
        });
      } else {
        localScan = await scanMobileSelectedFilesAsync(
          mobileSelection!.files,
          signal,
          (info) => {
            onProgress?.(
              `Indexing phone files (${info.filesFound.toLocaleString()}/${(info.totalExpected || info.filesFound).toLocaleString()})...`
            );
            onLiveProgress?.({
              phase: 'scanning_local',
              headline: `Indexing device folder "${pair.name}"`,
              localFilesScanned: info.filesFound,
              localFilesExpected: info.totalExpected,
              localBytesScanned: info.bytesFound,
              currentItem: info.currentItem,
            });
          }
        );
      }

      const localTotalBytes = localScan.snapshots.reduce((acc, f) => acc + f.size, 0);
      const localScannedAt = new Date().toISOString();
      let pairIndex: FolderIndexSnapshot = {
        pairId: pair.id,
        pairName: pair.name,
        remoteFolderId: pair.remoteFolderId || 'root',
        localFiles: localScan.snapshots,
        localScanComplete: true,
        localScannedAt,
        remoteScanComplete: false,
        updatedAt: localScannedAt,
      };
      await saveFolderIndex(pairIndex);
      onFolderIndexUpdate?.(pairIndex);

      onLiveProgress?.({
        phase: 'scanning_remote',
        headline: `Scanning Google Drive "${pair.remotePath}"`,
        localFilesScanned: localScan.snapshots.length,
        localFilesExpected: localScan.snapshots.length,
        localBytesScanned: localTotalBytes,
        remoteFilesScanned: 0,
        remoteFoldersScanned: 0,
        currentItem: pair.remotePath || '/',
        logEvent: `Saved device index (${localScan.snapshots.length.toLocaleString()} files, ${formatBytes(localTotalBytes)})`,
      });
      onProgress?.(`Scanning Google Drive "${pair.remotePath}"...`);

      let lastRemoteLogCount = 0;
      const remoteScan = await listDriveFilesRecursive(
        accessToken,
        pair.remoteFolderId || 'root',
        signal,
        (info) => {
          onProgress?.(
            `Scanning Google Drive (${info.filesFound.toLocaleString()} files in ${info.foldersScanned} folders)...`
          );
          const shouldLogMilestone = info.filesFound - lastRemoteLogCount >= 1000;
          if (shouldLogMilestone) {
            lastRemoteLogCount = info.filesFound;
          }
          onLiveProgress?.({
            phase: 'scanning_remote',
            headline: `Scanning Google Drive "${pair.remotePath}"`,
            remoteFilesScanned: info.filesFound,
            remoteFoldersScanned: info.foldersScanned,
            currentItem:
              info.currentFolder === '/'
                ? pair.remotePath || '/'
                : `${pair.remotePath.replace(/\/+$/, '')}/${info.currentFolder}`,
            logEvent: shouldLogMilestone
              ? `Listed ${info.filesFound.toLocaleString()} Google Drive files (${info.foldersScanned} folders)`
              : undefined,
          });
        }
      );

      // Sanitize remote paths before reconciliation
      const safeRemoteFiles = remoteScan.files
        .map((rf) => {
          try {
            return { ...rf, relativePath: sanitizeRelativePath(rf.relativePath) };
          } catch {
            return null;
          }
        })
        .filter((f): f is NonNullable<typeof f> => Boolean(f));

      const remoteScannedAt = new Date().toISOString();
      pairIndex = {
        ...pairIndex,
        remoteFiles: safeRemoteFiles,
        remoteFolderIdEntries: Array.from(remoteScan.folderIdMap.entries()),
        remoteScanComplete: true,
        remoteScannedAt,
        updatedAt: remoteScannedAt,
      };
      await saveFolderIndex(pairIndex);
      onFolderIndexUpdate?.(pairIndex);

      onLiveProgress?.({
        remoteFilesScanned: safeRemoteFiles.length,
        logEvent: `Saved Drive index (${safeRemoteFiles.length.toLocaleString()} files across ${remoteScan.folderIdMap.size.toLocaleString()} folder(s))`,
      });

      // Compute streaming MD5 on-device ONLY for files matching existing Drive path & size
      const shouldVerifyMd5 =
        pair.filters.verifyMd5ForExistingMatches || settings.verifyMd5Default;
      if (shouldVerifyMd5 && pair.filters.skipAlreadySyncedByOtherApps) {
        const remoteByPath = new Map(safeRemoteFiles.map((f) => [f.relativePath, f]));
        const candidates = localScan.snapshots.filter((lf) => {
          const rf = remoteByPath.get(lf.relativePath);
          return Boolean(rf && rf.size === lf.size && rf.md5Checksum);
        });

        if (candidates.length > 0) {
          onLiveProgress?.({
            phase: 'verifying_checksums',
            headline: `Verifying MD5 checksums on-device (${pair.name})`,
            checksumsCompleted: 0,
            checksumsTotal: candidates.length,
            logEvent: `Verifying MD5 checksums for ${candidates.length.toLocaleString()} matching file(s)`,
          });

          for (let i = 0; i < candidates.length; i++) {
            if (signal?.aborted) throw new DOMException('Sync paused', 'AbortError');
            const lf = candidates[i];
            let blob: Blob | undefined;
            const fh = localScan.fileHandles.get(lf.relativePath);
            if (fh) {
              blob = await fh.getFile();
            } else if (localScan.mobileFiles?.has(lf.relativePath)) {
              blob = localScan.mobileFiles.get(lf.relativePath);
            }
            if (blob) {
              onProgress?.(
                `Verifying MD5 (${i + 1}/${candidates.length}): ${lf.name}...`
              );
              onLiveProgress?.({
                phase: 'verifying_checksums',
                checksumsCompleted: i,
                checksumsTotal: candidates.length,
                currentItem: `${lf.relativePath} (${formatBytes(lf.size)})`,
              });
              lf.md5Checksum = await computeBlobMD5(blob);
            }
            onLiveProgress?.({
              checksumsCompleted: i + 1,
              checksumsTotal: candidates.length,
            });
          }
        }
      }

      onProgress?.(`Comparing local & cloud files for "${pair.name}"...`);
      onLiveProgress?.({
        phase: 'comparing',
        headline: `Comparing "${pair.name}" changes`,
        currentItem: `Reconciling ${localScan.snapshots.length.toLocaleString()} local vs ${safeRemoteFiles.length.toLocaleString()} cloud files...`,
      });

      const plan = reconcileFolderPair({
        pair,
        localFiles: localScan.snapshots,
        remoteFiles: safeRemoteFiles,
        manifestEntries: manifest,
        conflictPolicy: settings.conflictPolicy,
      });

      onLiveProgress?.({
        actionsTotal: plan.actions.length,
        logEvent: `Plan ready: ${plan.uploadsCount + plan.overwritesCount} upload, ${plan.downloadsCount} download, ${plan.alreadySyncedCount} already synced`,
      });

      contexts.push({
        pair,
        accessToken,
        dirHandle,
        fileHandles: localScan.fileHandles,
        mobileFiles: localScan.mobileFiles,
        folderIdMap: remoteScan.folderIdMap,
        plan,
        folderIndex: pairIndex,
        scannedLocalCount: localScan.snapshots.length,
        scannedRemoteCount: safeRemoteFiles.length,
      });
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        throw err;
      }
      errors.push({
        id: makeId('err'),
        sessionId: 'planning',
        pairId: pair.id,
        pairName: pair.name,
        kind: 'error',
        title: 'Scan error',
        subtitle: err instanceof Error ? err.message : 'Unable to scan folder pair',
        filePath: pair.remotePath,
        timestamp: new Date().toISOString(),
        severity: 'error',
      });
    }
  }

  // Persist remaining actions immediately so a reload during confirmation or transfer startup never loses the scan
  const nonEmptySavedPairs: SavedPairQueue[] = contexts
    .filter((c) => c.plan.actions.length > 0)
    .map((c) => ({
      pairId: c.pair.id,
      pairName: c.pair.name,
      remoteFolderId: c.pair.remoteFolderId || 'root',
      folderIdEntries: Array.from(c.folderIdMap.entries()),
      remainingActions: c.plan.actions,
      scannedLocalCount: c.scannedLocalCount ?? c.plan.actions.length,
      scannedRemoteCount: c.scannedRemoteCount ?? 0,
    }));
  if (nonEmptySavedPairs.length > 0) {
    const nowIso = new Date().toISOString();
    const initialQueue: SavedSyncQueue = {
      createdAt: nowIso,
      updatedAt: nowIso,
      pairs: nonEmptySavedPairs,
    };
    await saveSyncQueue(initialQueue);
    onSavedQueueChange?.(initialQueue);
  }

  return { contexts, errors };
}

/**
 * Rebuilds reconciliation plans directly from the encrypted on-device folder index
 * stored in IndexedDB — completely skipping the slow device directory scan!
 * If the remote Google Drive index wasn't finished yet (e.g. reloaded mid-Drive-scan),
 * it finishes only the Drive scan and saves it.
 */
export async function buildSyncPlansFromIndex(opts: {
  pairs: FolderPair[];
  indexesByPair: Record<string, FolderIndexSnapshot>;
  accounts: CloudAccount[];
  manifest: ManifestEntry[];
  settings: AppSettings;
  signal?: AbortSignal;
  allowPermissionPrompt?: boolean;
  onProgress?: (message: string) => void;
  onLiveProgress?: (patch: LiveProgressPatch) => void;
  onFolderIndexUpdate?: (index: FolderIndexSnapshot) => void;
  onSavedQueueChange?: (queue: SavedSyncQueue | null) => void;
}): Promise<{ contexts: PairExecutionContext[]; errors: SyncLogEntry[] }> {
  const {
    pairs,
    indexesByPair,
    accounts,
    manifest,
    settings,
    signal,
    allowPermissionPrompt = true,
    onProgress,
    onLiveProgress,
    onFolderIndexUpdate,
    onSavedQueueChange,
  } = opts;

  const contexts: PairExecutionContext[] = [];
  const errors: SyncLogEntry[] = [];
  const accountMap = new Map(accounts.map((a) => [a.id, a]));

  for (let pairIdx = 0; pairIdx < pairs.length; pairIdx++) {
    const pair = pairs[pairIdx];
    if (signal?.aborted) throw new DOMException('Sync paused', 'AbortError');
    const cachedIndex = indexesByPair[pair.id];
    if (!cachedIndex || !cachedIndex.localScanComplete) continue;

    const account = accountMap.get(pair.accountId);
    if (!account) {
      errors.push({
        id: makeId('err'),
        sessionId: 'index-plan',
        pairId: pair.id,
        pairName: pair.name,
        kind: 'error',
        title: 'Account required',
        subtitle: 'Sign in with Google Drive before syncing this folder pair.',
        filePath: pair.remotePath,
        timestamp: new Date().toISOString(),
        severity: 'error',
      });
      continue;
    }

    const accessToken = getAccessToken(account.email);
    if (!accessToken) {
      errors.push({
        id: makeId('err'),
        sessionId: 'index-plan',
        pairId: pair.id,
        pairName: pair.name,
        kind: 'error',
        title: 'Session expired',
        subtitle: `Reconnect Google Drive (${account.email}) to continue syncing.`,
        filePath: pair.remotePath,
        timestamp: new Date().toISOString(),
        severity: 'error',
      });
      continue;
    }

    const dirHandle = pair.localHandleKey
      ? await getDirectoryHandle(pair.localHandleKey)
      : undefined;
    const mobileSelection = getMobileFolderFiles(pair.id);

    if (!dirHandle && !mobileSelection) {
      errors.push({
        id: makeId('err'),
        sessionId: 'index-plan',
        pairId: pair.id,
        pairName: pair.name,
        kind: 'error',
        title: 'Local folder needs re-selection',
        subtitle:
          'Your browser cleared the temporary phone file selection after reload. Re-select the folder in Synced folders — finished files are already remembered and will be skipped.',
        filePath: pair.localPath,
        timestamp: new Date().toISOString(),
        severity: 'warning',
      });
      continue;
    }

    if (dirHandle) {
      const permStatus = await ensureDirectoryPermission(
        dirHandle,
        pair.syncMode === 'upload_only' ? 'read' : 'readwrite',
        { allowPrompt: allowPermissionPrompt }
      );
      if (permStatus === 'needs_user_activation') {
        errors.push({
          id: makeId('err'),
          sessionId: 'index-plan',
          pairId: pair.id,
          pairName: pair.name,
          kind: 'error',
          title: 'Folder permission needed',
          subtitle: `Browser security requires a quick tap to re-authorize local folder "${pair.localPath}" after an app update. Tap Resume sync to continue.`,
          filePath: pair.localPath,
          timestamp: new Date().toISOString(),
          severity: 'warning',
        });
        continue;
      }
      if (permStatus === 'denied') {
        errors.push({
          id: makeId('err'),
          sessionId: 'index-plan',
          pairId: pair.id,
          pairName: pair.name,
          kind: 'error',
          title: 'Permission denied',
          subtitle: `Permission denied for local folder "${pair.localPath}".`,
          filePath: pair.localPath,
          timestamp: new Date().toISOString(),
          severity: 'error',
        });
        continue;
      }
    }

    let mobileFiles: Map<string, File> | undefined;
    if (!dirHandle && mobileSelection) {
      mobileFiles = scanMobileSelectedFiles(mobileSelection.files).mobileFiles;
    }

    const localTotalBytes = cachedIndex.localFiles.reduce((acc, f) => acc + f.size, 0);
    let workingIndex = cachedIndex;
    let safeRemoteFiles = cachedIndex.remoteFiles ?? [];
    let folderIdMap = new Map<string, string>(cachedIndex.remoteFolderIdEntries ?? []);

    if (!cachedIndex.remoteScanComplete || !cachedIndex.remoteFiles) {
      onLiveProgress?.({
        phase: 'scanning_remote',
        pairName: pair.name,
        pairIndex: pairIdx + 1,
        totalPairs: pairs.length,
        headline: `Using saved device index · scanning Drive "${pair.remotePath}"`,
        localFilesScanned: cachedIndex.localFiles.length,
        localFilesExpected: cachedIndex.localFiles.length,
        localBytesScanned: localTotalBytes,
        remoteFilesScanned: 0,
        remoteFoldersScanned: 0,
        currentItem: pair.remotePath || '/',
        logEvent: `Loaded device index (${cachedIndex.localFiles.length.toLocaleString()} files) — skipped device scan`,
      });
      onProgress?.(`Using saved device index · scanning Google Drive "${pair.remotePath}"...`);

      const remoteScan = await listDriveFilesRecursive(
        accessToken,
        pair.remoteFolderId || 'root',
        signal,
        (info) => {
          onProgress?.(
            `Scanning Google Drive (${info.filesFound.toLocaleString()} files in ${info.foldersScanned} folders)...`
          );
          onLiveProgress?.({
            phase: 'scanning_remote',
            headline: `Using saved device index · scanning Drive "${pair.remotePath}"`,
            remoteFilesScanned: info.filesFound,
            remoteFoldersScanned: info.foldersScanned,
            currentItem:
              info.currentFolder === '/'
                ? pair.remotePath || '/'
                : `${pair.remotePath.replace(/\/+$/, '')}/${info.currentFolder}`,
          });
        }
      );

      safeRemoteFiles = remoteScan.files
        .map((rf) => {
          try {
            return { ...rf, relativePath: sanitizeRelativePath(rf.relativePath) };
          } catch {
            return null;
          }
        })
        .filter((f): f is NonNullable<typeof f> => Boolean(f));
      folderIdMap = remoteScan.folderIdMap;

      const remoteScannedAt = new Date().toISOString();
      workingIndex = {
        ...cachedIndex,
        remoteFiles: safeRemoteFiles,
        remoteFolderIdEntries: Array.from(folderIdMap.entries()),
        remoteScanComplete: true,
        remoteScannedAt,
        updatedAt: remoteScannedAt,
      };
      await saveFolderIndex(workingIndex);
      onFolderIndexUpdate?.(workingIndex);
    } else {
      onLiveProgress?.({
        phase: 'comparing',
        pairName: pair.name,
        pairIndex: pairIdx + 1,
        totalPairs: pairs.length,
        headline: `Comparing saved index for "${pair.name}"`,
        localFilesScanned: cachedIndex.localFiles.length,
        localFilesExpected: cachedIndex.localFiles.length,
        localBytesScanned: localTotalBytes,
        remoteFilesScanned: safeRemoteFiles.length,
        remoteFoldersScanned: folderIdMap.size,
        currentItem: `Loaded ${cachedIndex.localFiles.length.toLocaleString()} indexed device files (skipped scan)`,
        logEvent: `Loaded saved on-device index (${cachedIndex.localFiles.length.toLocaleString()} device · ${safeRemoteFiles.length.toLocaleString()} Drive files)`,
      });
    }

    const plan = reconcileFolderPair({
      pair,
      localFiles: workingIndex.localFiles,
      remoteFiles: safeRemoteFiles,
      manifestEntries: manifest,
      conflictPolicy: settings.conflictPolicy,
    });

    contexts.push({
      pair,
      accessToken,
      dirHandle,
      fileHandles: new Map(),
      mobileFiles,
      folderIdMap,
      plan,
      folderIndex: workingIndex,
      scannedLocalCount: workingIndex.localFiles.length,
      scannedRemoteCount: safeRemoteFiles.length,
    });
  }

  const nonEmptySavedPairs: SavedPairQueue[] = contexts
    .filter((c) => c.plan.actions.length > 0)
    .map((c) => ({
      pairId: c.pair.id,
      pairName: c.pair.name,
      remoteFolderId: c.pair.remoteFolderId || 'root',
      folderIdEntries: Array.from(c.folderIdMap.entries()),
      remainingActions: c.plan.actions,
      scannedLocalCount: c.scannedLocalCount ?? c.plan.actions.length,
      scannedRemoteCount: c.scannedRemoteCount ?? 0,
    }));
  if (nonEmptySavedPairs.length > 0) {
    const nowIso = new Date().toISOString();
    const initialQueue: SavedSyncQueue = {
      createdAt: nowIso,
      updatedAt: nowIso,
      pairs: nonEmptySavedPairs,
    };
    await saveSyncQueue(initialQueue);
    onSavedQueueChange?.(initialQueue);
  }

  return { contexts, errors };
}

/**
 * Reconstructs execution contexts directly from a persisted earlier scan queue,
 * skipping the full device + Google Drive directory scan completely.
 */
export async function hydrateContextsFromSavedQueue(opts: {
  queue: SavedSyncQueue;
  pairs: FolderPair[];
  accounts: CloudAccount[];
  manifest: ManifestEntry[];
  allowPermissionPrompt?: boolean;
}): Promise<{
  contexts: PairExecutionContext[];
  errors: SyncLogEntry[];
  prunedQueue: SavedSyncQueue | null;
}> {
  const { queue, pairs, accounts, manifest, allowPermissionPrompt = true } = opts;
  const prunedQueue = pruneCompletedQueueActions(queue, manifest);
  if (!prunedQueue) {
    return { contexts: [], errors: [], prunedQueue: null };
  }

  const pairMap = new Map(pairs.map((p) => [p.id, p]));
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const contexts: PairExecutionContext[] = [];
  const errors: SyncLogEntry[] = [];

  for (const savedPair of prunedQueue.pairs) {
    const pair = pairMap.get(savedPair.pairId);
    if (!pair) continue;

    const account = accountMap.get(pair.accountId);
    if (!account) {
      errors.push({
        id: makeId('err'),
        sessionId: 'resume',
        pairId: pair.id,
        pairName: pair.name,
        kind: 'error',
        title: 'Account required',
        subtitle: 'Sign in with Google Drive before resuming this folder pair.',
        filePath: pair.remotePath,
        timestamp: new Date().toISOString(),
        severity: 'error',
      });
      continue;
    }

    const accessToken = getAccessToken(account.email);
    if (!accessToken) {
      errors.push({
        id: makeId('err'),
        sessionId: 'resume',
        pairId: pair.id,
        pairName: pair.name,
        kind: 'error',
        title: 'Session expired',
        subtitle: `Reconnect Google Drive (${account.email}) to resume syncing.`,
        filePath: pair.remotePath,
        timestamp: new Date().toISOString(),
        severity: 'error',
      });
      continue;
    }

    const dirHandle = pair.localHandleKey
      ? await getDirectoryHandle(pair.localHandleKey)
      : undefined;
    const mobileSelection = getMobileFolderFiles(pair.id);

    if (!dirHandle && !mobileSelection) {
      errors.push({
        id: makeId('err'),
        sessionId: 'resume',
        pairId: pair.id,
        pairName: pair.name,
        kind: 'error',
        title: 'Local folder needs re-selection',
        subtitle:
          'Your browser cleared the temporary phone file selection after reload. Re-select the folder in Synced folders — finished files are already remembered and will be skipped.',
        filePath: pair.localPath,
        timestamp: new Date().toISOString(),
        severity: 'warning',
      });
      continue;
    }

    if (dirHandle) {
      const permStatus = await ensureDirectoryPermission(
        dirHandle,
        pair.syncMode === 'upload_only' ? 'read' : 'readwrite',
        { allowPrompt: allowPermissionPrompt }
      );
      if (permStatus === 'needs_user_activation') {
        errors.push({
          id: makeId('err'),
          sessionId: 'resume',
          pairId: pair.id,
          pairName: pair.name,
          kind: 'error',
          title: 'Folder permission needed',
          subtitle: `Browser security requires a quick tap to re-authorize local folder "${pair.localPath}" after an app update. Tap Resume sync to continue.`,
          filePath: pair.localPath,
          timestamp: new Date().toISOString(),
          severity: 'warning',
        });
        continue;
      }
      if (permStatus === 'denied') {
        errors.push({
          id: makeId('err'),
          sessionId: 'resume',
          pairId: pair.id,
          pairName: pair.name,
          kind: 'error',
          title: 'Permission denied',
          subtitle: `Permission denied for local folder "${pair.localPath}".`,
          filePath: pair.localPath,
          timestamp: new Date().toISOString(),
          severity: 'error',
        });
        continue;
      }
    }

    let mobileFiles: Map<string, File> | undefined;
    if (!dirHandle && mobileSelection) {
      mobileFiles = scanMobileSelectedFiles(mobileSelection.files).mobileFiles;
    }

    const actions = savedPair.remainingActions;
    const plan: PendingMutationPlan = {
      pair: { ...pair, remoteFolderId: savedPair.remoteFolderId || pair.remoteFolderId },
      actions,
      uploadsCount: actions.filter(
        (a) => a.type === 'upload_new' || a.type === 'conflict_keep_both'
      ).length,
      overwritesCount: actions.filter(
        (a) => a.type === 'upload_update' || a.type === 'download_update'
      ).length,
      downloadsCount: actions.filter((a) => a.type === 'download_new').length,
      localDeletesCount: actions.filter((a) => a.type === 'delete_local').length,
      remoteDeletesCount: actions.filter((a) => a.type === 'delete_remote').length,
      alreadySyncedCount: actions.filter((a) => a.type === 'adopt_existing').length,
      skippedCount: actions.filter(
        (a) => a.type === 'skip_filtered' || a.type === 'skip_conflict'
      ).length,
    };

    contexts.push({
      pair: plan.pair,
      accessToken,
      dirHandle,
      fileHandles: new Map(),
      mobileFiles,
      folderIdMap: new Map(savedPair.folderIdEntries),
      plan,
      scannedLocalCount: savedPair.scannedLocalCount,
      scannedRemoteCount: savedPair.scannedRemoteCount,
    });
  }

  return { contexts, errors, prunedQueue };
}

export function planHasDestructiveMutations(contexts: PairExecutionContext[]): boolean {
  return contexts.some((ctx) =>
    ctx.plan.actions.some(
      (a) =>
        a.isDestructive ||
        a.type === 'upload_update' ||
        a.type === 'delete_remote' ||
        a.type === 'delete_local'
    )
  );
}

/**
 * Phase 2: Execute approved reconciliation plans strictly on-device with:
 * - Incremental manifest persistence (every completed file & every 50 adopted files saved immediately)
 * - True parallel uploads bounded by settings.parallelThreads with subfolder creation locking
 * - Sequential resumable downloads & deletions
 * - Full checkpoint resume capability at every stage
 */
export async function executeSyncPlans(opts: {
  sessionId: string;
  contexts: PairExecutionContext[];
  existingCheckpoints: TransferCheckpoint[];
  settings: AppSettings;
  signal: AbortSignal;
  callbacks: SyncRunCallbacks;
}): Promise<RecentChangesSummary> {
  const { sessionId, contexts, existingCheckpoints, settings, signal, callbacks } = opts;
  const chunkSizeBytes = alignChunkSizeBytes(settings.chunkSizeMB);
  const uploadConcurrency = Math.max(1, Math.min(6, settings.parallelThreads || 3));

  const summary: RecentChangesSummary = {
    uploaded: 0,
    downloaded: 0,
    deletedLocal: 0,
    deletedRemote: 0,
    alreadySyncedSkipped: 0,
  };

  const checkpointByKey = new Map<string, TransferCheckpoint>();
  for (const ckpt of existingCheckpoints) {
    checkpointByKey.set(`${ckpt.pairId}::${ckpt.relativePath}`, ckpt);
  }

  const totalActions = contexts.reduce((acc, c) => acc + c.plan.actions.length, 0);
  let actionsCompleted = 0;
  const activeTransfers = new Map<string, ActiveFileTransfer>();

  // Track remaining actions per pair and persist encrypted to IndexedDB so a GitHub
  // update, browser refresh, or pause can resume immediately WITHOUT rescanning!
  const queueCreatedAt = new Date().toISOString();
  const remainingByPair = new Map<string, Set<ReconcileAction>>();
  const folderIndexByPair = new Map<string, FolderIndexSnapshot>();
  const dirtyIndexPairs = new Set<string>();
  for (const ctx of contexts) {
    remainingByPair.set(ctx.pair.id, new Set(ctx.plan.actions));
    const idx = ctx.folderIndex ?? (await getFolderIndex(ctx.pair.id));
    if (idx) {
      folderIndexByPair.set(ctx.pair.id, idx);
    }
  }
  let completedSinceQueueFlush = 0;

  const updatePairIndex = (
    pairId: string,
    mutation: Parameters<typeof applyTransferMutationToIndex>[1]
  ) => {
    const current = folderIndexByPair.get(pairId);
    if (!current) return;
    folderIndexByPair.set(pairId, applyTransferMutationToIndex(current, mutation));
    dirtyIndexPairs.add(pairId);
  };

  const flushDirtyFolderIndexes = async (): Promise<void> => {
    if (dirtyIndexPairs.size === 0) return;
    const ids = Array.from(dirtyIndexPairs);
    dirtyIndexPairs.clear();
    for (const pairId of ids) {
      const idx = folderIndexByPair.get(pairId);
      if (!idx) continue;
      await saveFolderIndex(idx);
      callbacks.onFolderIndexUpdate?.(idx);
    }
  };

  const buildCurrentSavedQueue = (): SavedSyncQueue | null => {
    const savedPairs: SavedPairQueue[] = [];
    for (const ctx of contexts) {
      const rem = remainingByPair.get(ctx.pair.id);
      if (!rem || rem.size === 0) continue;
      savedPairs.push({
        pairId: ctx.pair.id,
        pairName: ctx.pair.name,
        remoteFolderId: ctx.pair.remoteFolderId || 'root',
        folderIdEntries: Array.from(ctx.folderIdMap.entries()),
        remainingActions: Array.from(rem),
        scannedLocalCount: ctx.scannedLocalCount ?? ctx.plan.actions.length,
        scannedRemoteCount: ctx.scannedRemoteCount ?? 0,
      });
    }
    if (savedPairs.length === 0) return null;
    return {
      createdAt: queueCreatedAt,
      updatedAt: new Date().toISOString(),
      pairs: savedPairs,
    };
  };

  const flushSavedQueue = async (): Promise<void> => {
    const snapshot = buildCurrentSavedQueue();
    if (!snapshot) {
      await clearSyncQueue();
      callbacks.onSavedQueueChange?.(null);
    } else {
      await saveSyncQueue(snapshot);
      callbacks.onSavedQueueChange?.(snapshot);
    }
    await flushDirtyFolderIndexes();
    completedSinceQueueFlush = 0;
  };

  const markActionDone = (pairId: string, action: ReconcileAction): void => {
    remainingByPair.get(pairId)?.delete(action);
    completedSinceQueueFlush++;
    if (completedSinceQueueFlush >= 25) {
      completedSinceQueueFlush = 0;
      void flushSavedQueue();
    }
  };

  await flushSavedQueue();

  const emitActiveTransfers = (extra?: LiveProgressPatch) => {
    const list = Array.from(activeTransfers.values());
    const primary = list[0];
    callbacks.onLiveProgress?.({
      parallelConcurrency: uploadConcurrency,
      activeTransfers: list,
      currentFileName: primary?.fileName,
      currentFileBytes: primary?.bytesTransferred || 0,
      currentFileTotalBytes: primary?.totalBytes || 0,
      actionsCompleted,
      actionsTotal: totalActions,
      uploadedCount: summary.uploaded,
      downloadedCount: summary.downloaded,
      skippedCount: summary.alreadySyncedSkipped,
      ...extra,
    });
  };

  callbacks.onLiveProgress?.({
    phase: 'transferring',
    headline: totalActions > 0 ? 'Syncing remaining changes' : 'Everything is already up to date',
    parallelConcurrency: uploadConcurrency,
    activeTransfers: [],
    actionsCompleted: 0,
    actionsTotal: totalActions,
    uploadedCount: 0,
    downloadedCount: 0,
    skippedCount: 0,
    currentFileName: undefined,
    currentFileBytes: 0,
    currentFileTotalBytes: 0,
  });

  try {
    for (let ctxIdx = 0; ctxIdx < contexts.length; ctxIdx++) {
    const ctx = contexts[ctxIdx];
    const { pair, accessToken, dirHandle, fileHandles, mobileFiles, folderIdMap, plan } = ctx;
    const inFlightFolders = new Map<string, Promise<string>>();

    const fastActions = plan.actions.filter(
      (a) =>
        a.type === 'adopt_existing' ||
        a.type === 'skip_filtered' ||
        a.type === 'skip_conflict'
    );
    const uploadActions = plan.actions.filter(
      (a) =>
        a.type === 'upload_new' ||
        a.type === 'upload_update' ||
        a.type === 'conflict_keep_both'
    );
    const sequentialActions = plan.actions.filter(
      (a) =>
        a.type === 'download_new' ||
        a.type === 'download_update' ||
        a.type === 'delete_remote' ||
        a.type === 'delete_local'
    );

    // ------------------------------------------------------------------
    // Stage 2A: Adopt already-synced files & record filtered skips
    // (flushes manifest every 50 items so pausing preserves all progress)
    // ------------------------------------------------------------------
    let adoptedBatch: ManifestEntry[] = [];
    let fastCounter = 0;

    for (const action of fastActions) {
      if (signal.aborted) {
        if (adoptedBatch.length > 0) {
          await saveManifestEntries(adoptedBatch);
          adoptedBatch = [];
        }
        throw new DOMException('Sync paused by user', 'AbortError');
      }

      const displayPath = `${pair.remotePath.replace(/\/+$/, '')}/${action.relativePath}`;

      if (action.type === 'adopt_existing' && action.localFile && action.remoteFile) {
        summary.alreadySyncedSkipped++;
        actionsCompleted++;
        fastCounter++;
        adoptedBatch.push({
          key: `${pair.id}::${action.relativePath}`,
          pairId: pair.id,
          relativePath: action.relativePath,
          localMtime: action.localFile.lastModified,
          localSize: action.localFile.size,
          remoteId: action.remoteFile.id,
          remoteMtime: action.remoteFile.modifiedTime,
          remoteSize: action.remoteFile.size,
          md5Checksum: action.remoteFile.md5Checksum || action.localFile.md5Checksum,
          syncedAt: Date.now(),
          source: 'adopted_existing',
        });
        callbacks.onLog({
          id: makeId('log'),
          sessionId,
          pairId: pair.id,
          pairName: pair.name,
          kind: 'already_synced',
          title: 'Upload skipped',
          subtitle: action.reason,
          filePath: displayPath,
          fileSizeBytes: action.localFile.size,
          timestamp: new Date().toISOString(),
          severity: 'warning',
        });
      } else {
        actionsCompleted++;
        fastCounter++;
        callbacks.onLog({
          id: makeId('log'),
          sessionId,
          pairId: pair.id,
          pairName: pair.name,
          kind: 'skipped',
          title: action.type === 'skip_conflict' ? 'Conflict skipped' : 'Upload skipped',
          subtitle: action.reason,
          filePath: displayPath,
          fileSizeBytes: action.localFile?.size ?? action.remoteFile?.size,
          timestamp: new Date().toISOString(),
          severity: 'warning',
        });
      }

      markActionDone(pair.id, action);

      if (fastCounter % 50 === 0 || fastCounter === fastActions.length) {
        if (adoptedBatch.length > 0) {
          await saveManifestEntries(adoptedBatch);
          adoptedBatch = [];
        }
        await flushSavedQueue();
        callbacks.onSummaryUpdate?.({ ...summary });
        emitActiveTransfers({
          phase: 'transferring',
          pairName: pair.name,
          pairIndex: ctxIdx + 1,
          totalPairs: contexts.length,
          headline: `Skipping already-synced files in "${pair.name}"`,
          currentItem: action.relativePath,
        });
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    // ------------------------------------------------------------------
    // Stage 2B: TRUE PARALLEL UPLOADS (bounded by settings.parallelThreads)
    // ------------------------------------------------------------------
    if (uploadActions.length > 0) {
      // Prioritize files that already have a resumable checkpoint first!
      const orderedUploads = [...uploadActions].sort((a, b) => {
        const aHas = checkpointByKey.has(`${pair.id}::${a.relativePath}`) ? 0 : 1;
        const bHas = checkpointByKey.has(`${pair.id}::${b.relativePath}`) ? 0 : 1;
        return aHas - bHas;
      });

      const effectiveConcurrency = Math.min(uploadConcurrency, orderedUploads.length);
      callbacks.onLiveProgress?.({
        phase: 'transferring',
        pairName: pair.name,
        pairIndex: ctxIdx + 1,
        totalPairs: contexts.length,
        headline:
          effectiveConcurrency > 1
            ? `Uploading to "${pair.name}" (${effectiveConcurrency} parallel)`
            : `Uploading to "${pair.name}"`,
        parallelConcurrency: effectiveConcurrency,
        logEvent: `Starting ${orderedUploads.length.toLocaleString()} upload(s) using ${effectiveConcurrency} parallel worker${effectiveConcurrency === 1 ? '' : 's'}`,
      });

      const poolAbortController = new AbortController();
      const forwardOuterAbort = () => poolAbortController.abort();
      if (signal.aborted) {
        poolAbortController.abort();
      } else {
        signal.addEventListener('abort', forwardOuterAbort, { once: true });
      }
      let authExpiredError: unknown = null;

      try {
        await runParallelPool({
          items: orderedUploads,
          concurrency: effectiveConcurrency,
          signal: poolAbortController.signal,
          worker: async (action) => {
            if (poolAbortController.signal.aborted) return;
            const localFile = action.localFile;
            if (!localFile) return;

            let fileBlob: Blob | undefined;
            const fh = fileHandles.get(action.relativePath);
            if (fh) {
              fileBlob = await fh.getFile();
            } else if (dirHandle) {
              try {
                fileBlob = await readLocalFileByRelativePath(dirHandle, action.relativePath);
              } catch (readErr) {
                const name = (readErr as Error)?.name || '';
                if (name === 'NotFoundError') {
                  // File was removed or moved on device since the earlier saved scan
                  markActionDone(pair.id, action);
                  actionsCompleted++;
                  emitActiveTransfers({
                    logEvent: `Skipped missing file (removed since earlier scan): ${localFile.name}`,
                  });
                  return;
                }
                throw readErr;
              }
            } else if (mobileFiles?.has(action.relativePath)) {
              fileBlob = mobileFiles.get(action.relativePath);
            }
            if (!fileBlob) {
              markActionDone(pair.id, action);
              actionsCompleted++;
              return;
            }

            const displayPath = `${pair.remotePath.replace(/\/+$/, '')}/${action.relativePath}`;
            const targetRelativePath =
              action.type === 'conflict_keep_both'
                ? buildConflictCopyPath(action.relativePath, localFile.lastModified)
                : action.relativePath;
            const targetFileName = targetRelativePath.split('/').pop() || localFile.name;
            const ckptKey = `${pair.id}::${action.relativePath}`;
            const existingCkpt = checkpointByKey.get(ckptKey);
            const transferId = existingCkpt?.transferId || makeId('xfer');
            const wasResumed = Boolean(existingCkpt && existingCkpt.bytesTransferred > 0);

            const activeEntry: ActiveFileTransfer = {
              id: transferId,
              fileName: targetFileName,
              direction: 'upload',
              bytesTransferred: existingCkpt?.bytesTransferred || 0,
              totalBytes: fileBlob.size,
              resumed: wasResumed,
            };
            const checkpoint: TransferCheckpoint = {
              transferId,
              pairId: pair.id,
              pairName: pair.name,
              fileName: targetFileName,
              relativePath: action.relativePath,
              direction: 'upload',
              sessionUri: existingCkpt?.sessionUri,
              bytesTransferred: existingCkpt?.bytesTransferred || 0,
              totalBytes: fileBlob.size,
              chunkSizeBytes,
              status: 'in_progress',
              updatedAt: new Date().toISOString(),
            };

            let transferFinished = false;
            activeTransfers.set(transferId, activeEntry);

            const activeCount = activeTransfers.size;
            callbacks.onStatusMessage(
              activeCount > 1
                ? `Uploading ${activeCount} files in parallel (${summary.uploaded}/${orderedUploads.length})...`
                : `Uploading ${targetFileName}...`
            );
            emitActiveTransfers({
              phase: 'transferring',
              pairName: pair.name,
              pairIndex: ctxIdx + 1,
              totalPairs: contexts.length,
              headline:
                effectiveConcurrency > 1
                  ? `Uploading to "${pair.name}" (${activeCount} active)`
                  : `Uploading to "${pair.name}"`,
              currentItem: action.relativePath,
            });

            try {
              const parentSubPath = targetRelativePath.includes('/')
                ? targetRelativePath.slice(0, targetRelativePath.lastIndexOf('/'))
                : '';
              const parentFolderId = await ensureDriveFolderPath(
                accessToken,
                pair.remoteFolderId || 'root',
                parentSubPath,
                folderIdMap,
                inFlightFolders
              );

              // Only surface/save a resumable checkpoint once real partial bytes (> 0) exist
              if (wasResumed) {
                await saveCheckpoint(checkpoint);
                callbacks.onCheckpointUpdate({ ...checkpoint });
              }

              const uploaded = await resumableUploadFile({
                accessToken,
                file: fileBlob,
                fileName: targetFileName,
                parentFolderId,
                existingFileId:
                  action.type === 'upload_update' ? action.remoteFile?.id : undefined,
                existingSessionUri: existingCkpt?.sessionUri,
                chunkSizeBytes,
                signal: poolAbortController.signal,
                onSessionCreated: async (uri) => {
                  if (transferFinished) return;
                  checkpoint.sessionUri = uri;
                  checkpoint.updatedAt = new Date().toISOString();
                },
                onProgress: async (bytesUploaded, totalBytes, uri) => {
                  if (transferFinished) return;
                  checkpoint.sessionUri = uri;
                  checkpoint.bytesTransferred = bytesUploaded;
                  checkpoint.totalBytes = totalBytes;
                  checkpoint.updatedAt = new Date().toISOString();

                  const isCompleteCallback = totalBytes === 0 || bytesUploaded >= totalBytes;
                  if (!isCompleteCallback) {
                    activeTransfers.set(transferId, {
                      ...activeEntry,
                      bytesTransferred: bytesUploaded,
                      totalBytes,
                    });
                    emitActiveTransfers();
                    if (bytesUploaded > 0) {
                      await saveCheckpoint(checkpoint);
                      if (!transferFinished) {
                        callbacks.onCheckpointUpdate({ ...checkpoint });
                      }
                    }
                  }
                },
              });

              transferFinished = true;
              activeTransfers.delete(transferId);
              await deleteCheckpoint(transferId);
              callbacks.onCheckpointRemoved(transferId);

              // Persist manifest entry IMMEDIATELY so interrupting later never re-uploads this file!
              await saveManifestEntries([
                {
                  key: `${pair.id}::${targetRelativePath}`,
                  pairId: pair.id,
                  relativePath: targetRelativePath,
                  localMtime: localFile.lastModified,
                  localSize: localFile.size,
                  remoteId: uploaded.id,
                  remoteMtime: uploaded.modifiedTime,
                  remoteSize: uploaded.size,
                  md5Checksum: uploaded.md5Checksum,
                  syncedAt: Date.now(),
                  source: 'rp_drive_sync',
                },
              ]);

              updatePairIndex(pair.id, {
                kind: 'upsert_remote',
                file: {
                  id: uploaded.id,
                  relativePath: targetRelativePath,
                  name: targetFileName,
                  size: uploaded.size,
                  modifiedTime: uploaded.modifiedTime,
                  md5Checksum: uploaded.md5Checksum,
                  mimeType: fileBlob.type || 'application/octet-stream',
                },
              });

              summary.uploaded++;
              actionsCompleted++;
              markActionDone(pair.id, action);
              const remainingActive = activeTransfers.size;
              callbacks.onSummaryUpdate?.({ ...summary });
              callbacks.onStatusMessage(
                remainingActive > 1
                  ? `Uploading ${remainingActive} files in parallel (${summary.uploaded}/${orderedUploads.length})...`
                  : `Uploaded ${summary.uploaded}/${orderedUploads.length} files...`
              );
              emitActiveTransfers({
                headline:
                  remainingActive > 0 && effectiveConcurrency > 1
                    ? `Uploading to "${pair.name}" (${remainingActive} active)`
                    : `Uploading to "${pair.name}"`,
                logEvent: wasResumed
                  ? `Resumed & uploaded ${targetFileName} (${formatBytes(fileBlob.size)})`
                  : `Uploaded ${targetFileName} (${formatBytes(fileBlob.size)})`,
              });

              callbacks.onLog({
                id: makeId('log'),
                sessionId,
                pairId: pair.id,
                pairName: pair.name,
                kind: action.type === 'conflict_keep_both' ? 'conflict_resolved' : 'uploaded',
                title: action.type === 'conflict_keep_both' ? 'Conflict resolved' : 'Uploaded',
                subtitle:
                  wasResumed && existingCkpt
                    ? `Resumed from ${Math.round((existingCkpt.bytesTransferred / Math.max(1, fileBlob.size)) * 100)}% (${settings.chunkSizeMB} MB chunks)`
                    : action.reason,
                filePath: `${pair.remotePath.replace(/\/+$/, '')}/${targetRelativePath}`,
                fileSizeBytes: fileBlob.size,
                timestamp: new Date().toISOString(),
                severity: 'success',
              });
            } catch (err) {
              transferFinished = true;
              activeTransfers.delete(transferId);

              const persistOrDropCheckpoint = async (
                nextStatus: 'paused' | 'interrupted',
                errorMessage?: string
              ) => {
                if (checkpoint.bytesTransferred > 0 && checkpoint.bytesTransferred < checkpoint.totalBytes) {
                  checkpoint.status = nextStatus;
                  checkpoint.errorMessage = errorMessage;
                  checkpoint.updatedAt = new Date().toISOString();
                  await saveCheckpoint(checkpoint);
                  callbacks.onCheckpointUpdate({ ...checkpoint });
                } else {
                  await deleteCheckpoint(transferId);
                  callbacks.onCheckpointRemoved(transferId);
                }
              };

              // Stop the entire parallel pool immediately on 401 auth expiry so we never
              // hammer dozens of queued files with a dead token!
              if (isDriveAuthExpiredError(err)) {
                await persistOrDropCheckpoint('paused');
                emitActiveTransfers();
                if (!authExpiredError) {
                  authExpiredError = err;
                  poolAbortController.abort();
                }
                return;
              }

              if ((err as Error)?.name === 'AbortError' || poolAbortController.signal.aborted) {
                await persistOrDropCheckpoint('paused');
                emitActiveTransfers();
                if (signal.aborted) {
                  throw (err as Error)?.name === 'AbortError'
                    ? err
                    : new DOMException('Sync paused by user', 'AbortError');
                }
                return;
              }

              const errMsg = err instanceof Error ? err.message : 'Transfer interrupted';
              await persistOrDropCheckpoint('interrupted', errMsg);
              emitActiveTransfers({
                logEvent: `Transfer interrupted for ${targetFileName}: ${errMsg}`,
              });

              callbacks.onLog({
                id: makeId('log'),
                sessionId,
                pairId: pair.id,
                pairName: pair.name,
                kind: 'error',
                title: 'Error',
                subtitle:
                  checkpoint.bytesTransferred > 0
                    ? `${errMsg} — checkpoint saved for resume`
                    : `${errMsg} — queued for retry on next resume`,
                filePath: displayPath,
                fileSizeBytes: fileBlob.size,
                timestamp: new Date().toISOString(),
                severity: 'error',
              });
            } finally {
              transferFinished = true;
              activeTransfers.delete(transferId);
            }
          },
        });
      } finally {
        signal.removeEventListener('abort', forwardOuterAbort);
      }

      if (authExpiredError) {
        throw authExpiredError;
      }
    }

    // ------------------------------------------------------------------
    // Stage 2C: SEQUENTIAL DOWNLOADS & DELETIONS (with mid-file download resume)
    // ------------------------------------------------------------------
    for (const action of sequentialActions) {
      if (signal.aborted) {
        throw new DOMException('Sync paused by user', 'AbortError');
      }

      const displayPath = `${pair.remotePath.replace(/\/+$/, '')}/${action.relativePath}`;

      if (action.type === 'download_new' || action.type === 'download_update') {
        const remoteFile = action.remoteFile;
        if (!remoteFile) continue;

        const ckptKey = `${pair.id}::${action.relativePath}`;
        const existingCkpt = checkpointByKey.get(ckptKey);
        const canResumeDisk = Boolean(
          dirHandle &&
            existingCkpt &&
            existingCkpt.direction === 'download' &&
            existingCkpt.bytesTransferred > 0 &&
            existingCkpt.bytesTransferred < remoteFile.size
        );
        const startOffset = canResumeDisk ? existingCkpt!.bytesTransferred : 0;
        const transferId = existingCkpt?.transferId || makeId('dl');

        const activeEntry: ActiveFileTransfer = {
          id: transferId,
          fileName: remoteFile.name,
          direction: 'download',
          bytesTransferred: startOffset,
          totalBytes: remoteFile.size,
          resumed: canResumeDisk,
        };
        activeTransfers.set(transferId, activeEntry);

        callbacks.onStatusMessage(`Downloading ${remoteFile.name}...`);
        emitActiveTransfers({
          phase: 'transferring',
          pairName: pair.name,
          pairIndex: ctxIdx + 1,
          totalPairs: contexts.length,
          headline: `Downloading from "${pair.name}"`,
          currentItem: action.relativePath,
        });

        const checkpoint: TransferCheckpoint = {
          transferId,
          pairId: pair.id,
          pairName: pair.name,
          fileName: remoteFile.name,
          relativePath: action.relativePath,
          direction: 'download',
          remoteFileId: remoteFile.id,
          bytesTransferred: startOffset,
          totalBytes: remoteFile.size,
          chunkSizeBytes,
          status: 'in_progress',
          updatedAt: new Date().toISOString(),
        };
        if (canResumeDisk) {
          await saveCheckpoint(checkpoint);
          callbacks.onCheckpointUpdate(checkpoint);
        }

        const persistOrDropDownloadCheckpoint = async () => {
          if (checkpoint.bytesTransferred > 0 && checkpoint.bytesTransferred < remoteFile.size) {
            await saveCheckpoint(checkpoint);
            callbacks.onCheckpointUpdate({ ...checkpoint });
          } else {
            await deleteCheckpoint(transferId);
            callbacks.onCheckpointRemoved(transferId);
          }
        };

        try {
          if (dirHandle) {
            const writable = await openLocalFileWritable(
              dirHandle,
              action.relativePath,
              startOffset
            );
            try {
              await downloadDriveFileChunked({
                accessToken,
                fileId: remoteFile.id,
                totalBytes: remoteFile.size,
                startOffset,
                chunkSizeBytes,
                signal,
                onChunk: async (chunk, nextOffset) => {
                  if (chunk.byteLength > 0) {
                    const copy = new Uint8Array(chunk.byteLength);
                    copy.set(chunk);
                    await writable.write(copy);
                  }
                  checkpoint.bytesTransferred = nextOffset;
                  checkpoint.updatedAt = new Date().toISOString();
                  if (nextOffset > 0 && nextOffset < remoteFile.size) {
                    await saveCheckpoint(checkpoint);
                    callbacks.onCheckpointUpdate({ ...checkpoint });
                    activeTransfers.set(transferId, {
                      ...activeEntry,
                      bytesTransferred: nextOffset,
                    });
                    emitActiveTransfers();
                  }
                },
              });
            } finally {
              await writable.close();
            }
          } else {
            const parts: ArrayBuffer[] = [];
            await downloadDriveFileChunked({
              accessToken,
              fileId: remoteFile.id,
              totalBytes: remoteFile.size,
              startOffset: 0,
              chunkSizeBytes,
              signal,
              onChunk: async (chunk, nextOffset) => {
                if (chunk.byteLength > 0) {
                  const buf = new ArrayBuffer(chunk.byteLength);
                  new Uint8Array(buf).set(chunk);
                  parts.push(buf);
                }
                checkpoint.bytesTransferred = nextOffset;
                checkpoint.updatedAt = new Date().toISOString();
                if (nextOffset > 0 && nextOffset < remoteFile.size) {
                  await saveCheckpoint(checkpoint);
                  callbacks.onCheckpointUpdate({ ...checkpoint });
                  activeTransfers.set(transferId, {
                    ...activeEntry,
                    bytesTransferred: nextOffset,
                  });
                  emitActiveTransfers();
                }
              },
            });
            triggerBrowserDownload(new Blob(parts, { type: remoteFile.mimeType }), remoteFile.name);
          }

          activeTransfers.delete(transferId);
          await deleteCheckpoint(transferId);
          callbacks.onCheckpointRemoved(transferId);

          await saveManifestEntries([
            {
              key: `${pair.id}::${action.relativePath}`,
              pairId: pair.id,
              relativePath: action.relativePath,
              localMtime: Date.now(),
              localSize: remoteFile.size,
              remoteId: remoteFile.id,
              remoteMtime: remoteFile.modifiedTime,
              remoteSize: remoteFile.size,
              md5Checksum: remoteFile.md5Checksum,
              syncedAt: Date.now(),
              source: 'rp_drive_sync',
            },
          ]);

          updatePairIndex(pair.id, {
            kind: 'upsert_local',
            file: {
              relativePath: action.relativePath,
              name: remoteFile.name,
              size: remoteFile.size,
              lastModified: Date.now(),
              md5Checksum: remoteFile.md5Checksum,
            },
          });

          summary.downloaded++;
          actionsCompleted++;
          markActionDone(pair.id, action);
          callbacks.onSummaryUpdate?.({ ...summary });
          emitActiveTransfers({
            logEvent: canResumeDisk
              ? `Resumed & downloaded ${remoteFile.name} (${formatBytes(remoteFile.size)})`
              : `Downloaded ${remoteFile.name} (${formatBytes(remoteFile.size)})`,
          });

          callbacks.onLog({
            id: makeId('log'),
            sessionId,
            pairId: pair.id,
            pairName: pair.name,
            kind: 'downloaded',
            title: 'Downloaded',
            subtitle: canResumeDisk
              ? `Resumed from ${Math.round((startOffset / Math.max(1, remoteFile.size)) * 100)}%`
              : action.reason,
            filePath: displayPath,
            fileSizeBytes: remoteFile.size,
            timestamp: new Date().toISOString(),
            severity: 'success',
          });
        } catch (err) {
          activeTransfers.delete(transferId);
          if ((err as Error)?.name === 'AbortError' || signal.aborted) {
            checkpoint.status = 'paused';
            checkpoint.updatedAt = new Date().toISOString();
            await persistOrDropDownloadCheckpoint();
            emitActiveTransfers();
            throw (err as Error)?.name === 'AbortError'
              ? err
              : new DOMException('Sync paused by user', 'AbortError');
          }
          if (isDriveAuthExpiredError(err)) {
            checkpoint.status = 'paused';
            checkpoint.errorMessage = err.message;
            checkpoint.updatedAt = new Date().toISOString();
            await persistOrDropDownloadCheckpoint();
            emitActiveTransfers();
            throw err;
          }
          checkpoint.status = 'interrupted';
          checkpoint.errorMessage = err instanceof Error ? err.message : 'Download interrupted';
          checkpoint.updatedAt = new Date().toISOString();
          await persistOrDropDownloadCheckpoint();
          emitActiveTransfers();

          callbacks.onLog({
            id: makeId('log'),
            sessionId,
            pairId: pair.id,
            pairName: pair.name,
            kind: 'error',
            title: 'Error',
            subtitle:
              checkpoint.bytesTransferred > 0
                ? `${checkpoint.errorMessage} — checkpoint saved for resume`
                : `${checkpoint.errorMessage} — queued to retry on resume`,
            filePath: displayPath,
            fileSizeBytes: remoteFile.size,
            timestamp: new Date().toISOString(),
            severity: 'error',
          });
        }
        continue;
      }

      if (action.type === 'delete_remote' && action.remoteFile) {
        await deleteDriveFile(accessToken, action.remoteFile.id, pair.filters.deleteToTrash);
        await deleteManifestKey(`${pair.id}::${action.relativePath}`);
        updatePairIndex(pair.id, { kind: 'delete_remote', relativePath: action.relativePath });
        summary.deletedRemote++;
        actionsCompleted++;
        markActionDone(pair.id, action);
        callbacks.onSummaryUpdate?.({ ...summary });
        emitActiveTransfers({
          currentItem: action.relativePath,
          logEvent: `Removed in Drive: ${action.remoteFile.name}`,
        });
        callbacks.onLog({
          id: makeId('log'),
          sessionId,
          pairId: pair.id,
          pairName: pair.name,
          kind: 'deleted_remote',
          title: 'Deleted in cloud storage',
          subtitle: pair.filters.deleteToTrash ? 'Moved to Google Drive Trash' : action.reason,
          filePath: displayPath,
          fileSizeBytes: action.remoteFile.size,
          timestamp: new Date().toISOString(),
          severity: 'info',
        });
        continue;
      }

      if (action.type === 'delete_local' && action.localFile && dirHandle) {
        await deleteLocalFile(dirHandle, action.relativePath);
        await deleteManifestKey(`${pair.id}::${action.relativePath}`);
        updatePairIndex(pair.id, { kind: 'delete_local', relativePath: action.relativePath });
        summary.deletedLocal++;
        actionsCompleted++;
        markActionDone(pair.id, action);
        callbacks.onSummaryUpdate?.({ ...summary });
        emitActiveTransfers({
          currentItem: action.relativePath,
          logEvent: `Removed on device: ${action.localFile.name}`,
        });
        callbacks.onLog({
          id: makeId('log'),
          sessionId,
          pairId: pair.id,
          pairName: pair.name,
          kind: 'deleted_local',
          title: 'Deleted on device',
          subtitle: action.reason,
          filePath: displayPath,
          fileSizeBytes: action.localFile.size,
          timestamp: new Date().toISOString(),
          severity: 'info',
        });
      }
    }
  }
  } finally {
    await flushSavedQueue();
  }

  return summary;
}
