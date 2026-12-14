import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_FOLDER_FILTERS,
  FolderIndexSnapshot,
  FolderPair,
} from '../types/sync';
import {
  applyTransferMutationToIndex,
  getUsableFolderIndexes,
  hasCompleteLocalIndexesForPairs,
  summarizeFolderIndexes,
} from './folderIndex';

const pairA: FolderPair = {
  id: 'pair-dcim',
  name: 'DCIM Sync',
  accountId: 'acc-1',
  provider: 'google_drive',
  remoteFolderId: 'folder-dcim',
  remotePath: '/DCIM',
  localPath: 'DCIM',
  syncMode: 'upload_only',
  enabled: true,
  filters: DEFAULT_FOLDER_FILTERS,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const pairB: FolderPair = {
  ...pairA,
  id: 'pair-docs',
  name: 'Docs',
  remoteFolderId: 'folder-docs',
  remotePath: '/Docs',
  localPath: 'Docs',
};

test('hasCompleteLocalIndexesForPairs requires localScanComplete for every target pair', () => {
  const partial: FolderIndexSnapshot = {
    pairId: 'pair-dcim',
    pairName: 'DCIM Sync',
    remoteFolderId: 'folder-dcim',
    localFiles: [{ relativePath: 'IMG_1.jpg', name: 'IMG_1.jpg', size: 100, lastModified: 1000 }],
    localScanComplete: false,
    localScannedAt: '2026-01-01T00:00:00.000Z',
    remoteScanComplete: false,
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  assert.equal(hasCompleteLocalIndexesForPairs([pairA], { 'pair-dcim': partial }), false);

  const complete: FolderIndexSnapshot = { ...partial, localScanComplete: true };
  assert.equal(hasCompleteLocalIndexesForPairs([pairA], { 'pair-dcim': complete }), true);
  assert.equal(hasCompleteLocalIndexesForPairs([pairA, pairB], { 'pair-dcim': complete }), false);
  assert.equal(getUsableFolderIndexes([pairA, pairB], { 'pair-dcim': complete }).length, 1);
});

test('summarizeFolderIndexes aggregates local/remote counts and remote completion flag', () => {
  const idxA: FolderIndexSnapshot = {
    pairId: 'pair-dcim',
    pairName: 'DCIM Sync',
    remoteFolderId: 'folder-dcim',
    localFiles: [
      { relativePath: 'a.jpg', name: 'a.jpg', size: 10, lastModified: 1000 },
      { relativePath: 'b.jpg', name: 'b.jpg', size: 20, lastModified: 2000 },
    ],
    localScanComplete: true,
    localScannedAt: '2026-01-01T00:00:00.000Z',
    remoteFiles: [
      {
        id: 'r1',
        relativePath: 'a.jpg',
        name: 'a.jpg',
        size: 10,
        modifiedTime: 1000,
        mimeType: 'image/jpeg',
      },
    ],
    remoteFolderIdEntries: [['', 'folder-dcim']],
    remoteScanComplete: true,
    remoteScannedAt: '2026-01-01T00:01:00.000Z',
    updatedAt: '2026-01-01T00:01:00.000Z',
  };

  const summary = summarizeFolderIndexes([idxA]);
  assert.equal(summary.pairCount, 1);
  assert.equal(summary.totalLocalFiles, 2);
  assert.equal(summary.totalRemoteFiles, 1);
  assert.equal(summary.allRemoteIndexed, true);
});

test('applyTransferMutationToIndex updates remote and local snapshots accurately', () => {
  const base: FolderIndexSnapshot = {
    pairId: 'pair-dcim',
    pairName: 'DCIM Sync',
    remoteFolderId: 'folder-dcim',
    localFiles: [{ relativePath: 'a.jpg', name: 'a.jpg', size: 10, lastModified: 1000 }],
    localScanComplete: true,
    localScannedAt: '2026-01-01T00:00:00.000Z',
    remoteFiles: [],
    remoteScanComplete: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  const afterUpload = applyTransferMutationToIndex(base, {
    kind: 'upsert_remote',
    file: {
      id: 'drive-1',
      relativePath: 'a.jpg',
      name: 'a.jpg',
      size: 10,
      modifiedTime: 1000,
      mimeType: 'image/jpeg',
    },
  });
  assert.equal(afterUpload.remoteFiles?.length, 1);
  assert.equal(afterUpload.remoteFiles?.[0].id, 'drive-1');

  const afterDelete = applyTransferMutationToIndex(afterUpload, {
    kind: 'delete_remote',
    relativePath: 'a.jpg',
  });
  assert.equal(afterDelete.remoteFiles?.length, 0);
});
