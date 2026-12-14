import React, { useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  Clock,
  Cloud,
  Folder,
  FolderOpen,
  MoreVertical,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import {
  AppSettings,
  CloudAccount,
  FolderIndexSnapshot,
  FolderPair,
  SYNC_MODE_LABELS,
  SyncMode,
} from '../types/sync';
import { getMobileFolderFiles, isFileSystemAccessSupported } from '../services/localFs';

interface SyncedFoldersViewProps {
  pairs: FolderPair[];
  accounts: CloudAccount[];
  folderIndexes: Record<string, FolderIndexSnapshot>;
  settings: AppSettings;
  isSyncing: boolean;
  onToggleMasterAutosync: (enabled: boolean) => void;
  onTogglePairEnabled: (pairId: string, enabled: boolean) => void;
  onAddPair: () => void;
  onEditPair: (pair: FolderPair) => void;
  onEditFilters: (pair: FolderPair) => void;
  onSyncPairNow: (pair: FolderPair) => void;
  onLinkLocalFolder: (pair: FolderPair) => void;
  onLinkMobileFiles: (pair: FolderPair, files: File[]) => void;
  onDeletePair: (pair: FolderPair) => void;
}

function SyncModeIcon({ mode }: { mode: SyncMode }) {
  if (mode === 'upload_only' || mode === 'upload_then_delete' || mode === 'mirror') {
    return <ArrowUp className="h-4 w-4 text-[#2E7D32] dark:text-[#66BB6A]" aria-hidden="true" />;
  }
  if (mode === 'download_only' || mode === 'download_then_delete') {
    return <ArrowDown className="h-4 w-4 text-[#2E7D32] dark:text-[#66BB6A]" aria-hidden="true" />;
  }
  return <ArrowLeftRight className="h-4 w-4 text-[#2E7D32] dark:text-[#66BB6A]" aria-hidden="true" />;
}

export const SyncedFoldersView: React.FC<SyncedFoldersViewProps> = ({
  pairs,
  accounts,
  folderIndexes,
  settings,
  isSyncing,
  onToggleMasterAutosync,
  onTogglePairEnabled,
  onAddPair,
  onEditPair,
  onEditFilters,
  onSyncPairNow,
  onLinkLocalFolder,
  onLinkMobileFiles,
  onDeletePair,
}) => {
  const [openMenuPairId, setOpenMenuPairId] = useState<string | null>(null);
  const [pickingMobilePair, setPickingMobilePair] = useState<FolderPair | null>(null);
  const mobileInputRef = useRef<HTMLInputElement | null>(null);
  const accountMap = new Map(accounts.map((a) => [a.id, a]));

  const intervalLabel =
    settings.intervalMinutes === 1440
      ? 'Every 24 hours'
      : settings.intervalMinutes >= 60
        ? `Every ${settings.intervalMinutes / 60} ${settings.intervalMinutes === 60 ? 'hour' : 'hours'}`
        : `Every ${settings.intervalMinutes} minutes`;

  const triggerFolderPick = (pair: FolderPair) => {
    if (isFileSystemAccessSupported()) {
      onLinkLocalFolder(pair);
    } else {
      setPickingMobilePair(pair);
      mobileInputRef.current?.click();
    }
  };

  return (
    <div className="space-y-5">
      {/* Hidden phone folder/file input for mobile browsers without showDirectoryPicker */}
      <input
        ref={mobileInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        aria-label="Select local phone folder"
        onChange={(e) => {
          const list = e.target.files;
          if (pickingMobilePair && list && list.length > 0) {
            onLinkMobileFiles(pickingMobilePair, Array.from(list));
          }
          setPickingMobilePair(null);
          e.target.value = '';
        }}
      />

      {/* Master Autosync Toggle Card */}
      <section className="rounded-2xl border border-[#DCE5D5] bg-[#EFF3EA] px-5 py-4 dark:border-[#27322C] dark:bg-[#19201C] flex items-center justify-between gap-4">
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#C8E6C9] text-[#143B18] dark:bg-[#1E3A24] dark:text-[#CBEFCC]">
            <Clock className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-[#18231A] dark:text-[#E6EFE7]">
              Enable autosync
            </h2>
            <p className="text-xs text-[#546457] dark:text-[#9AA99D]">
              {settings.autosyncEnabled
                ? `${intervalLabel} · Unlimited folder pairs & file sizes`
                : 'Automatic scheduling paused (manual sync still available)'}
            </p>
          </div>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={settings.autosyncEnabled}
          aria-label="Enable autosync"
          onClick={() => onToggleMasterAutosync(!settings.autosyncEnabled)}
          className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2E7D32] ${
            settings.autosyncEnabled
              ? 'bg-[#2E7D32] dark:bg-[#4CAF50]'
              : 'bg-[#C4CFC0] dark:bg-[#344239]'
          }`}
        >
          <span
            className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition-transform ${
              settings.autosyncEnabled ? 'translate-x-6' : 'translate-x-1'
            }`}
          />
        </button>
      </section>

      {/* Folder Pairs List */}
      {pairs.length === 0 ? (
        <div className="rounded-2xl border border-[#DCE5D5] bg-[#EFF3EA] px-6 py-12 text-center dark:border-[#27322C] dark:bg-[#19201C]">
          <p className="text-base font-semibold text-[#18231A] dark:text-[#E6EFE7]">
            No synced folder pairs configured
          </p>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-[#546457] dark:text-[#9AA99D]">
            {accounts.length === 0
              ? 'Connect your Google Drive account on the Status tab, then add your first folder pair. Files already synced by other apps are skipped automatically.'
              : 'Add a folder pair to link a local directory on your device with a Google Drive folder. All scanning and hashing run strictly on your device.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {pairs.map((pair) => {
            const account = accountMap.get(pair.accountId);
            const menuOpen = openMenuPairId === pair.id;
            const mobileSel = getMobileFolderFiles(pair.id);
            const isLinkedLocally = Boolean(pair.localHandleKey || mobileSel);
            const cachedIndex = folderIndexes[pair.id];

            return (
              <article
                key={pair.id}
                className={`relative rounded-2xl border p-5 transition-opacity ${
                  pair.enabled
                    ? 'border-[#DCE5D5] bg-[#EFF3EA] dark:border-[#27322C] dark:bg-[#19201C]'
                    : 'border-[#E3EAE0] bg-[#F3F6EF] opacity-80 dark:border-[#222B26] dark:bg-[#151B18]'
                }`}
              >
                {/* Card Header */}
                <div className="flex items-start justify-between gap-3 pb-3.5 border-b border-[#DCE5D5] dark:border-[#27322C]">
                  <div className="min-w-0">
                    <h3 className="truncate text-base font-semibold text-[#18231A] dark:text-[#E6EFE7]">
                      {pair.name}
                    </h3>
                    <p className="mt-0.5 text-xs text-[#546457] dark:text-[#9AA99D] truncate">
                      {account ? account.email : 'Account not linked'} ·{' '}
                      {cachedIndex?.localScanComplete
                        ? `Index saved (${cachedIndex.localFiles.length.toLocaleString()} files)`
                        : pair.filters.skipAlreadySyncedByOtherApps
                          ? 'Cross-app dedupe on'
                          : 'Standard sync'}
                    </p>
                  </div>

                  <div className="relative shrink-0">
                    <button
                      type="button"
                      aria-label={`Options for ${pair.name}`}
                      aria-expanded={menuOpen}
                      aria-haspopup="menu"
                      onClick={() => setOpenMenuPairId(menuOpen ? null : pair.id)}
                      className="flex h-9 w-9 items-center justify-center rounded-lg text-[#4A5D4E] hover:bg-[#E1EADB] dark:text-[#A4B5A7] dark:hover:bg-[#232F28]"
                    >
                      <MoreVertical className="h-4 w-4" aria-hidden="true" />
                    </button>

                    {menuOpen && (
                      <>
                        <div
                          className="fixed inset-0 z-20"
                          aria-hidden="true"
                          onClick={() => setOpenMenuPairId(null)}
                        />
                        <div
                          role="menu"
                          className="absolute right-0 top-10 z-30 w-52 overflow-hidden rounded-xl border border-[#DCE5D5] bg-white py-1 shadow-lg dark:border-[#2E3C34] dark:bg-[#1B231E]"
                        >
                          <button
                            type="button"
                            role="menuitem"
                            disabled={isSyncing}
                            onClick={() => {
                              setOpenMenuPairId(null);
                              onSyncPairNow(pair);
                            }}
                            className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-sm text-[#18231A] hover:bg-[#EFF3EA] disabled:opacity-50 dark:text-[#E6EFE7] dark:hover:bg-[#243028]"
                          >
                            <RefreshCw className="h-4 w-4 text-[#2E7D32] dark:text-[#66BB6A]" aria-hidden="true" />
                            <span>Sync this pair now</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setOpenMenuPairId(null);
                              onEditPair(pair);
                            }}
                            className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-sm text-[#18231A] hover:bg-[#EFF3EA] dark:text-[#E6EFE7] dark:hover:bg-[#243028]"
                          >
                            <Pencil className="h-4 w-4 text-[#546457] dark:text-[#9AA99D]" aria-hidden="true" />
                            <span>Edit pair</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setOpenMenuPairId(null);
                              onEditFilters(pair);
                            }}
                            className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-sm text-[#18231A] hover:bg-[#EFF3EA] dark:text-[#E6EFE7] dark:hover:bg-[#243028]"
                          >
                            <SlidersHorizontal className="h-4 w-4 text-[#546457] dark:text-[#9AA99D]" aria-hidden="true" />
                            <span>Folder filters</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setOpenMenuPairId(null);
                              triggerFolderPick(pair);
                            }}
                            className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-sm text-[#18231A] hover:bg-[#EFF3EA] dark:text-[#E6EFE7] dark:hover:bg-[#243028]"
                          >
                            <FolderOpen className="h-4 w-4 text-[#546457] dark:text-[#9AA99D]" aria-hidden="true" />
                            <span>Select local folder</span>
                          </button>
                          <div className="my-1 border-t border-[#E6EEE1] dark:border-[#27322C]" />
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setOpenMenuPairId(null);
                              onDeletePair(pair);
                            }}
                            className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-sm text-[#B3261E] hover:bg-[#FDECEB] dark:text-[#F28B82] dark:hover:bg-[#311819]"
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                            <span>Delete pair</span>
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {/* Paths */}
                <div className="mt-3.5 space-y-2.5 text-sm">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {pair.provider === 'google_drive' ? (
                      <Cloud
                        className="h-4 w-4 shrink-0 text-[#2E7D32] dark:text-[#66BB6A]"
                        aria-hidden="true"
                      />
                    ) : (
                      <Server
                        className="h-4 w-4 shrink-0 text-[#2E7D32] dark:text-[#66BB6A]"
                        aria-hidden="true"
                      />
                    )}
                    <span className="truncate font-mono text-xs text-[#18231A] dark:text-[#E6EFE7]">
                      {pair.remotePath === '/' ? '/ [Root]' : pair.remotePath}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Folder
                        className="h-4 w-4 shrink-0 text-[#546457] dark:text-[#9AA99D]"
                        aria-hidden="true"
                      />
                      <span className="truncate font-mono text-xs text-[#3D4E40] dark:text-[#C0D0C3]">
                        {pair.localPath}
                        {mobileSel ? ` (${mobileSel.files.length} files)` : ''}
                      </span>
                    </div>
                    {!isLinkedLocally && (
                      <button
                        type="button"
                        onClick={() => triggerFolderPick(pair)}
                        className="text-xs font-medium text-[#2E7D32] hover:underline dark:text-[#81C784] whitespace-nowrap shrink-0"
                      >
                        Select folder
                      </button>
                    )}
                  </div>
                </div>

                {/* Sync Mode & Individual Active Switch */}
                <div className="mt-4 pt-3.5 border-t border-[#DCE5D5] dark:border-[#27322C] flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-xs font-medium text-[#2C3E30] dark:text-[#C5D6C8]">
                    <SyncModeIcon mode={pair.syncMode} />
                    <span>{SYNC_MODE_LABELS[pair.syncMode]}</span>
                  </div>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={pair.enabled}
                    aria-label={`Enable sync for ${pair.name}`}
                    onClick={() => onTogglePairEnabled(pair.id, !pair.enabled)}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2E7D32] ${
                      pair.enabled
                        ? 'bg-[#2E7D32] dark:bg-[#4CAF50]'
                        : 'bg-[#C4CFC0] dark:bg-[#344239]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                        pair.enabled ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Prominent Add Folder Pair CTA (Unrestricted — no upgrade paywall) */}
      <div className="pt-1">
        <button
          type="button"
          onClick={onAddPair}
          className="inline-flex w-full sm:w-auto items-center justify-center gap-2 rounded-xl bg-[#C8E6C9] px-5 py-3 text-sm font-semibold text-[#143B18] hover:bg-[#B7DFB9] dark:bg-[#1E3A24] dark:text-[#D5F5D7] dark:hover:bg-[#274B2F] transition-colors whitespace-nowrap"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>Add synced folder pair</span>
        </button>
      </div>
    </div>
  );
};
