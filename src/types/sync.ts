export type SyncMode =
  | 'two_way'
  | 'upload_only'
  | 'upload_then_delete'
  | 'download_only'
  | 'download_then_delete'
  | 'mirror';

export type ConflictPolicy =
  | 'keep_both'
  | 'newer_wins'
  | 'larger_wins'
  | 'skip_flag';

export type ThemePreference = 'light_sage' | 'dark_steel' | 'system';

export type RowDensity = 'comfortable' | 'compact';

export type EngineState = 'ready' | 'syncing' | 'paused' | 'error';

export type CloudProvider = 'google_drive' | 'webdav';

export interface FolderFilters {
  excludePatterns: string[];
  includeHidden: boolean;
  skipAlreadySyncedByOtherApps: boolean;
  verifyMd5ForExistingMatches: boolean;
  deleteToTrash: boolean;
  minFileSizeMB: number;
  maxFileSizeMB: number; // 0 = unlimited
}

export interface FolderPair {
  id: string;
  name: string;
  accountId: string;
  provider: CloudProvider;
  remoteFolderId: string; // Drive folder ID or 'root'
  remotePath: string; // e.g. '/Redmi note 14 pro backup' or '/'
  localPath: string; // Display label e.g. 'DCIM / Camera' or directory handle name
  localHandleKey?: string; // IndexedDB key for FileSystemDirectoryHandle
  syncMode: SyncMode;
  enabled: boolean;
  filters: FolderFilters;
  lastSyncedAt?: string;
  driveChangeToken?: string;
  createdAt: string;
}

export interface CloudAccount {
  id: string;
  provider: CloudProvider;
  displayName: string;
  email: string;
  photoUrl?: string;
  storageUsedBytes: number;
  storageQuotaBytes: number;
  isConnected: boolean;
  webdavUrl?: string;
  webdavUsername?: string;
  connectedAt: string;
}

export type LogEntryKind =
  | 'session_start'
  | 'session_end'
  | 'uploaded'
  | 'downloaded'
  | 'already_synced'
  | 'deleted_local'
  | 'deleted_remote'
  | 'conflict_resolved'
  | 'skipped'
  | 'resumed'
  | 'error';

export interface SyncLogEntry {
  id: string;
  sessionId: string;
  pairId?: string;
  pairName?: string;
  kind: LogEntryKind;
  title: string;
  subtitle?: string;
  filePath?: string;
  fileSizeBytes?: number;
  timestamp: string; // ISO string
  severity: 'info' | 'success' | 'warning' | 'error';
}

export interface ManifestEntry {
  key: string; // `${pairId}::${relativePath}`
  pairId: string;
  relativePath: string;
  localMtime: number;
  localSize: number;
  remoteId: string;
  remoteMtime: number;
  remoteSize: number;
  md5Checksum?: string;
  syncedAt: number;
  source: 'rp_drive_sync' | 'adopted_existing';
}

export interface TransferCheckpoint {
  transferId: string;
  pairId: string;
  pairName: string;
  fileName: string;
  relativePath: string;
  direction: 'upload' | 'download';
  sessionUri?: string;
  remoteFileId?: string;
  bytesTransferred: number;
  totalBytes: number;
  chunkSizeBytes: number;
  status: 'in_progress' | 'paused' | 'interrupted' | 'completed' | 'failed';
  errorMessage?: string;
  updatedAt: string;
}

export interface RecentChangesSummary {
  uploaded: number;
  downloaded: number;
  deletedLocal: number;
  deletedRemote: number;
  alreadySyncedSkipped: number;
}

export interface SyncStatusState {
  engineState: EngineState;
  lastSyncStartedAt: string | null;
  lastSyncEndedAt: string | null;
  lastDurationSeconds: number | null;
  nextScheduledAt: string | null;
  statusMessage: string;
  recentChanges: RecentChangesSummary;
  activeSessionId: string | null;
  resumablePairIds?: string[];
  interruptedByNetwork?: boolean;
}

export type LiveSyncPhase =
  | 'scanning_local'
  | 'scanning_remote'
  | 'verifying_checksums'
  | 'comparing'
  | 'transferring';

export interface ActiveFileTransfer {
  id: string;
  fileName: string;
  direction: 'upload' | 'download';
  bytesTransferred: number;
  totalBytes: number;
  resumed?: boolean;
}

export interface LiveSyncProgress {
  phase: LiveSyncPhase;
  pairName: string;
  pairIndex: number;
  totalPairs: number;
  headline: string;
  currentItem?: string;
  startedAt: number;
  localFilesScanned: number;
  localFilesExpected?: number;
  localBytesScanned: number;
  remoteFilesScanned: number;
  remoteFoldersScanned: number;
  checksumsCompleted: number;
  checksumsTotal: number;
  actionsCompleted: number;
  actionsTotal: number;
  uploadedCount: number;
  downloadedCount: number;
  skippedCount: number;
  parallelConcurrency: number;
  activeTransfers: ActiveFileTransfer[];
  currentFileName?: string;
  currentFileBytes: number;
  currentFileTotalBytes: number;
  recentEvents: string[];
}

export interface PinRecord {
  kdf: 'PBKDF2-HMAC-SHA256';
  iterations: number;
  salt: string;
  hash: string;
}

export interface AppSettings {
  autosyncEnabled: boolean;
  intervalMinutes: 15 | 30 | 60 | 360 | 1440;
  instantWatcherEnabled: boolean;
  chunkSizeMB: 8 | 16 | 32;
  parallelThreads: 1 | 2 | 3 | 4 | 6;
  conflictPolicy: ConflictPolicy;
  wifiOnly: boolean;
  minBatteryPercent: number;
  verifyMd5Default: boolean;
  theme: ThemePreference;
  language: 'en' | 'es' | 'de' | 'fr' | 'ta' | 'hi';
  rowDensity: RowDensity;
  notifications: {
    onComplete: boolean;
    onError: boolean;
    onConflict: boolean;
  };
  security: {
    pinEnabled: boolean;
    pinRecord: PinRecord | null;
    requirePinOnOpen: boolean;
    requirePinForDestructive: boolean;
    autoLockMinutes: 0 | 1 | 5 | 15;
    encryptLocalMetadata: boolean;
  };
}

export interface LocalFileSnapshot {
  relativePath: string;
  name: string;
  size: number;
  lastModified: number;
  md5Checksum?: string;
}

export interface RemoteFileSnapshot {
  id: string;
  relativePath: string;
  name: string;
  size: number;
  modifiedTime: number;
  md5Checksum?: string;
  mimeType: string;
  trashed?: boolean;
}

export type ReconcileActionType =
  | 'upload_new'
  | 'upload_update'
  | 'download_new'
  | 'download_update'
  | 'delete_local'
  | 'delete_remote'
  | 'adopt_existing'
  | 'skip_filtered'
  | 'skip_conflict'
  | 'conflict_keep_both';

export interface ReconcileAction {
  type: ReconcileActionType;
  relativePath: string;
  reason: string;
  localFile?: LocalFileSnapshot;
  remoteFile?: RemoteFileSnapshot;
  manifest?: ManifestEntry;
  isDestructive: boolean;
}

export interface PendingMutationPlan {
  pair: FolderPair;
  actions: ReconcileAction[];
  uploadsCount: number;
  overwritesCount: number;
  downloadsCount: number;
  localDeletesCount: number;
  remoteDeletesCount: number;
  alreadySyncedCount: number;
  skippedCount: number;
}

export interface SavedPairQueue {
  pairId: string;
  pairName: string;
  remoteFolderId: string;
  folderIdEntries: Array<[string, string]>;
  remainingActions: ReconcileAction[];
  scannedLocalCount: number;
  scannedRemoteCount: number;
}

export interface SavedSyncQueue {
  createdAt: string;
  updatedAt: string;
  pairs: SavedPairQueue[];
}

export interface FolderIndexSnapshot {
  pairId: string;
  pairName: string;
  remoteFolderId: string;
  localFiles: LocalFileSnapshot[];
  localScanComplete: boolean;
  localScannedAt: string;
  remoteFiles?: RemoteFileSnapshot[];
  remoteFolderIdEntries?: Array<[string, string]>;
  remoteScanComplete: boolean;
  remoteScannedAt?: string;
  updatedAt: string;
}

export const SYNC_MODE_LABELS: Record<SyncMode, string> = {
  two_way: 'Two-way',
  upload_only: 'Upload only',
  upload_then_delete: 'Upload then delete',
  download_only: 'Download only',
  download_then_delete: 'Download then delete',
  mirror: 'Mirror (Local to Cloud)',
};

export const CONFLICT_POLICY_LABELS: Record<ConflictPolicy, string> = {
  keep_both: 'Keep both (timestamp suffix)',
  newer_wins: 'Newer file wins',
  larger_wins: 'Larger file wins',
  skip_flag: 'Skip & flag in history',
};

export const DEFAULT_FOLDER_FILTERS: FolderFilters = {
  excludePatterns: ['*.tmp', '*.part', '.DS_Store', 'Thumbs.db'],
  includeHidden: false,
  skipAlreadySyncedByOtherApps: true,
  verifyMd5ForExistingMatches: false,
  deleteToTrash: true,
  minFileSizeMB: 0,
  maxFileSizeMB: 0,
};

export const DEFAULT_APP_SETTINGS: AppSettings = {
  autosyncEnabled: true,
  intervalMinutes: 60,
  instantWatcherEnabled: true,
  chunkSizeMB: 16,
  parallelThreads: 3,
  conflictPolicy: 'keep_both',
  wifiOnly: false,
  minBatteryPercent: 15,
  verifyMd5Default: false,
  theme: 'light_sage',
  language: 'en',
  rowDensity: 'comfortable',
  notifications: {
    onComplete: true,
    onError: true,
    onConflict: true,
  },
  security: {
    pinEnabled: false,
    pinRecord: null,
    requirePinOnOpen: true,
    requirePinForDestructive: true,
    autoLockMinutes: 5,
    encryptLocalMetadata: true,
  },
};
