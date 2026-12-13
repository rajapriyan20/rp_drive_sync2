import test from 'node:test';
import assert from 'node:assert/strict';
import { pruneCompletedQueueActions, summarizeSavedQueue } from './savedQueue';
import { ManifestEntry, SavedSyncQueue } from '../types/sync';

test('pruneCompletedQueueActions removes already-uploaded and already-downloaded files via manifest', () => {
  const queue: SavedSyncQueue = {
    createdAt: '2026-12-13T10:00:00.000Z',
    updatedAt: '2026-12-13T10:05:00.000Z',
    pairs: [
      {
        pairId: 'pair-1',
        pairName: 'DCIM Sync',
        remoteFolderId: 'folder-abc',
        folderIdEntries: [['', 'folder-abc']],
        scannedLocalCount: 500,
        scannedRemoteCount: 120,
        remainingActions: [
          {
            type: 'upload_new',
            relativePath: 'IMG_001.jpg',
            reason: 'New local file',
            isDestructive: false,
            localFile: {
              relativePath: 'IMG_001.jpg',
              name: 'IMG_001.jpg',
              size: 1024,
              lastModified: 1700000000000,
            },
          },
          {
            type: 'upload_new',
            relativePath: 'IMG_002.jpg',
            reason: 'New local file',
            isDestructive: false,
            localFile: {
              relativePath: 'IMG_002.jpg',
              name: 'IMG_002.jpg',
              size: 2048,
              lastModified: 1700000010000,
            },
          },
          {
            type: 'download_new',
            relativePath: 'DOC_001.pdf',
            reason: 'New remote file',
            isDestructive: false,
            remoteFile: {
              id: 'drive-doc-1',
              name: 'DOC_001.pdf',
              relativePath: 'DOC_001.pdf',
              size: 4096,
              modifiedTime: 1700000020000,
              mimeType: 'application/pdf',
            },
          },
        ],
      },
    ],
  };

  const manifest: ManifestEntry[] = [
    {
      key: 'pair-1::IMG_001.jpg',
      pairId: 'pair-1',
      relativePath: 'IMG_001.jpg',
      localMtime: 1700000000000,
      localSize: 1024,
      remoteId: 'drive-img-1',
      remoteMtime: 1700000005000,
      remoteSize: 1024,
      syncedAt: 1700000005000,
      source: 'rp_drive_sync',
    },
    {
      key: 'pair-1::DOC_001.pdf',
      pairId: 'pair-1',
      relativePath: 'DOC_001.pdf',
      localMtime: 1700000020000,
      localSize: 4096,
      remoteId: 'drive-doc-1',
      remoteMtime: 1700000020000,
      remoteSize: 4096,
      syncedAt: 1700000025000,
      source: 'rp_drive_sync',
    },
  ];

  const pruned = pruneCompletedQueueActions(queue, manifest);
  assert.ok(pruned);
  assert.equal(pruned.pairs.length, 1);
  assert.equal(pruned.pairs[0].remainingActions.length, 1);
  assert.equal(pruned.pairs[0].remainingActions[0].relativePath, 'IMG_002.jpg');

  const summary = summarizeSavedQueue(pruned);
  assert.equal(summary.uploadsRemaining, 1);
  assert.equal(summary.downloadsRemaining, 0);
  assert.equal(summary.totalRemaining, 1);
});

test('pruneCompletedQueueActions returns null when all queued actions are completed', () => {
  const queue: SavedSyncQueue = {
    createdAt: '2026-12-13T10:00:00.000Z',
    updatedAt: '2026-12-13T10:05:00.000Z',
    pairs: [
      {
        pairId: 'pair-1',
        pairName: 'DCIM Sync',
        remoteFolderId: 'folder-abc',
        folderIdEntries: [],
        scannedLocalCount: 1,
        scannedRemoteCount: 0,
        remainingActions: [
          {
            type: 'upload_new',
            relativePath: 'only.jpg',
            reason: 'New local file',
            isDestructive: false,
            localFile: {
              relativePath: 'only.jpg',
              name: 'only.jpg',
              size: 512,
              lastModified: 1700000000000,
            },
          },
        ],
      },
    ],
  };

  const manifest: ManifestEntry[] = [
    {
      key: 'pair-1::only.jpg',
      pairId: 'pair-1',
      relativePath: 'only.jpg',
      localMtime: 1700000000000,
      localSize: 512,
      remoteId: 'drive-only',
      remoteMtime: 1700000001000,
      remoteSize: 512,
      syncedAt: 1700000001000,
      source: 'rp_drive_sync',
    },
  ];

  assert.equal(pruneCompletedQueueActions(queue, manifest), null);
});
