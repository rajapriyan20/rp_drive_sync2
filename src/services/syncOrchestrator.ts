import { alignChunkSizeBytes } from '../engine/chunking';
import { computeBlobMD5 } from '../engine/md5';
import { buildConflictCopyPath, reconcileFolderPair } from '../engine/reconciler';
import {
  AppSettings,
  CloudAccount,
  FolderPair,
  ManifestEntry,
  PendingMutationPlan,
  RecentChangesSummary,
  SyncLogEntry,
  TransferCheckpoint,
} from '../types/sync';
import { getAccessToken } from './auth';
import { sanitizeRelativePath } from './crypto';
import {
  deleteCheckpoint,
  deleteManifestKey,
  getDirectoryHandle,
  saveCheckpoint,
  saveManifestEntries,
} from './db';
import {
  deleteDriveFile,
  downloadDriveFileChunked,
  ensureDriveFolderPath,
  listDriveFilesRecursive,
  resumableUploadFile,
} from './driveApi';
import {
  deleteLocalFile,
  ensureDirectoryPermission,
  getMobileFolderFiles,
  openLocalFileWritable,
  scanLocalDirectory,
  scanMobileSelectedFiles,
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
}

export interface SyncRunCallbacks {
  onLog: (entry: SyncLogEntry) => void;
  onCheckpointUpdate: (checkpoint: TransferCheckpoint) => void;
  onCheckpointRemoved: (transferId: string) => void;
  onStatusMessage: (message: string) => void;
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Phase 1: Scan real on-device folders & live Google Drive folders for all target pairs
 * and compute a 3-way reconciliation plan. Strictly on-device; zero sample or mock data.
 */
export async function buildSyncPlans(opts: {
  pairs: FolderPair[];
  accounts: CloudAccount[];
  manifest: ManifestEntry[];
  settings: AppSettings;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
}): Promise<{ contexts: PairExecutionContext[]; errors: SyncLogEntry[] }> {
  const { pairs, accounts, manifest, settings, signal, onProgress } = opts;
  const contexts: PairExecutionContext[] = [];
  const errors: SyncLogEntry[] = [];
  const accountMap = new Map(accounts.map((a) => [a.id, a]));

  for (const pair of pairs) {
    if (signal?.aborted) throw new DOMException('Sync paused', 'AbortError');
    onProgress?.(`Scanning "${pair.name}"...`);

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
        const permOk = await ensureDirectoryPermission(
          dirHandle,
          pair.syncMode === 'upload_only' ? 'read' : 'readwrite'
        );
        if (!permOk) {
          throw new Error(`Permission denied for local folder "${pair.localPath}"`);
        }
        localScan = await scanLocalDirectory(dirHandle, signal);
      } else {
        localScan = scanMobileSelectedFiles(mobileSelection!.files);
      }

      const remoteScan = await listDriveFilesRecursive(
        accessToken,
        pair.remoteFolderId || 'root',
        signal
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

      // Compute streaming MD5 on-device ONLY for files matching existing Drive path & size
      const shouldVerifyMd5 =
        pair.filters.verifyMd5ForExistingMatches || settings.verifyMd5Default;
      if (shouldVerifyMd5 && pair.filters.skipAlreadySyncedByOtherApps) {
        const remoteByPath = new Map(safeRemoteFiles.map((f) => [f.relativePath, f]));
        for (const lf of localScan.snapshots) {
          const rf = remoteByPath.get(lf.relativePath);
          if (rf && rf.size === lf.size && rf.md5Checksum) {
            let blob: Blob | undefined;
            const fh = localScan.fileHandles.get(lf.relativePath);
            if (fh) {
              blob = await fh.getFile();
            } else if (localScan.mobileFiles?.has(lf.relativePath)) {
              blob = localScan.mobileFiles.get(lf.relativePath);
            }
            if (blob) {
              onProgress?.(`Verifying MD5 checksum on-device for ${lf.name}...`);
              lf.md5Checksum = await computeBlobMD5(blob);
            }
          }
        }
      }

      const plan = reconcileFolderPair({
        pair,
        localFiles: localScan.snapshots,
        remoteFiles: safeRemoteFiles,
        manifestEntries: manifest,
        conflictPolicy: settings.conflictPolicy,
      });

      contexts.push({
        pair,
        accessToken,
        dirHandle,
        fileHandles: localScan.fileHandles,
        mobileFiles: localScan.mobileFiles,
        folderIdMap: remoteScan.folderIdMap,
        plan,
      });
    } catch (err) {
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

  return { contexts, errors };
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
 * Phase 2: Execute approved reconciliation plans strictly on-device with chunked
 * resumable transfers, encrypted byte-offset checkpoints, manifest updates, and logs.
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

  for (const ctx of contexts) {
    const { pair, accessToken, dirHandle, fileHandles, mobileFiles, folderIdMap, plan } = ctx;
    const newManifestBatch: ManifestEntry[] = [];

    for (const action of plan.actions) {
      if (signal.aborted) {
        throw new DOMException('Sync paused by user', 'AbortError');
      }

      const displayPath = `${pair.remotePath.replace(/\/+$/, '')}/${action.relativePath}`;

      if (action.type === 'adopt_existing' && action.localFile && action.remoteFile) {
        summary.alreadySyncedSkipped++;
        newManifestBatch.push({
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
        continue;
      }

      if (action.type === 'skip_filtered' || action.type === 'skip_conflict') {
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
        continue;
      }

      // UPLOAD (New, Update, or Conflict Keep-Both copy)
      if (
        action.type === 'upload_new' ||
        action.type === 'upload_update' ||
        action.type === 'conflict_keep_both'
      ) {
        const localFile = action.localFile;
        if (!localFile) continue;

        let fileBlob: Blob | undefined;
        const fh = fileHandles.get(action.relativePath);
        if (fh) {
          fileBlob = await fh.getFile();
        } else if (mobileFiles?.has(action.relativePath)) {
          fileBlob = mobileFiles.get(action.relativePath);
        }
        if (!fileBlob) continue;

        const targetRelativePath =
          action.type === 'conflict_keep_both'
            ? buildConflictCopyPath(action.relativePath, localFile.lastModified)
            : action.relativePath;
        const targetFileName = targetRelativePath.split('/').pop() || localFile.name;
        const ckptKey = `${pair.id}::${action.relativePath}`;
        const existingCkpt = checkpointByKey.get(ckptKey);
        const transferId = existingCkpt?.transferId || makeId('xfer');

        callbacks.onStatusMessage(`Uploading ${targetFileName}...`);

        const parentSubPath = targetRelativePath.includes('/')
          ? targetRelativePath.slice(0, targetRelativePath.lastIndexOf('/'))
          : '';
        const parentFolderId = await ensureDriveFolderPath(
          accessToken,
          pair.remoteFolderId || 'root',
          parentSubPath,
          folderIdMap
        );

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
        await saveCheckpoint(checkpoint);
        callbacks.onCheckpointUpdate(checkpoint);

        try {
          const uploaded = await resumableUploadFile({
            accessToken,
            file: fileBlob,
            fileName: targetFileName,
            parentFolderId,
            existingFileId:
              action.type === 'upload_update' ? action.remoteFile?.id : undefined,
            existingSessionUri: existingCkpt?.sessionUri,
            chunkSizeBytes,
            signal,
            onSessionCreated: async (uri) => {
              checkpoint.sessionUri = uri;
              checkpoint.updatedAt = new Date().toISOString();
              await saveCheckpoint(checkpoint);
              callbacks.onCheckpointUpdate({ ...checkpoint });
            },
            onProgress: async (bytesUploaded, totalBytes, uri) => {
              checkpoint.sessionUri = uri;
              checkpoint.bytesTransferred = bytesUploaded;
              checkpoint.totalBytes = totalBytes;
              checkpoint.updatedAt = new Date().toISOString();
              await saveCheckpoint(checkpoint);
              callbacks.onCheckpointUpdate({ ...checkpoint });
            },
          });

          await deleteCheckpoint(transferId);
          callbacks.onCheckpointRemoved(transferId);
          summary.uploaded++;

          newManifestBatch.push({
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
          });

          callbacks.onLog({
            id: makeId('log'),
            sessionId,
            pairId: pair.id,
            pairName: pair.name,
            kind: action.type === 'conflict_keep_both' ? 'conflict_resolved' : 'uploaded',
            title: action.type === 'conflict_keep_both' ? 'Conflict resolved' : 'Uploaded',
            subtitle: existingCkpt
              ? `Resumed from ${Math.round((existingCkpt.bytesTransferred / Math.max(1, fileBlob.size)) * 100)}% (${settings.chunkSizeMB} MB chunks)`
              : action.reason,
            filePath: `${pair.remotePath.replace(/\/+$/, '')}/${targetRelativePath}`,
            fileSizeBytes: fileBlob.size,
            timestamp: new Date().toISOString(),
            severity: 'success',
          });
        } catch (err) {
          if ((err as Error)?.name === 'AbortError') {
            checkpoint.status = 'paused';
            checkpoint.updatedAt = new Date().toISOString();
            await saveCheckpoint(checkpoint);
            callbacks.onCheckpointUpdate({ ...checkpoint });
            throw err;
          }
          checkpoint.status = 'interrupted';
          checkpoint.errorMessage = err instanceof Error ? err.message : 'Transfer interrupted';
          checkpoint.updatedAt = new Date().toISOString();
          await saveCheckpoint(checkpoint);
          callbacks.onCheckpointUpdate({ ...checkpoint });

          callbacks.onLog({
            id: makeId('log'),
            sessionId,
            pairId: pair.id,
            pairName: pair.name,
            kind: 'error',
            title: 'Error',
            subtitle: `${checkpoint.errorMessage} — checkpoint saved for resume`,
            filePath: displayPath,
            fileSizeBytes: fileBlob.size,
            timestamp: new Date().toISOString(),
            severity: 'error',
          });
        }
        continue;
      }

      // DOWNLOAD (New or Update)
      if (action.type === 'download_new' || action.type === 'download_update') {
        const remoteFile = action.remoteFile;
        if (!remoteFile) continue;

        callbacks.onStatusMessage(`Downloading ${remoteFile.name}...`);
        const transferId = makeId('dl');

        const checkpoint: TransferCheckpoint = {
          transferId,
          pairId: pair.id,
          pairName: pair.name,
          fileName: remoteFile.name,
          relativePath: action.relativePath,
          direction: 'download',
          remoteFileId: remoteFile.id,
          bytesTransferred: 0,
          totalBytes: remoteFile.size,
          chunkSizeBytes,
          status: 'in_progress',
          updatedAt: new Date().toISOString(),
        };
        await saveCheckpoint(checkpoint);
        callbacks.onCheckpointUpdate(checkpoint);

        try {
          if (dirHandle) {
            const writable = await openLocalFileWritable(dirHandle, action.relativePath, 0);
            try {
              await downloadDriveFileChunked({
                accessToken,
                fileId: remoteFile.id,
                totalBytes: remoteFile.size,
                startOffset: 0,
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
                  await saveCheckpoint(checkpoint);
                  callbacks.onCheckpointUpdate({ ...checkpoint });
                },
              });
            } finally {
              await writable.close();
            }
          } else {
            // Mobile browser download fallback (collect chunks on-device and trigger native download)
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
                await saveCheckpoint(checkpoint);
                callbacks.onCheckpointUpdate({ ...checkpoint });
              },
            });
            triggerBrowserDownload(new Blob(parts, { type: remoteFile.mimeType }), remoteFile.name);
          }

          await deleteCheckpoint(transferId);
          callbacks.onCheckpointRemoved(transferId);
          summary.downloaded++;

          newManifestBatch.push({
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
          });

          callbacks.onLog({
            id: makeId('log'),
            sessionId,
            pairId: pair.id,
            pairName: pair.name,
            kind: 'downloaded',
            title: 'Downloaded',
            subtitle: action.reason,
            filePath: displayPath,
            fileSizeBytes: remoteFile.size,
            timestamp: new Date().toISOString(),
            severity: 'success',
          });
        } catch (err) {
          if ((err as Error)?.name === 'AbortError') {
            checkpoint.status = 'paused';
            await saveCheckpoint(checkpoint);
            callbacks.onCheckpointUpdate({ ...checkpoint });
            throw err;
          }
          checkpoint.status = 'interrupted';
          checkpoint.errorMessage = err instanceof Error ? err.message : 'Download interrupted';
          await saveCheckpoint(checkpoint);
          callbacks.onCheckpointUpdate({ ...checkpoint });

          callbacks.onLog({
            id: makeId('log'),
            sessionId,
            pairId: pair.id,
            pairName: pair.name,
            kind: 'error',
            title: 'Error',
            subtitle: checkpoint.errorMessage,
            filePath: displayPath,
            fileSizeBytes: remoteFile.size,
            timestamp: new Date().toISOString(),
            severity: 'error',
          });
        }
        continue;
      }

      // DELETE REMOTE
      if (action.type === 'delete_remote' && action.remoteFile) {
        await deleteDriveFile(accessToken, action.remoteFile.id, pair.filters.deleteToTrash);
        await deleteManifestKey(`${pair.id}::${action.relativePath}`);
        summary.deletedRemote++;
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

      // DELETE LOCAL
      if (action.type === 'delete_local' && action.localFile && dirHandle) {
        await deleteLocalFile(dirHandle, action.relativePath);
        await deleteManifestKey(`${pair.id}::${action.relativePath}`);
        summary.deletedLocal++;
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

    if (newManifestBatch.length > 0) {
      await saveManifestEntries(newManifestBatch);
    }
  }

  return summary;
}
