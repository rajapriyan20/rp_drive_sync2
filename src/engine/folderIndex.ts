import {
  FolderIndexSnapshot,
  FolderPair,
  LocalFileSnapshot,
  RemoteFileSnapshot,
} from '../types/sync';

export interface FolderIndexSummary {
  pairCount: number;
  pairNames: string[];
  totalLocalFiles: number;
  totalRemoteFiles: number;
  allRemoteIndexed: boolean;
  latestUpdatedAt: string;
}

/**
 * Returns complete on-device folder indexes matching the requested pairs.
 * A pair's index is usable to skip device scanning once its local scan finished.
 */
export function getUsableFolderIndexes(
  targetPairs: FolderPair[],
  indexesByPair: Record<string, FolderIndexSnapshot>
): FolderIndexSnapshot[] {
  const matched: FolderIndexSnapshot[] = [];
  for (const pair of targetPairs) {
    const idx = indexesByPair[pair.id];
    if (idx && idx.localScanComplete) {
      matched.push(idx);
    }
  }
  return matched;
}

/**
 * Returns true only if every target pair has a completed local folder index
 * so we can offer skipping the full device folder scan.
 */
export function hasCompleteLocalIndexesForPairs(
  targetPairs: FolderPair[],
  indexesByPair: Record<string, FolderIndexSnapshot>
): boolean {
  if (targetPairs.length === 0) return false;
  return targetPairs.every((p) => Boolean(indexesByPair[p.id]?.localScanComplete));
}

export function summarizeFolderIndexes(
  indexes: FolderIndexSnapshot[]
): FolderIndexSummary {
  let totalLocalFiles = 0;
  let totalRemoteFiles = 0;
  let allRemoteIndexed = indexes.length > 0;
  let latestUpdatedAt = indexes[0]?.updatedAt || new Date().toISOString();

  for (const idx of indexes) {
    totalLocalFiles += idx.localFiles.length;
    totalRemoteFiles += idx.remoteFiles?.length ?? 0;
    if (!idx.remoteScanComplete) {
      allRemoteIndexed = false;
    }
    if (Date.parse(idx.updatedAt) > Date.parse(latestUpdatedAt)) {
      latestUpdatedAt = idx.updatedAt;
    }
  }

  return {
    pairCount: indexes.length,
    pairNames: indexes.map((i) => i.pairName),
    totalLocalFiles,
    totalRemoteFiles,
    allRemoteIndexed,
    latestUpdatedAt,
  };
}

/**
 * Keeps a cached FolderIndexSnapshot up-to-date when a file is uploaded,
 * downloaded, or deleted so subsequent runs stay accurate without rescanning.
 */
export function applyTransferMutationToIndex(
  index: FolderIndexSnapshot,
  mutation:
    | { kind: 'upsert_remote'; file: RemoteFileSnapshot }
    | { kind: 'upsert_local'; file: LocalFileSnapshot }
    | { kind: 'delete_remote'; relativePath: string }
    | { kind: 'delete_local'; relativePath: string }
): FolderIndexSnapshot {
  const now = new Date().toISOString();

  if (mutation.kind === 'upsert_remote') {
    const existing = index.remoteFiles ? [...index.remoteFiles] : [];
    const pos = existing.findIndex((f) => f.relativePath === mutation.file.relativePath);
    if (pos >= 0) existing[pos] = mutation.file;
    else existing.push(mutation.file);
    return { ...index, remoteFiles: existing, updatedAt: now };
  }

  if (mutation.kind === 'upsert_local') {
    const existing = [...index.localFiles];
    const pos = existing.findIndex((f) => f.relativePath === mutation.file.relativePath);
    if (pos >= 0) existing[pos] = mutation.file;
    else existing.push(mutation.file);
    return { ...index, localFiles: existing, updatedAt: now };
  }

  if (mutation.kind === 'delete_remote') {
    if (!index.remoteFiles) return index;
    return {
      ...index,
      remoteFiles: index.remoteFiles.filter((f) => f.relativePath !== mutation.relativePath),
      updatedAt: now,
    };
  }

  return {
    ...index,
    localFiles: index.localFiles.filter((f) => f.relativePath !== mutation.relativePath),
    updatedAt: now,
  };
}
