import { ManifestEntry, ReconcileAction, SavedPairQueue, SavedSyncQueue } from '../types/sync';

/**
 * Removes actions from a saved sync queue whose files are already persisted in the
 * encrypted local manifest (for example, files uploaded right before a hard reload
 * or GitHub Pages update before the final queue flush).
 */
export function pruneCompletedQueueActions(
  queue: SavedSyncQueue,
  manifest: ManifestEntry[]
): SavedSyncQueue | null {
  const manifestByKey = new Map<string, ManifestEntry>();
  for (const entry of manifest) {
    manifestByKey.set(entry.key, entry);
  }

  const prunedPairs: SavedPairQueue[] = [];

  for (const pairQueue of queue.pairs) {
    const remaining: ReconcileAction[] = [];

    for (const action of pairQueue.remainingActions) {
      const key = `${pairQueue.pairId}::${action.relativePath}`;
      const existing = manifestByKey.get(key);

      if (existing) {
        if (
          action.type === 'upload_new' ||
          action.type === 'upload_update' ||
          action.type === 'adopt_existing'
        ) {
          const local = action.localFile;
          if (
            local &&
            existing.localSize === local.size &&
            Math.abs(existing.localMtime - local.lastModified) <= 2000
          ) {
            continue;
          }
        } else if (action.type === 'download_new' || action.type === 'download_update') {
          const remote = action.remoteFile;
          if (
            remote &&
            existing.remoteId === remote.id &&
            existing.remoteSize === remote.size &&
            Math.abs(existing.remoteMtime - remote.modifiedTime) <= 2000
          ) {
            continue;
          }
        }
      }

      remaining.push(action);
    }

    if (remaining.length > 0) {
      prunedPairs.push({
        ...pairQueue,
        remainingActions: remaining,
      });
    }
  }

  if (prunedPairs.length === 0) return null;

  return {
    ...queue,
    pairs: prunedPairs,
  };
}

export interface SavedQueueSummary {
  totalRemaining: number;
  uploadsRemaining: number;
  downloadsRemaining: number;
  deletesRemaining: number;
  skipsRemaining: number;
  pairNames: string[];
}

export function summarizeSavedQueue(queue: SavedSyncQueue): SavedQueueSummary {
  let uploadsRemaining = 0;
  let downloadsRemaining = 0;
  let deletesRemaining = 0;
  let skipsRemaining = 0;

  for (const pair of queue.pairs) {
    for (const action of pair.remainingActions) {
      if (
        action.type === 'upload_new' ||
        action.type === 'upload_update' ||
        action.type === 'conflict_keep_both'
      ) {
        uploadsRemaining++;
      } else if (action.type === 'download_new' || action.type === 'download_update') {
        downloadsRemaining++;
      } else if (action.type === 'delete_local' || action.type === 'delete_remote') {
        deletesRemaining++;
      } else {
        skipsRemaining++;
      }
    }
  }

  return {
    totalRemaining: uploadsRemaining + downloadsRemaining + deletesRemaining + skipsRemaining,
    uploadsRemaining,
    downloadsRemaining,
    deletesRemaining,
    skipsRemaining,
    pairNames: queue.pairs.map((p) => p.pairName),
  };
}
