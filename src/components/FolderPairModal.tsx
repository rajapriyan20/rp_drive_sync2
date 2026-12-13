import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronRight,
  Cloud,
  Folder,
  FolderOpen,
  FolderPlus,
  Smartphone,
  X,
} from 'lucide-react';
import {
  CloudAccount,
  DEFAULT_FOLDER_FILTERS,
  FolderPair,
  SYNC_MODE_LABELS,
  SyncMode,
} from '../types/sync';
import { getAccessToken } from '../services/auth';
import {
  createDriveFolder,
  DriveFolderItem,
  listDriveSubfolders,
} from '../services/driveApi';
import { isFileSystemAccessSupported, pickLocalDirectory } from '../services/localFs';

interface FolderPairModalProps {
  isOpen: boolean;
  editingPair: FolderPair | null;
  accounts: CloudAccount[];
  onClose: () => void;
  onSave: (
    pair: FolderPair,
    pickedLocalHandle?: FileSystemDirectoryHandle,
    pickedMobileFiles?: File[]
  ) => void;
}

const SYNC_MODE_DESCRIPTIONS: Record<SyncMode, string> = {
  two_way: 'Sync new, modified, and deleted files in both directions.',
  upload_only: 'Upload new/changed local files to Google Drive. Never deletes remote files.',
  upload_then_delete: 'Upload remaining local files to Drive, then remove the local copy.',
  download_only: 'Download new/changed files from Drive to device. Never deletes remote.',
  download_then_delete: 'Download files from Drive, then remove them from cloud storage.',
  mirror: 'Make Google Drive an exact mirror of the local folder (deletes extra remote files).',
};

export const FolderPairModal: React.FC<FolderPairModalProps> = ({
  isOpen,
  editingPair,
  accounts,
  onClose,
  onSave,
}) => {
  const [name, setName] = useState('');
  const [accountId, setAccountId] = useState('');
  const [remoteFolderId, setRemoteFolderId] = useState('root');
  const [remotePath, setRemotePath] = useState('/');
  const [localPath, setLocalPath] = useState('');
  const [pickedHandle, setPickedHandle] = useState<FileSystemDirectoryHandle | undefined>(
    undefined
  );
  const [pickedMobileFiles, setPickedMobileFiles] = useState<File[] | undefined>(undefined);
  const [syncMode, setSyncMode] = useState<SyncMode>('two_way');
  const [skipAlreadySynced, setSkipAlreadySynced] = useState(true);
  const [verifyMd5, setVerifyMd5] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [fsError, setFsError] = useState<string | null>(null);

  const mobileFolderInputRef = useRef<HTMLInputElement | null>(null);
  const mobileFilesInputRef = useRef<HTMLInputElement | null>(null);

  // Live Google Drive folder browser state
  const [showDriveBrowser, setShowDriveBrowser] = useState(false);
  const [driveBreadcrumbs, setDriveBreadcrumbs] = useState<
    Array<{ id: string; name: string }>
  >([{ id: 'root', name: 'My Drive' }]);
  const [driveFolders, setDriveFolders] = useState<DriveFolderItem[]>([]);
  const [driveLoading, setDriveLoading] = useState(false);
  const [driveError, setDriveError] = useState<string | null>(null);
  const [newSubfolderName, setNewSubfolderName] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setValidationError(null);
    setFsError(null);
    setShowDriveBrowser(false);
    setPickedHandle(undefined);
    setPickedMobileFiles(undefined);

    if (editingPair) {
      setName(editingPair.name);
      setAccountId(editingPair.accountId);
      setRemoteFolderId(editingPair.remoteFolderId || 'root');
      setRemotePath(editingPair.remotePath);
      setLocalPath(editingPair.localPath);
      setSyncMode(editingPair.syncMode);
      setSkipAlreadySynced(editingPair.filters.skipAlreadySyncedByOtherApps);
      setVerifyMd5(editingPair.filters.verifyMd5ForExistingMatches);
    } else {
      const preferredAccount = accounts.find((a) => a.isConnected) || accounts[0];
      setName('');
      setAccountId(preferredAccount?.id || '');
      setRemoteFolderId('root');
      setRemotePath('/');
      setLocalPath('');
      setSyncMode('two_way');
      setSkipAlreadySynced(true);
      setVerifyMd5(false);
    }
  }, [isOpen, editingPair, accounts]);

  if (!isOpen) return null;

  const selectedAccount = accounts.find((a) => a.id === accountId);
  const liveAccessToken = selectedAccount ? getAccessToken(selectedAccount.email) : null;

  const loadDriveDirectory = async (
    folderId: string,
    nextCrumbs: Array<{ id: string; name: string }>
  ) => {
    if (!liveAccessToken) return;
    setDriveLoading(true);
    setDriveError(null);
    try {
      const folders = await listDriveSubfolders(liveAccessToken, folderId);
      setDriveFolders(folders);
      setDriveBreadcrumbs(nextCrumbs);
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Unable to load Drive folders');
    } finally {
      setDriveLoading(false);
    }
  };

  const handleOpenDriveBrowser = () => {
    setShowDriveBrowser(true);
    void loadDriveDirectory('root', [{ id: 'root', name: 'My Drive' }]);
  };

  const handleCreateDriveSubfolder = async () => {
    const clean = newSubfolderName.trim();
    if (!clean || !liveAccessToken) return;
    const parentId = driveBreadcrumbs[driveBreadcrumbs.length - 1]?.id || 'root';
    setDriveLoading(true);
    setDriveError(null);
    try {
      const created = await createDriveFolder(liveAccessToken, clean, parentId);
      setNewSubfolderName('');
      setDriveFolders((prev) =>
        [...prev, created].sort((a, b) => a.name.localeCompare(b.name))
      );
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Could not create folder');
    } finally {
      setDriveLoading(false);
    }
  };

  const handlePickLocalDir = async () => {
    setFsError(null);
    try {
      const handle = await pickLocalDirectory();
      setPickedHandle(handle);
      setPickedMobileFiles(undefined);
      setLocalPath(handle.name);
      if (!name.trim()) {
        setName(`${handle.name} Sync`);
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      setFsError(
        err instanceof Error
          ? err.message
          : 'Direct folder picker unavailable — use Select files from phone instead.'
      );
    }
  };

  const handleMobileFilesSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files;
    if (!list || list.length === 0) return;
    const files = Array.from(list);
    setPickedMobileFiles(files);
    setPickedHandle(undefined);
    const firstRel = (files[0] as File & { webkitRelativePath?: string }).webkitRelativePath;
    const folderName = firstRel && firstRel.includes('/')
      ? firstRel.split('/')[0]
      : `${files.length} selected ${files.length === 1 ? 'file' : 'files'}`;
    setLocalPath(folderName);
    if (!name.trim()) {
      setName(`${folderName} Backup`);
    }
    setValidationError(null);
    setFsError(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    const cleanLocal = localPath.trim();
    const cleanRemote = remotePath.trim();

    if (!cleanName) {
      setValidationError('Please enter a name for this folder pair.');
      return;
    }
    if (!accountId) {
      setValidationError('Please connect a Google Drive or WebDAV account first.');
      return;
    }
    if (!cleanRemote) {
      setValidationError('Please enter or select a remote cloud folder path.');
      return;
    }
    if (!cleanLocal) {
      setValidationError('Please select a local folder or files from your device.');
      return;
    }

    const pairId = editingPair?.id || `pair-${Date.now()}`;
    const normalizedRemote = cleanRemote.startsWith('/') ? cleanRemote : `/${cleanRemote}`;

    const savedPair: FolderPair = {
      id: pairId,
      name: cleanName,
      accountId,
      provider: selectedAccount?.provider || 'google_drive',
      remoteFolderId: remoteFolderId || 'root',
      remotePath: normalizedRemote,
      localPath: cleanLocal,
      localHandleKey: pickedHandle ? pairId : editingPair?.localHandleKey,
      syncMode,
      enabled: editingPair ? editingPair.enabled : true,
      filters: {
        ...(editingPair?.filters || DEFAULT_FOLDER_FILTERS),
        skipAlreadySyncedByOtherApps: skipAlreadySynced,
        verifyMd5ForExistingMatches: verifyMd5,
      },
      lastSyncedAt: editingPair?.lastSyncedAt,
      createdAt: editingPair?.createdAt || new Date().toISOString(),
    };

    onSave(savedPair, pickedHandle, pickedMobileFiles);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="folder-pair-modal-title"
    >
      <div className="my-8 w-full max-w-xl rounded-2xl border border-[#DCE5D5] bg-[#F7F9F4] shadow-2xl dark:border-[#2C3A32] dark:bg-[#171E1A]">
        <div className="flex items-center justify-between border-b border-[#DCE5D5] px-6 py-4 dark:border-[#27322C]">
          <h2
            id="folder-pair-modal-title"
            className="text-lg font-semibold text-[#18231A] dark:text-[#E6EFE7]"
          >
            {editingPair ? 'Edit synced folder pair' : 'Add synced folder pair'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[#546457] hover:bg-[#E4ECE0] dark:text-[#9AA99D] dark:hover:bg-[#232F28]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 px-6 py-5" noValidate>
          {validationError && (
            <div
              role="alert"
              className="rounded-xl border border-[#F2B8B5] bg-[#FDECEB] px-4 py-2.5 text-sm text-[#8A1C1C] dark:border-[#63292B] dark:bg-[#311819] dark:text-[#FCA5A5]"
            >
              {validationError}
            </div>
          )}

          <div>
            <label
              htmlFor="pair-name-input"
              className="block text-xs font-semibold text-[#3B4B3E] dark:text-[#B5C6B8]"
            >
              Pair name
            </label>
            <input
              id="pair-name-input"
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setValidationError(null);
              }}
              placeholder="e.g. Camera Backup or Documents"
              className="mt-1.5 w-full rounded-xl border border-[#CED9C7] bg-white px-3.5 py-2.5 text-sm text-[#18231A] focus:border-[#2E7D32] focus:outline-none dark:border-[#304036] dark:bg-[#111613] dark:text-[#E6EFE7]"
            />
          </div>

          <div>
            <label
              htmlFor="pair-account-select"
              className="block text-xs font-semibold text-[#3B4B3E] dark:text-[#B5C6B8]"
            >
              Cloud account
            </label>
            {accounts.length === 0 ? (
              <p className="mt-1.5 rounded-xl border border-[#E6CA7A] bg-[#FFF9C4] px-3.5 py-2.5 text-xs text-[#5D4200] dark:border-[#5C4C1E] dark:bg-[#2E2714] dark:text-[#FDE68A]">
                No cloud account connected yet. Sign in with Google Drive on the Status tab or in Settings → Cloud Accounts.
              </p>
            ) : (
              <select
                id="pair-account-select"
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-[#CED9C7] bg-white px-3.5 py-2.5 text-sm text-[#18231A] focus:border-[#2E7D32] focus:outline-none dark:border-[#304036] dark:bg-[#111613] dark:text-[#E6EFE7]"
              >
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.provider === 'google_drive' ? 'Google Drive' : 'WebDAV'} — {acc.email}
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* Remote Folder Path + Real Drive Browser */}
          <div>
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="pair-remote-path"
                className="block text-xs font-semibold text-[#3B4B3E] dark:text-[#B5C6B8]"
              >
                Remote folder in Google Drive
              </label>
              {liveAccessToken && (
                <button
                  type="button"
                  onClick={handleOpenDriveBrowser}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#2E7D32] hover:underline dark:text-[#81C784]"
                >
                  <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Browse Google Drive</span>
                </button>
              )}
            </div>
            <input
              id="pair-remote-path"
              type="text"
              value={remotePath}
              onChange={(e) => {
                setRemotePath(e.target.value);
                setValidationError(null);
              }}
              placeholder="/Backup/Photos or /"
              className="mt-1.5 w-full rounded-xl border border-[#CED9C7] bg-white px-3.5 py-2.5 font-mono text-sm text-[#18231A] focus:border-[#2E7D32] focus:outline-none dark:border-[#304036] dark:bg-[#111613] dark:text-[#E6EFE7]"
            />

            {showDriveBrowser && liveAccessToken && (
              <div className="mt-2.5 rounded-xl border border-[#CED9C7] bg-white p-3.5 dark:border-[#304036] dark:bg-[#121814]">
                <div className="flex flex-wrap items-center gap-1 text-xs text-[#546457] dark:text-[#9AA99D] pb-2 border-b border-[#E5EDE0] dark:border-[#253029]">
                  {driveBreadcrumbs.map((crumb, idx) => (
                    <React.Fragment key={crumb.id}>
                      {idx > 0 && <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />}
                      <button
                        type="button"
                        onClick={() =>
                          void loadDriveDirectory(
                            crumb.id,
                            driveBreadcrumbs.slice(0, idx + 1)
                          )
                        }
                        className="font-medium text-[#2E7D32] hover:underline dark:text-[#81C784]"
                      >
                        {crumb.name}
                      </button>
                    </React.Fragment>
                  ))}
                </div>

                {driveError && (
                  <p className="mt-2 text-xs text-[#B3261E] dark:text-[#F28B82]">
                    {driveError}
                  </p>
                )}

                <div className="mt-2 max-h-40 overflow-y-auto divide-y divide-[#EDF3E8] dark:divide-[#202923]">
                  {driveLoading ? (
                    <p className="py-3 text-center text-xs text-[#546457] dark:text-[#9AA99D]">
                      Loading Google Drive folders...
                    </p>
                  ) : driveFolders.length === 0 ? (
                    <p className="py-3 text-center text-xs text-[#546457] dark:text-[#9AA99D]">
                      No subfolders here. Select this folder or create a new one below.
                    </p>
                  ) : (
                    driveFolders.map((folder) => (
                      <button
                        key={folder.id}
                        type="button"
                        onClick={() =>
                          void loadDriveDirectory(folder.id, [
                            ...driveBreadcrumbs,
                            { id: folder.id, name: folder.name },
                          ])
                        }
                        className="flex w-full items-center gap-2 py-2 px-1.5 text-left text-xs text-[#18231A] hover:bg-[#EFF3EA] dark:text-[#E6EFE7] dark:hover:bg-[#1E2722]"
                      >
                        <Folder className="h-4 w-4 text-[#2E7D32] dark:text-[#66BB6A]" aria-hidden="true" />
                        <span className="truncate">{folder.name}</span>
                      </button>
                    ))
                  )}
                </div>

                <div className="mt-2.5 flex flex-wrap items-center gap-2 pt-2.5 border-t border-[#E5EDE0] dark:border-[#253029]">
                  <input
                    type="text"
                    value={newSubfolderName}
                    onChange={(e) => setNewSubfolderName(e.target.value)}
                    placeholder="New folder name..."
                    aria-label="New Google Drive folder name"
                    className="flex-1 min-w-[140px] rounded-lg border border-[#CED9C7] bg-[#F7F9F4] px-2.5 py-1.5 text-xs text-[#18231A] dark:border-[#304036] dark:bg-[#19201C] dark:text-[#E6EFE7]"
                  />
                  <button
                    type="button"
                    onClick={() => void handleCreateDriveSubfolder()}
                    disabled={!newSubfolderName.trim() || driveLoading}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#CED9C7] bg-white px-2.5 py-1.5 text-xs font-medium text-[#18231A] hover:bg-[#EFF3EA] disabled:opacity-50 dark:border-[#304036] dark:bg-[#19201C] dark:text-[#E6EFE7]"
                  >
                    <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Create</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const current = driveBreadcrumbs[driveBreadcrumbs.length - 1];
                      const pathStr =
                        driveBreadcrumbs.length === 1
                          ? '/'
                          : '/' +
                            driveBreadcrumbs
                              .slice(1)
                              .map((c) => c.name)
                              .join('/');
                      setRemoteFolderId(current.id);
                      setRemotePath(pathStr);
                      setShowDriveBrowser(false);
                    }}
                    className="rounded-lg bg-[#2E7D32] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#256728]"
                  >
                    Use this folder
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Local Folder Picker (Desktop Direct Access + Phone Folder/File Picker) */}
          <div>
            <label
              htmlFor="pair-local-path"
              className="block text-xs font-semibold text-[#3B4B3E] dark:text-[#B5C6B8]"
            >
              Local folder on device
            </label>
            <input
              id="pair-local-path"
              type="text"
              value={localPath}
              onChange={(e) => {
                setLocalPath(e.target.value);
                setValidationError(null);
              }}
              placeholder="Pick a folder or files from your phone/device"
              className="mt-1.5 w-full rounded-xl border border-[#CED9C7] bg-white px-3.5 py-2.5 font-mono text-sm text-[#18231A] focus:border-[#2E7D32] focus:outline-none dark:border-[#304036] dark:bg-[#111613] dark:text-[#E6EFE7]"
            />

            <div className="mt-2 flex flex-wrap items-center gap-2">
              {isFileSystemAccessSupported() && (
                <button
                  type="button"
                  onClick={() => void handlePickLocalDir()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#CED9C7] bg-white px-3 py-1.5 text-xs font-medium text-[#18231A] hover:bg-[#EFF3EA] dark:border-[#304036] dark:bg-[#121814] dark:text-[#E6EFE7]"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-[#2E7D32] dark:text-[#66BB6A]" aria-hidden="true" />
                  <span>Pick folder (Direct)</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => mobileFolderInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#CED9C7] bg-white px-3 py-1.5 text-xs font-medium text-[#18231A] hover:bg-[#EFF3EA] dark:border-[#304036] dark:bg-[#121814] dark:text-[#E6EFE7]"
              >
                <Smartphone className="h-3.5 w-3.5 text-[#2E7D32] dark:text-[#66BB6A]" aria-hidden="true" />
                <span>Select folder (Phone)</span>
              </button>

              <button
                type="button"
                onClick={() => mobileFilesInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#CED9C7] bg-white px-3 py-1.5 text-xs font-medium text-[#18231A] hover:bg-[#EFF3EA] dark:border-[#304036] dark:bg-[#121814] dark:text-[#E6EFE7]"
              >
                <Folder className="h-3.5 w-3.5 text-[#546457] dark:text-[#9AA99D]" aria-hidden="true" />
                <span>Select files</span>
              </button>

              <input
                ref={mobileFolderInputRef}
                type="file"
                multiple
                webkitdirectory=""
                onChange={handleMobileFilesSelected}
                className="hidden"
                aria-label="Select local folder from phone"
              />
              <input
                ref={mobileFilesInputRef}
                type="file"
                multiple
                onChange={handleMobileFilesSelected}
                className="hidden"
                aria-label="Select local files from phone"
              />
            </div>

            {pickedMobileFiles && pickedMobileFiles.length > 0 && (
              <p className="mt-1.5 text-xs text-[#2E7D32] dark:text-[#81C784] tabular-nums">
                {pickedMobileFiles.length} local{' '}
                {pickedMobileFiles.length === 1 ? 'file' : 'files'} ready on-device for sync.
              </p>
            )}
            {fsError && (
              <p className="mt-1 text-xs text-[#8C5E00] dark:text-[#FCD34D]">{fsError}</p>
            )}
          </div>

          {/* Sync Mode */}
          <div>
            <label
              htmlFor="pair-sync-mode"
              className="block text-xs font-semibold text-[#3B4B3E] dark:text-[#B5C6B8]"
            >
              Sync direction
            </label>
            <select
              id="pair-sync-mode"
              value={syncMode}
              onChange={(e) => setSyncMode(e.target.value as SyncMode)}
              className="mt-1.5 w-full rounded-xl border border-[#CED9C7] bg-white px-3.5 py-2.5 text-sm text-[#18231A] focus:border-[#2E7D32] focus:outline-none dark:border-[#304036] dark:bg-[#111613] dark:text-[#E6EFE7]"
            >
              {(Object.keys(SYNC_MODE_LABELS) as SyncMode[]).map((mode) => (
                <option key={mode} value={mode}>
                  {SYNC_MODE_LABELS[mode]}
                </option>
              ))}
            </select>
            <p className="mt-1.5 text-xs text-[#546457] dark:text-[#9AA99D]">
              {SYNC_MODE_DESCRIPTIONS[syncMode]}
            </p>
          </div>

          {/* Cross-App Deduplication Options */}
          <div className="space-y-2.5 rounded-xl border border-[#DCE5D5] bg-[#EFF3EA] p-3.5 dark:border-[#27322C] dark:bg-[#1D2520]">
            <label className="flex items-start gap-2.5 text-sm text-[#18231A] dark:text-[#E6EFE7] cursor-pointer">
              <input
                type="checkbox"
                checked={skipAlreadySynced}
                onChange={(e) => setSkipAlreadySynced(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[#2E7D32]"
              />
              <span>
                <strong className="font-medium">Skip files already synced by other apps</strong>
                <span className="block text-xs text-[#546457] dark:text-[#9AA99D]">
                  Checks existing Drive files first and uploads only the remaining unsynced files.
                </span>
              </span>
            </label>

            <label className="flex items-start gap-2.5 text-sm text-[#18231A] dark:text-[#E6EFE7] cursor-pointer">
              <input
                type="checkbox"
                checked={verifyMd5}
                onChange={(e) => setVerifyMd5(e.target.checked)}
                disabled={!skipAlreadySynced}
                className="mt-0.5 h-4 w-4 accent-[#2E7D32]"
              />
              <span>
                <strong className="font-medium">Verify MD5 checksum on-device</strong>
                <span className="block text-xs text-[#546457] dark:text-[#9AA99D]">
                  Computes streaming MD5 hashes locally on your phone to confirm exact content match.
                </span>
              </span>
            </label>
          </div>

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-[#CED9C7] bg-white px-4 py-2.5 text-sm font-medium text-[#18231A] hover:bg-[#EFF3EA] dark:border-[#304036] dark:bg-[#121814] dark:text-[#E6EFE7]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-[#2E7D32] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#256728] dark:bg-[#388E3C] dark:hover:bg-[#2E7D32]"
            >
              {editingPair ? 'Save changes' : 'Add folder pair'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
