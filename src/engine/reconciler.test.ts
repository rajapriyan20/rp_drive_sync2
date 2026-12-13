import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FOLDER_FILTERS,
  FolderPair,
  LocalFileSnapshot,
  ManifestEntry,
  RemoteFileSnapshot,
} from '../types/sync';
import {
  buildConflictCopyPath,
  matchesExclusionFilter,
  reconcileFolderPair,
} from './reconciler';

function makePair(overrides: Partial<FolderPair> = {}): FolderPair {
  return {
    id: 'pair-1',
    name: 'Camera Backup',
    accountId: 'acc-1',
    provider: 'google_drive',
    remoteFolderId: 'folder-1',
    remotePath: '/Camera Backup',
    localPath: 'DCIM/Camera',
    syncMode: 'two_way',
    enabled: true,
    filters: { ...DEFAULT_FOLDER_FILTERS },
    createdAt: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

test('detects files already synced by other apps and uploads only remaining files', () => {
  const pair = makePair({ syncMode: 'upload_only' });
  const localFiles: LocalFileSnapshot[] = [
    {
      relativePath: 'VID_20260331.mp4',
      name: 'VID_20260331.mp4',
      size: 1_621_350_000,
      lastModified: 1711843200000,
      md5Checksum: 'aaa111',
    },
    {
      relativePath: 'IMG_20260401.jpg',
      name: 'IMG_20260401.jpg',
      size: 4_500_000,
      lastModified: 1711929600000,
      md5Checksum: 'bbb222',
    },
  ];
  // VID_20260331.mp4 was already uploaded earlier by another app (not in local manifest!)
  const remoteFiles: RemoteFileSnapshot[] = [
    {
      id: 'drive-vid-1',
      relativePath: 'VID_20260331.mp4',
      name: 'VID_20260331.mp4',
      size: 1_621_350_000,
      modifiedTime: 1711845000000, // different mtime on Drive
      md5Checksum: 'aaa111',
      mimeType: 'video/mp4',
    },
  ];

  const plan = reconcileFolderPair({
    pair,
    localFiles,
    remoteFiles,
    manifestEntries: [], // empty manifest (fresh app install)
    conflictPolicy: 'keep_both',
  });

  assert.equal(plan.alreadySyncedCount, 1);
  assert.equal(plan.uploadsCount, 1);
  assert.equal(
    plan.actions.find((a) => a.relativePath === 'VID_20260331.mp4')?.type,
    'adopt_existing'
  );
  assert.equal(
    plan.actions.find((a) => a.relativePath === 'IMG_20260401.jpg')?.type,
    'upload_new'
  );
});

test('two-way mode propagates deletions using manifest state', () => {
  const pair = makePair({ syncMode: 'two_way' });
  const manifest: ManifestEntry[] = [
    {
      key: 'pair-1::notes.txt',
      pairId: 'pair-1',
      relativePath: 'notes.txt',
      localMtime: 1000,
      localSize: 500,
      remoteId: 'drive-notes',
      remoteMtime: 1000,
      remoteSize: 500,
      syncedAt: 1000,
      source: 'rp_drive_sync',
    },
    {
      key: 'pair-1::report.pdf',
      pairId: 'pair-1',
      relativePath: 'report.pdf',
      localMtime: 1000,
      localSize: 2048,
      remoteId: 'drive-report',
      remoteMtime: 1000,
      remoteSize: 2048,
      syncedAt: 1000,
      source: 'rp_drive_sync',
    },
  ];

  // notes.txt was deleted locally; report.pdf was deleted in Drive
  const plan = reconcileFolderPair({
    pair,
    localFiles: [
      { relativePath: 'report.pdf', name: 'report.pdf', size: 2048, lastModified: 1000 },
    ],
    remoteFiles: [
      {
        id: 'drive-notes',
        relativePath: 'notes.txt',
        name: 'notes.txt',
        size: 500,
        modifiedTime: 1000,
        mimeType: 'text/plain',
      },
    ],
    manifestEntries: manifest,
    conflictPolicy: 'keep_both',
  });

  assert.equal(plan.remoteDeletesCount, 1);
  assert.equal(plan.localDeletesCount, 1);
  assert.equal(
    plan.actions.find((a) => a.relativePath === 'notes.txt')?.type,
    'delete_remote'
  );
  assert.equal(
    plan.actions.find((a) => a.relativePath === 'report.pdf')?.type,
    'delete_local'
  );
});

test('conflict resolution respects newer_wins, larger_wins, keep_both, and skip_flag', () => {
  const pair = makePair({ syncMode: 'two_way' });
  const manifest: ManifestEntry[] = [
    {
      key: 'pair-1::doc.docx',
      pairId: 'pair-1',
      relativePath: 'doc.docx',
      localMtime: 1000,
      localSize: 100,
      remoteId: 'drive-doc',
      remoteMtime: 1000,
      remoteSize: 100,
      syncedAt: 1000,
      source: 'rp_drive_sync',
    },
  ];
  const local: LocalFileSnapshot[] = [
    { relativePath: 'doc.docx', name: 'doc.docx', size: 150, lastModified: 5000 },
  ];
  const remote: RemoteFileSnapshot[] = [
    {
      id: 'drive-doc',
      relativePath: 'doc.docx',
      name: 'doc.docx',
      size: 300,
      modifiedTime: 4000,
      mimeType: 'application/octet-stream',
    },
  ];

  assert.equal(
    reconcileFolderPair({ pair, localFiles: local, remoteFiles: remote, manifestEntries: manifest, conflictPolicy: 'newer_wins' }).actions[0]?.type,
    'upload_update'
  );
  assert.equal(
    reconcileFolderPair({ pair, localFiles: local, remoteFiles: remote, manifestEntries: manifest, conflictPolicy: 'larger_wins' }).actions[0]?.type,
    'download_update'
  );
  assert.equal(
    reconcileFolderPair({ pair, localFiles: local, remoteFiles: remote, manifestEntries: manifest, conflictPolicy: 'keep_both' }).actions[0]?.type,
    'conflict_keep_both'
  );
  assert.equal(
    reconcileFolderPair({ pair, localFiles: local, remoteFiles: remote, manifestEntries: manifest, conflictPolicy: 'skip_flag' }).actions[0]?.type,
    'skip_conflict'
  );
});

test('exclusion filters skip temp files, hidden files, and glob patterns', () => {
  assert.ok(matchesExclusionFilter('cache/foo.tmp', 100, DEFAULT_FOLDER_FILTERS));
  assert.ok(matchesExclusionFilter('.hidden/secret.txt', 100, DEFAULT_FOLDER_FILTERS));
  assert.equal(matchesExclusionFilter('DCIM/photo.jpg', 5_000_000, DEFAULT_FOLDER_FILTERS), null);
  assert.match(buildConflictCopyPath('docs/plan.pdf', 1700000000000), /^docs\/plan \(conflict \d{8}_\d{6}\)\.pdf$/);
});
