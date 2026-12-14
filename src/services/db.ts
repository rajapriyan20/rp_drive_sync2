import { openDB, DBSchema, IDBPDatabase } from 'idb';
import {
  AppSettings,
  CloudAccount,
  DEFAULT_APP_SETTINGS,
  DEFAULT_FOLDER_FILTERS,
  FolderIndexSnapshot,
  FolderPair,
  ManifestEntry,
  SavedSyncQueue,
  SyncLogEntry,
  SyncStatusState,
  TransferCheckpoint,
} from '../types/sync';
import {
  decryptJsonWithKey,
  decryptWithPassphrase,
  EncryptedEnvelope,
  encryptJsonWithKey,
  encryptWithPassphrase,
  generateDeviceMasterKey,
  isEncryptedEnvelope,
  isPassphraseEncryptedEnvelope,
} from './crypto';

interface EncryptedRecord {
  id: string;
  envelope: EncryptedEnvelope;
}

interface EncryptedManifestRecord {
  key: string;
  pairId: string;
  envelope: EncryptedEnvelope;
}

interface EncryptedCheckpointRecord {
  transferId: string;
  envelope: EncryptedEnvelope;
}

interface EncryptedLogRecord {
  id: string;
  timestamp: string;
  envelope: EncryptedEnvelope;
}

interface EncryptedFolderIndexRecord {
  pairId: string;
  envelope: EncryptedEnvelope;
}

interface RpDriveSyncSchema extends DBSchema {
  kv: {
    key: string;
    value: unknown;
  };
  cryptoKeys: {
    key: string;
    value: CryptoKey;
  };
  accounts: {
    key: string;
    value: EncryptedRecord | CloudAccount;
  };
  pairs: {
    key: string;
    value: EncryptedRecord | FolderPair;
  };
  dirHandles: {
    key: string;
    value: FileSystemDirectoryHandle;
  };
  manifest: {
    key: string;
    value: EncryptedManifestRecord | ManifestEntry;
    indexes: { 'by-pair': string };
  };
  checkpoints: {
    key: string;
    value: EncryptedCheckpointRecord | TransferCheckpoint;
  };
  logs: {
    key: string;
    value: EncryptedLogRecord | SyncLogEntry;
    indexes: { 'by-timestamp': string };
  };
  folderIndexes: {
    key: string;
    value: EncryptedFolderIndexRecord | FolderIndexSnapshot;
  };
}

const DB_NAME = 'rp-drive-sync-db';
const DB_VERSION = 3;
const MASTER_KEY_ID = 'device-aes-256-gcm-v1';

const LEGACY_SAMPLE_IDS = {
  accounts: new Set(['demo-gdrive-primary']),
  pairs: new Set(['pair-camera-backup', 'pair-work-docs', 'pair-video-archive']),
  checkpoints: new Set(['ckpt-4k-video-01']),
  sessionId: 'session-seed-001',
};

let dbPromise: Promise<IDBPDatabase<RpDriveSyncSchema>> | null = null;
let cachedMasterKey: CryptoKey | null = null;

function getDb(): Promise<IDBPDatabase<RpDriveSyncSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<RpDriveSyncSchema>(DB_NAME, DB_VERSION, {
      upgrade(db, oldVersion) {
        if (!db.objectStoreNames.contains('kv')) {
          db.createObjectStore('kv');
        }
        if (!db.objectStoreNames.contains('cryptoKeys')) {
          db.createObjectStore('cryptoKeys');
        }
        if (!db.objectStoreNames.contains('accounts')) {
          db.createObjectStore('accounts', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('pairs')) {
          db.createObjectStore('pairs', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('dirHandles')) {
          db.createObjectStore('dirHandles');
        }
        if (!db.objectStoreNames.contains('manifest')) {
          const store = db.createObjectStore('manifest', { keyPath: 'key' });
          store.createIndex('by-pair', 'pairId');
        }
        if (!db.objectStoreNames.contains('checkpoints')) {
          db.createObjectStore('checkpoints', { keyPath: 'transferId' });
        }
        if (!db.objectStoreNames.contains('logs')) {
          const store = db.createObjectStore('logs', { keyPath: 'id' });
          store.createIndex('by-timestamp', 'timestamp');
        }
        if (!db.objectStoreNames.contains('folderIndexes')) {
          db.createObjectStore('folderIndexes', { keyPath: 'pairId' });
        }

        // Upgrade from v1 -> v2 -> v3 preserves user data while adding new stores.
        void oldVersion;
      },
    });
  }
  return dbPromise;
}

async function getDeviceMasterKey(): Promise<CryptoKey> {
  if (cachedMasterKey) return cachedMasterKey;
  const db = await getDb();
  const existing = await db.get('cryptoKeys', MASTER_KEY_ID);
  if (existing) {
    cachedMasterKey = existing;
    return existing;
  }
  const fresh = await generateDeviceMasterKey();
  await db.put('cryptoKeys', fresh, MASTER_KEY_ID);
  cachedMasterKey = fresh;
  return fresh;
}

async function unpackRecord<T>(raw: unknown, key: CryptoKey): Promise<T | null> {
  if (!raw || typeof raw !== 'object') return null;
  const maybeWrapped = raw as { envelope?: unknown };
  if (maybeWrapped.envelope && isEncryptedEnvelope(maybeWrapped.envelope)) {
    try {
      return await decryptJsonWithKey<T>(key, maybeWrapped.envelope);
    } catch {
      return null;
    }
  }
  if (isEncryptedEnvelope(raw)) {
    try {
      return await decryptJsonWithKey<T>(key, raw);
    } catch {
      return null;
    }
  }
  return raw as T;
}

export function createCleanInitialStatus(): SyncStatusState {
  return {
    engineState: 'ready',
    lastSyncStartedAt: null,
    lastSyncEndedAt: null,
    lastDurationSeconds: null,
    nextScheduledAt: null,
    statusMessage: 'Ready',
    recentChanges: {
      uploaded: 0,
      downloaded: 0,
      deletedLocal: 0,
      deletedRemote: 0,
      alreadySyncedSkipped: 0,
    },
    activeSessionId: null,
  };
}

export interface HydratedStore {
  settings: AppSettings;
  status: SyncStatusState;
  accounts: CloudAccount[];
  pairs: FolderPair[];
  checkpoints: TransferCheckpoint[];
  logs: SyncLogEntry[];
  manifest: ManifestEntry[];
  savedQueue: SavedSyncQueue | null;
  folderIndexes: Record<string, FolderIndexSnapshot>;
}

export async function hydrateDatabase(): Promise<HydratedStore> {
  const db = await getDb();
  const key = await getDeviceMasterKey();

  const [
    rawSettings,
    rawStatus,
    rawSavedQueue,
    rawAccounts,
    rawPairs,
    rawCheckpoints,
    rawLogs,
    rawManifest,
    rawFolderIndexes,
    purgedV2,
  ] = await Promise.all([
    db.get('kv', 'settings'),
    db.get('kv', 'status'),
    db.get('kv', 'saved-sync-queue'),
    db.getAll('accounts'),
    db.getAll('pairs'),
    db.getAll('checkpoints'),
    db.getAll('logs'),
    db.getAll('manifest'),
    db.getAll('folderIndexes'),
    db.get('kv', 'clean-v2-purged'),
  ]);

  const unpackedSettings = await unpackRecord<Partial<AppSettings>>(rawSettings, key);
  const unpackedStatus = await unpackRecord<SyncStatusState>(rawStatus, key);
  const unpackedSavedQueue = await unpackRecord<SavedSyncQueue>(rawSavedQueue, key);

  let accounts = (
    await Promise.all(rawAccounts.map((r) => unpackRecord<CloudAccount>(r, key)))
  ).filter((x): x is CloudAccount => Boolean(x));

  let pairs = (
    await Promise.all(rawPairs.map((r) => unpackRecord<FolderPair>(r, key)))
  ).filter((x): x is FolderPair => Boolean(x));

  let checkpoints = (
    await Promise.all(rawCheckpoints.map((r) => unpackRecord<TransferCheckpoint>(r, key)))
  ).filter((x): x is TransferCheckpoint => Boolean(x));

  let logs = (
    await Promise.all(rawLogs.map((r) => unpackRecord<SyncLogEntry>(r, key)))
  ).filter((x): x is SyncLogEntry => Boolean(x));

  const manifest = (
    await Promise.all(rawManifest.map((r) => unpackRecord<ManifestEntry>(r, key)))
  ).filter((x): x is ManifestEntry => Boolean(x));

  const folderIndexList = (
    await Promise.all(
      rawFolderIndexes.map((r) => unpackRecord<FolderIndexSnapshot>(r, key))
    )
  ).filter((x): x is FolderIndexSnapshot => Boolean(x));
  const folderIndexes: Record<string, FolderIndexSnapshot> = {};
  for (const idx of folderIndexList) {
    if (idx.pairId) {
      folderIndexes[idx.pairId] = idx;
    }
  }

  let status = unpackedStatus || createCleanInitialStatus();

  // One-time cleanup if an earlier build had seeded sample records in this browser
  if (!purgedV2) {
    const hadSampleAccount = accounts.some((a) => LEGACY_SAMPLE_IDS.accounts.has(a.id));
    const hadSampleLogs = logs.some((l) => l.sessionId === LEGACY_SAMPLE_IDS.sessionId);

    if (hadSampleAccount || hadSampleLogs) {
      const tx = db.transaction(
        ['accounts', 'pairs', 'checkpoints', 'logs', 'kv'],
        'readwrite'
      );
      for (const id of LEGACY_SAMPLE_IDS.accounts) await tx.objectStore('accounts').delete(id);
      for (const id of LEGACY_SAMPLE_IDS.pairs) await tx.objectStore('pairs').delete(id);
      for (const id of LEGACY_SAMPLE_IDS.checkpoints) await tx.objectStore('checkpoints').delete(id);
      for (const log of logs) {
        if (log.sessionId === LEGACY_SAMPLE_IDS.sessionId) {
          await tx.objectStore('logs').delete(log.id);
        }
      }
      status = createCleanInitialStatus();
      await tx.objectStore('kv').put(await encryptJsonWithKey(key, status), 'status');
      await tx.objectStore('kv').put(true, 'clean-v2-purged');
      await tx.done;

      accounts = accounts.filter((a) => !LEGACY_SAMPLE_IDS.accounts.has(a.id));
      pairs = pairs.filter((p) => !LEGACY_SAMPLE_IDS.pairs.has(p.id));
      checkpoints = checkpoints.filter((c) => !LEGACY_SAMPLE_IDS.checkpoints.has(c.transferId));
      logs = logs.filter((l) => l.sessionId !== LEGACY_SAMPLE_IDS.sessionId);
    } else {
      await db.put('kv', true, 'clean-v2-purged');
    }
  }

  logs.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));

  // Auto-clean any stale 100%-completed or already-manifested checkpoints left over from earlier runs
  const manifestByKey = new Map(manifest.map((m) => [m.key, m]));
  const staleCheckpointIds: string[] = [];
  const cleanedCheckpoints: TransferCheckpoint[] = [];

  for (const ckpt of checkpoints) {
    const isEmptyOrComplete =
      ckpt.totalBytes <= 0 ||
      ckpt.bytesTransferred <= 0 ||
      ckpt.bytesTransferred >= ckpt.totalBytes;
    const manifestEntry = manifestByKey.get(`${ckpt.pairId}::${ckpt.relativePath}`);
    const alreadySynced = Boolean(
      manifestEntry &&
        (manifestEntry.localSize === ckpt.totalBytes ||
          manifestEntry.remoteSize === ckpt.totalBytes)
    );
    if (isEmptyOrComplete || alreadySynced) {
      staleCheckpointIds.push(ckpt.transferId);
      continue;
    }
    cleanedCheckpoints.push(
      ckpt.status === 'in_progress' ? { ...ckpt, status: 'paused' } : ckpt
    );
  }

  if (staleCheckpointIds.length > 0) {
    const tx = db.transaction('checkpoints', 'readwrite');
    for (const id of staleCheckpointIds) {
      await tx.store.delete(id);
    }
    await tx.done;
  }
  checkpoints = cleanedCheckpoints;

  const mergedSettings: AppSettings = {
    ...DEFAULT_APP_SETTINGS,
    ...(unpackedSettings || {}),
    notifications: {
      ...DEFAULT_APP_SETTINGS.notifications,
      ...(unpackedSettings?.notifications || {}),
    },
    security: {
      ...DEFAULT_APP_SETTINGS.security,
      ...(unpackedSettings?.security || {}),
    },
  };

  return {
    settings: mergedSettings,
    status,
    accounts,
    pairs,
    checkpoints,
    logs,
    manifest,
    savedQueue: unpackedSavedQueue && unpackedSavedQueue.pairs?.length ? unpackedSavedQueue : null,
    folderIndexes,
  };
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  const db = await getDb();
  const key = await getDeviceMasterKey();
  const envelope = await encryptJsonWithKey(key, settings);
  await db.put('kv', envelope, 'settings');
}

export async function saveStatus(status: SyncStatusState): Promise<void> {
  const db = await getDb();
  const key = await getDeviceMasterKey();
  const envelope = await encryptJsonWithKey(key, status);
  await db.put('kv', envelope, 'status');
}

export async function saveSyncQueue(queue: SavedSyncQueue): Promise<void> {
  const db = await getDb();
  const key = await getDeviceMasterKey();
  const envelope = await encryptJsonWithKey(key, queue);
  await db.put('kv', envelope, 'saved-sync-queue');
}

export async function clearSyncQueue(): Promise<void> {
  const db = await getDb();
  await db.delete('kv', 'saved-sync-queue');
}

export async function saveAccount(account: CloudAccount): Promise<void> {
  const db = await getDb();
  const key = await getDeviceMasterKey();
  const envelope = await encryptJsonWithKey(key, account);
  await db.put('accounts', { id: account.id, envelope });
}

export async function deleteAccount(accountId: string): Promise<void> {
  const db = await getDb();
  await db.delete('accounts', accountId);
}

export async function saveFolderPair(pair: FolderPair): Promise<void> {
  const db = await getDb();
  const key = await getDeviceMasterKey();
  const envelope = await encryptJsonWithKey(key, pair);
  await db.put('pairs', { id: pair.id, envelope });
}

export async function saveFolderIndex(index: FolderIndexSnapshot): Promise<void> {
  const db = await getDb();
  const key = await getDeviceMasterKey();
  const envelope = await encryptJsonWithKey(key, index);
  await db.put('folderIndexes', { pairId: index.pairId, envelope });
}

export async function getFolderIndex(
  pairId: string
): Promise<FolderIndexSnapshot | null> {
  const db = await getDb();
  const key = await getDeviceMasterKey();
  const raw = await db.get('folderIndexes', pairId);
  return unpackRecord<FolderIndexSnapshot>(raw, key);
}

export async function deleteFolderIndex(pairId: string): Promise<void> {
  const db = await getDb();
  await db.delete('folderIndexes', pairId);
}

export async function deleteFolderPair(pairId: string): Promise<void> {
  const db = await getDb();
  await db.delete('pairs', pairId);
  await db.delete('dirHandles', pairId);
  await db.delete('folderIndexes', pairId);
  const manifestEntries = await db.getAllFromIndex('manifest', 'by-pair', pairId);
  const tx = db.transaction('manifest', 'readwrite');
  for (const m of manifestEntries) {
    await tx.store.delete(m.key);
  }
  await tx.done;
}

export async function saveDirectoryHandle(
  handleKey: string,
  handle: FileSystemDirectoryHandle
): Promise<void> {
  const db = await getDb();
  await db.put('dirHandles', handle, handleKey);
}

export async function getDirectoryHandle(
  handleKey: string
): Promise<FileSystemDirectoryHandle | undefined> {
  const db = await getDb();
  return db.get('dirHandles', handleKey);
}

export async function saveManifestEntries(entries: ManifestEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const db = await getDb();
  const key = await getDeviceMasterKey();
  const encrypted = await Promise.all(
    entries.map(async (e) => ({
      key: e.key,
      pairId: e.pairId,
      envelope: await encryptJsonWithKey(key, e),
    }))
  );
  const tx = db.transaction('manifest', 'readwrite');
  for (const item of encrypted) {
    await tx.store.put(item);
  }
  await tx.done;
}

export async function deleteManifestKey(key: string): Promise<void> {
  const db = await getDb();
  await db.delete('manifest', key);
}

export async function saveCheckpoint(ckpt: TransferCheckpoint): Promise<void> {
  const db = await getDb();
  const key = await getDeviceMasterKey();
  const envelope = await encryptJsonWithKey(key, ckpt);
  await db.put('checkpoints', { transferId: ckpt.transferId, envelope });
}

export async function deleteCheckpoint(transferId: string): Promise<void> {
  const db = await getDb();
  await db.delete('checkpoints', transferId);
}

export async function appendLogEntries(entries: SyncLogEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const db = await getDb();
  const key = await getDeviceMasterKey();
  const encrypted = await Promise.all(
    entries.map(async (entry) => ({
      id: entry.id,
      timestamp: entry.timestamp,
      envelope: await encryptJsonWithKey(key, entry),
    }))
  );
  const tx = db.transaction('logs', 'readwrite');
  for (const item of encrypted) {
    await tx.store.put(item);
  }
  await tx.done;
}

export async function clearAllLogs(): Promise<void> {
  const db = await getDb();
  await db.clear('logs');
}

/**
 * Securely wipes all locally stored configuration, manifests, directory handles,
 * logs, checkpoints, and the device encryption key.
 */
export async function wipeAllLocalData(): Promise<void> {
  const db = await getDb();
  const stores = [
    'kv',
    'cryptoKeys',
    'accounts',
    'pairs',
    'dirHandles',
    'manifest',
    'checkpoints',
    'logs',
    'folderIndexes',
  ] as const;
  const tx = db.transaction(stores, 'readwrite');
  for (const s of stores) {
    await tx.objectStore(s).clear();
  }
  await tx.done;
  cachedMasterKey = null;
  if (typeof caches !== 'undefined') {
    const names = await caches.keys();
    await Promise.all(names.map((n) => caches.delete(n)));
  }
}

export interface PortableBackupConfig {
  version: string;
  exportedAt: string;
  settings: Omit<AppSettings, 'security'>;
  pairs: FolderPair[];
}

export async function buildExportConfigJson(
  settings: AppSettings,
  pairs: FolderPair[],
  passphrase?: string
): Promise<string> {
  const { security: _excludedSecurity, ...portableSettings } = settings;
  const payload: PortableBackupConfig = {
    version: '1.0.0',
    exportedAt: new Date().toISOString(),
    settings: portableSettings,
    pairs: pairs.map((p) => ({ ...p, localHandleKey: undefined })),
  };

  if (passphrase && passphrase.trim().length > 0) {
    const encrypted = await encryptWithPassphrase(passphrase.trim(), payload);
    return JSON.stringify(
      {
        app: 'RP Drive Sync',
        encrypted: true,
        envelope: encrypted,
      },
      null,
      2
    );
  }

  return JSON.stringify(payload, null, 2);
}

export async function parseImportConfigJson(
  raw: string,
  passphrase?: string
): Promise<PortableBackupConfig> {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid backup file format.');
  }

  let data: Partial<PortableBackupConfig>;
  if (parsed.encrypted === true && isPassphraseEncryptedEnvelope(parsed.envelope)) {
    if (!passphrase || !passphrase.trim()) {
      throw new Error('PASSPHRASE_REQUIRED');
    }
    try {
      data = await decryptWithPassphrase<Partial<PortableBackupConfig>>(
        passphrase.trim(),
        parsed.envelope
      );
    } catch {
      throw new Error('Incorrect backup passphrase or tampered backup file.');
    }
  } else {
    data = parsed as Partial<PortableBackupConfig>;
  }

  if (!Array.isArray(data.pairs)) {
    throw new Error('Invalid backup file format: missing folder pairs.');
  }

  return {
    version: String(data.version || '1.0.0'),
    exportedAt: String(data.exportedAt || new Date().toISOString()),
    settings: {
      ...DEFAULT_APP_SETTINGS,
      ...(data.settings || {}),
    },
    pairs: data.pairs.map((p) => ({
      ...p,
      filters: { ...DEFAULT_FOLDER_FILTERS, ...(p.filters || {}) },
    })),
  };
}
