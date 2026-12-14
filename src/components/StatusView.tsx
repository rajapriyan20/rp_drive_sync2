import React from 'react';
import {
  ArrowDownCircle,
  ArrowUpCircle,
  Cloud,
  Pause,
  Play,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  formatBytes,
  formatDuration,
  formatFriendlyTimestamp,
} from '../engine/chunking';
import { summarizeSavedQueue } from '../engine/savedQueue';
import {
  AppSettings,
  CloudAccount,
  FolderIndexSnapshot,
  LiveSyncProgress,
  SavedSyncQueue,
  SyncStatusState,
  TransferCheckpoint,
} from '../types/sync';
import { isStandalonePWA } from '../services/auth';
import { GoogleSignInButton } from './GoogleSignInButton';
import { LiveSyncPanel } from './LiveSyncPanel';
import { PWAInstallButton } from './PWAInstallButton';

interface StatusViewProps {
  status: SyncStatusState;
  liveProgress: LiveSyncProgress | null;
  savedQueue: SavedSyncQueue | null;
  folderIndexes: Record<string, FolderIndexSnapshot>;
  settings: AppSettings;
  accounts: CloudAccount[];
  checkpoints: TransferCheckpoint[];
  activePairsCount: number;
  isSigningIn: boolean;
  authError: string | null;
  onClearAuthError: () => void;
  onJumpToHistory: () => void;
  onGoogleSignIn: (forceSelect?: boolean, loginHint?: string) => void;
  onGoogleRedirectSignIn: (forceSelect?: boolean, loginHint?: string) => void;
  onResumeSync: () => void;
  onResumeCheckpoint: (checkpoint: TransferCheckpoint) => void;
  onPauseSync: () => void;
  onDiscardCheckpoint: (transferId: string) => void;
  onOpenAccountsSettings: () => void;
}

export const StatusView: React.FC<StatusViewProps> = ({
  status,
  liveProgress,
  savedQueue,
  folderIndexes,
  settings,
  accounts,
  checkpoints,
  activePairsCount,
  isSigningIn,
  authError,
  onClearAuthError,
  onJumpToHistory,
  onGoogleSignIn,
  onGoogleRedirectSignIn,
  onResumeSync,
  onResumeCheckpoint,
  onPauseSync,
  onDiscardCheckpoint,
  onOpenAccountsSettings,
}) => {
  const standalonePwa = isStandalonePWA();
  const hasAnyGoogleAccount = accounts.some((a) => a.provider === 'google_drive');
  const savedQueueSummary = savedQueue ? summarizeSavedQueue(savedQueue) : null;
  const cachedIndexFileCount = Object.values(folderIndexes)
    .filter((idx) => idx.localScanComplete)
    .reduce((sum, idx) => sum + idx.localFiles.length, 0);
  const visibleCheckpoints = checkpoints.filter(
    (c) => c.totalBytes > 0 && c.bytesTransferred > 0 && c.bytesTransferred < c.totalBytes
  );
  const hasResumableSync =
    !liveProgress &&
    (status.engineState === 'paused' ||
      Boolean(savedQueueSummary && savedQueueSummary.totalRemaining > 0) ||
      (status.resumablePairIds && status.resumablePairIds.length > 0));

  const engineLabel =
    status.engineState === 'syncing'
      ? status.statusMessage || 'Syncing...'
      : status.engineState === 'paused'
        ? 'Paused'
        : status.engineState === 'error'
          ? 'Error'
          : 'Ready';

  const engineColorClass =
    status.engineState === 'syncing'
      ? 'text-[#2E7D32] dark:text-[#66BB6A]'
      : status.engineState === 'error'
        ? 'text-[#B3261E] dark:text-[#F28B82]'
        : status.engineState === 'paused'
          ? 'text-[#8C5E00] dark:text-[#FCD34D]'
          : 'text-[#18231A] dark:text-[#E6EFE7]';

  return (
    <div className="space-y-5">
      {liveProgress && (
        <LiveSyncPanel progress={liveProgress} onPause={onPauseSync} />
      )}

      {hasResumableSync && (
        <section
          aria-label="Resume interrupted sync"
          className="flex flex-col gap-3 rounded-2xl border border-[#DFC996] bg-[#FFF8E6] p-5 sm:flex-row sm:items-center sm:justify-between dark:border-[#5C4920] dark:bg-[#241E12]"
        >
          <div className="min-w-0 space-y-1">
            <h2 className="text-sm font-semibold text-[#5C3D00] dark:text-[#FDE68A]">
              {status.engineState === 'paused'
                ? 'Sync paused — ready to resume'
                : status.interruptedByNetwork
                  ? 'Sync interrupted by network drop — ready to resume'
                  : 'Previous sync interrupted — ready to resume'}
            </h2>
            <p className="text-xs leading-relaxed text-[#7A5408] dark:text-[#E5C97B]">
              {savedQueueSummary && savedQueueSummary.totalRemaining > 0
                ? `Earlier scan remembered (${savedQueueSummary.totalRemaining.toLocaleString()} ${savedQueueSummary.totalRemaining === 1 ? 'item' : 'items'} remaining). Tap Resume sync to continue immediately without re-scanning or start a fresh scan.`
                : cachedIndexFileCount > 0
                  ? `On-device folder index saved (${cachedIndexFileCount.toLocaleString()} files). Tap Resume sync to continue using your saved index without re-scanning your device folder.`
                  : 'Every completed file and active byte-offset checkpoint is saved in your encrypted local vault. Resuming picks up right where it stopped without re-uploading finished files.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onResumeSync}
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-[#2E7D32] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#256728] dark:bg-[#388E3C] dark:hover:bg-[#2E7D32] whitespace-nowrap"
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Resume sync</span>
          </button>
        </section>
      )}

      {/* Top 2-column balanced grid on desktop, single vertical stack on phone */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Card 1: Sync Status */}
        <section
          aria-labelledby="sync-status-heading"
          className="lg:col-span-7 rounded-2xl border border-[#DCE5D5] bg-[#EFF3EA] p-6 dark:border-[#27322C] dark:bg-[#19201C]"
        >
          <div className="flex items-center justify-between gap-4 pb-4 border-b border-[#DCE5D5] dark:border-[#27322C]">
            <h2
              id="sync-status-heading"
              className="text-base font-semibold tracking-tight text-[#18231A] dark:text-[#E6EFE7]"
            >
              Sync status
            </h2>
            <span className="text-xs text-[#546457] dark:text-[#96A89A] tabular-nums">
              {activePairsCount} active {activePairsCount === 1 ? 'folder pair' : 'folder pairs'}
            </span>
          </div>

          <dl className="mt-4 divide-y divide-[#E2EAE0] dark:divide-[#232D27] text-sm">
            <div className="grid grid-cols-12 gap-3 py-2.5">
              <dt className="col-span-5 text-[#546457] dark:text-[#9AA99D]">Last sync</dt>
              <dd className="col-span-7 font-medium text-[#18231A] dark:text-[#E6EFE7] tabular-nums">
                {formatFriendlyTimestamp(status.lastSyncStartedAt)}
              </dd>
            </div>

            <div className="grid grid-cols-12 gap-3 py-2.5">
              <dt className="col-span-5 text-[#546457] dark:text-[#9AA99D]">Ended at</dt>
              <dd className="col-span-7 font-medium text-[#18231A] dark:text-[#E6EFE7] tabular-nums">
                {status.lastSyncEndedAt
                  ? formatFriendlyTimestamp(status.lastSyncEndedAt)
                  : '—'}
              </dd>
            </div>

            <div className="grid grid-cols-12 gap-3 py-2.5">
              <dt className="col-span-5 text-[#546457] dark:text-[#9AA99D]">Duration</dt>
              <dd className="col-span-7 font-medium text-[#18231A] dark:text-[#E6EFE7] tabular-nums">
                {formatDuration(status.lastDurationSeconds)}
              </dd>
            </div>

            <div className="grid grid-cols-12 gap-3 py-2.5">
              <dt className="col-span-5 text-[#546457] dark:text-[#9AA99D]">Status</dt>
              <dd className="col-span-7 flex flex-wrap items-center gap-2">
                <span className={`font-semibold ${engineColorClass}`}>{engineLabel}</span>
                <button
                  type="button"
                  onClick={onJumpToHistory}
                  className="text-sm font-medium text-[#2E7D32] underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-[#2E7D32] dark:text-[#81C784] whitespace-nowrap"
                >
                  (Details)
                </button>
              </dd>
            </div>

            <div className="grid grid-cols-12 gap-3 py-2.5">
              <dt className="col-span-5 text-[#546457] dark:text-[#9AA99D]">Sync scheduled</dt>
              <dd className="col-span-7 font-medium text-[#18231A] dark:text-[#E6EFE7] tabular-nums">
                {!settings.autosyncEnabled
                  ? 'Autosync disabled'
                  : activePairsCount === 0
                    ? 'Add a folder pair to schedule'
                    : status.nextScheduledAt
                      ? formatFriendlyTimestamp(status.nextScheduledAt)
                      : `Every ${settings.intervalMinutes} min`}
              </dd>
            </div>
          </dl>
        </section>

        {/* Card 2: Recent Changes */}
        <section
          aria-labelledby="recent-changes-heading"
          className="lg:col-span-5 rounded-2xl border border-[#DCE5D5] bg-[#EFF3EA] p-6 dark:border-[#27322C] dark:bg-[#19201C] flex flex-col justify-between"
        >
          <div>
            <div className="flex items-center justify-between gap-4 pb-4 border-b border-[#DCE5D5] dark:border-[#27322C]">
              <h2
                id="recent-changes-heading"
                className="text-base font-semibold tracking-tight text-[#18231A] dark:text-[#E6EFE7]"
              >
                Recent changes
              </h2>
              <span className="text-xs text-[#546457] dark:text-[#96A89A]">
                Latest cycle
              </span>
            </div>

            <dl className="mt-4 divide-y divide-[#E2EAE0] dark:divide-[#232D27] text-sm">
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-[#546457] dark:text-[#9AA99D]">Upload</dt>
                <dd className="font-mono font-medium text-[#18231A] dark:text-[#E6EFE7] tabular-nums">
                  {status.recentChanges.uploaded}{' '}
                  {status.recentChanges.uploaded === 1 ? 'file' : 'files'}
                </dd>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-[#546457] dark:text-[#9AA99D]">Download</dt>
                <dd className="font-mono font-medium text-[#18231A] dark:text-[#E6EFE7] tabular-nums">
                  {status.recentChanges.downloaded}{' '}
                  {status.recentChanges.downloaded === 1 ? 'file' : 'files'}
                </dd>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-[#546457] dark:text-[#9AA99D]">Deleted in device</dt>
                <dd className="font-mono font-medium text-[#18231A] dark:text-[#E6EFE7] tabular-nums">
                  {status.recentChanges.deletedLocal}{' '}
                  {status.recentChanges.deletedLocal === 1 ? 'file' : 'files'}
                </dd>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-[#546457] dark:text-[#9AA99D]">Deleted in cloud storage</dt>
                <dd className="font-mono font-medium text-[#18231A] dark:text-[#E6EFE7] tabular-nums">
                  {status.recentChanges.deletedRemote}{' '}
                  {status.recentChanges.deletedRemote === 1 ? 'file' : 'files'}
                </dd>
              </div>
            </dl>
          </div>

          <p className="mt-4 pt-3 border-t border-[#DCE5D5] dark:border-[#27322C] text-xs text-[#4A5D4E] dark:text-[#9AB09F] tabular-nums">
            Already synced &amp; skipped (across all apps):{' '}
            <strong className="font-semibold text-[#18231A] dark:text-[#E6EFE7]">
              {status.recentChanges.alreadySyncedSkipped}{' '}
              {status.recentChanges.alreadySyncedSkipped === 1 ? 'file' : 'files'}
            </strong>
          </p>
        </section>
      </div>

      {/* Resumable Chunked Transfer Checkpoints (only shown when genuinely partial/interrupted transfers exist) */}
      {visibleCheckpoints.length > 0 && (
        <section
          aria-labelledby="resumable-transfers-heading"
          className="rounded-2xl border border-[#DCE5D5] bg-[#EFF3EA] p-6 dark:border-[#27322C] dark:bg-[#19201C]"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#DCE5D5] dark:border-[#27322C]">
            <div>
              <h2
                id="resumable-transfers-heading"
                className="text-base font-semibold tracking-tight text-[#18231A] dark:text-[#E6EFE7]"
              >
                Resumable large-file transfers
              </h2>
              <p className="mt-0.5 text-xs text-[#546457] dark:text-[#96A89A]">
                Encrypted byte-offset checkpoints stored locally on your device.
              </p>
            </div>
            <span className="font-mono text-xs text-[#4A5D4E] dark:text-[#9AB09F] tabular-nums">
              Chunk size {settings.chunkSizeMB} MB · No size cap
            </span>
          </div>

          <ul className="mt-4 divide-y divide-[#DCE5D5] dark:divide-[#27322C]">
            {visibleCheckpoints.map((ckpt) => {
              const pct =
                ckpt.totalBytes > 0
                  ? Math.min(100, Math.round((ckpt.bytesTransferred / ckpt.totalBytes) * 100))
                  : 0;
              return (
                <li key={ckpt.transferId} className="py-3.5 first:pt-1 last:pb-0">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 text-sm font-semibold text-[#18231A] dark:text-[#E6EFE7]">
                        {ckpt.direction === 'upload' ? (
                          <ArrowUpCircle
                            className="h-4 w-4 shrink-0 text-[#2E7D32] dark:text-[#66BB6A]"
                            aria-hidden="true"
                          />
                        ) : (
                          <ArrowDownCircle
                            className="h-4 w-4 shrink-0 text-[#2E7D32] dark:text-[#66BB6A]"
                            aria-hidden="true"
                          />
                        )}
                        <span className="truncate">{ckpt.fileName}</span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#546457] dark:text-[#9AA99D] font-mono tabular-nums">
                        <span>{ckpt.pairName}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {formatBytes(ckpt.bytesTransferred)} / {formatBytes(ckpt.totalBytes)} ({pct}%)
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">
                          {ckpt.status === 'in_progress' ? 'Transferring' : ckpt.status}
                        </span>
                      </div>
                      {ckpt.errorMessage && (
                        <p className="mt-1 text-xs text-[#B3261E] dark:text-[#F28B82]">
                          {ckpt.errorMessage}
                        </p>
                      )}
                      <div
                        className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-[#DCE5D5] dark:bg-[#27322C]"
                        role="progressbar"
                        aria-valuenow={pct}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-label={`Transfer progress for ${ckpt.fileName}`}
                      >
                        <div
                          className="h-full rounded-full bg-[#2E7D32] dark:bg-[#4CAF50] transition-[width] duration-200"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {ckpt.status === 'in_progress' ? (
                        <button
                          type="button"
                          onClick={onPauseSync}
                          aria-label={`Pause transfer ${ckpt.fileName}`}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#C6D5C0] bg-white px-3 py-2 text-xs font-medium text-[#18231A] hover:bg-[#F7F9F4] dark:border-[#34433A] dark:bg-[#131815] dark:text-[#E6EFE7] whitespace-nowrap"
                        >
                          <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Pause</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onResumeCheckpoint(ckpt)}
                          aria-label={`Resume transfer ${ckpt.fileName}`}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#2E7D32] px-3 py-2 text-xs font-medium text-white hover:bg-[#256728] dark:bg-[#388E3C] dark:hover:bg-[#2E7D32] whitespace-nowrap"
                        >
                          <Play className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Resume</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onDiscardCheckpoint(ckpt.transferId)}
                        aria-label={`Discard checkpoint for ${ckpt.fileName}`}
                        className="inline-flex items-center justify-center rounded-lg border border-[#DCE5D5] bg-white p-2 text-[#546457] hover:text-[#B3261E] hover:border-[#F2B8B5] dark:border-[#34433A] dark:bg-[#131815] dark:text-[#9AA99D] dark:hover:text-[#F28B82]"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Card 3: Connected Cloud Accounts */}
      <section aria-labelledby="cloud-accounts-heading" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2
            id="cloud-accounts-heading"
            className="text-base font-semibold tracking-tight text-[#18231A] dark:text-[#E6EFE7]"
          >
            Connected cloud accounts
          </h2>
          <div className="flex items-center gap-3">
            <PWAInstallButton />
            <button
              type="button"
              onClick={onOpenAccountsSettings}
              className="text-sm font-medium text-[#2E7D32] hover:underline dark:text-[#81C784] whitespace-nowrap"
            >
              Manage accounts
            </button>
          </div>
        </div>

        {/* Clean ready-to-use Google Drive connection card when no Google account has been added yet */}
        {!hasAnyGoogleAccount && (
          <div className="rounded-2xl border border-[#DCE5D5] bg-[#EFF3EA] p-6 dark:border-[#27322C] dark:bg-[#19201C] space-y-4">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="max-w-xl space-y-1.5">
                <h3 className="text-sm font-semibold text-[#18231A] dark:text-[#E6EFE7]">
                  Connect your Google Drive
                </h3>
                <p className="text-sm text-[#4A5B4D] dark:text-[#A5B6A8]">
                  Sign in with Google to view live Drive storage, check files already synced by other apps, and transfer files directly from your device.
                </p>
                <p className="flex items-center gap-1.5 pt-1 text-xs text-[#546457] dark:text-[#93A597]">
                  <ShieldCheck
                    className="h-4 w-4 shrink-0 text-[#2E7D32] dark:text-[#66BB6A]"
                    aria-hidden="true"
                  />
                  <span>
                    100% on-device processing · AES-256-GCM local vault · Tokens stay in memory only
                  </span>
                </p>
              </div>
              <div className="shrink-0 flex flex-col items-start sm:items-end gap-2">
                <GoogleSignInButton
                  onClick={() => onGoogleSignIn(false)}
                  disabled={isSigningIn}
                  label={isSigningIn ? 'Connecting...' : 'Sign in with Google'}
                />
                {(standalonePwa || authError) && (
                  <button
                    type="button"
                    disabled={isSigningIn}
                    onClick={() => onGoogleRedirectSignIn(false)}
                    className="text-xs font-medium text-[#2E7D32] underline-offset-2 hover:underline disabled:opacity-50 dark:text-[#81C784]"
                  >
                    Sign in via redirect (installed phone app)
                  </button>
                )}
              </div>
            </div>

            {authError && (
              <div
                role="alert"
                className="flex items-start justify-between gap-3 rounded-xl border border-[#F2B8B5] bg-[#FDECEB] px-4 py-3 text-xs text-[#8A1C1C] dark:border-[#63292B] dark:bg-[#311819] dark:text-[#FCA5A5]"
              >
                <span className="leading-relaxed">{authError}</span>
                <button
                  type="button"
                  onClick={onClearAuthError}
                  className="shrink-0 font-semibold underline"
                >
                  Dismiss
                </button>
              </div>
            )}
          </div>
        )}

        {accounts.length > 0 && (
          <div
            className={`grid grid-cols-1 gap-4 ${accounts.length > 1 ? 'md:grid-cols-2' : ''}`}
          >
            {accounts.map((acc) => {
              const used = Math.max(0, acc.storageUsedBytes);
              const quota = Math.max(1, acc.storageQuotaBytes);
              const available = Math.max(0, quota - used);
              const usedPct = Math.min(100, Math.round((used / quota) * 100));
              const availPct = Math.max(0, 100 - usedPct);

              return (
                <article
                  key={acc.id}
                  className="rounded-2xl border border-[#DCE5D5] bg-[#EFF3EA] p-6 dark:border-[#27322C] dark:bg-[#19201C]"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#C8E6C9] text-[#143B18] dark:bg-[#1E3A24] dark:text-[#CBEFCC]">
                        {acc.provider === 'google_drive' ? (
                          <Cloud className="h-5 w-5" aria-hidden="true" />
                        ) : (
                          <Server className="h-5 w-5" aria-hidden="true" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <h3 className="truncate text-sm font-semibold text-[#18231A] dark:text-[#E6EFE7]">
                          {acc.provider === 'google_drive' ? 'Google Drive' : 'WebDAV'} ·{' '}
                          {acc.displayName}
                        </h3>
                        <p className="truncate text-xs text-[#546457] dark:text-[#9AA99D]">
                          {acc.email}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`text-xs font-medium whitespace-nowrap ${
                        acc.isConnected
                          ? 'text-[#2E7D32] dark:text-[#81C784]'
                          : 'text-[#8C5E00] dark:text-[#FCD34D]'
                      }`}
                    >
                      {acc.isConnected ? 'Connected' : 'Session refresh needed'}
                    </span>
                  </div>

                  {/* Quota bar */}
                  <div
                    className="mt-4 h-2 w-full overflow-hidden rounded-full bg-[#DCE5D5] dark:bg-[#27322C]"
                    aria-label={`Storage usage ${usedPct}%`}
                  >
                    <div
                      className="h-full rounded-full bg-[#2E7D32] dark:bg-[#4CAF50]"
                      style={{ width: `${usedPct}%` }}
                    />
                  </div>

                  <dl className="mt-4 space-y-2 text-sm">
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-[#546457] dark:text-[#9AA99D]">Storage used</dt>
                      <dd className="font-mono text-xs font-medium text-[#18231A] dark:text-[#E6EFE7] tabular-nums">
                        {formatBytes(used)} ({usedPct}%)
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-[#546457] dark:text-[#9AA99D]">Storage available</dt>
                      <dd className="font-mono text-xs font-medium text-[#18231A] dark:text-[#E6EFE7] tabular-nums">
                        {formatBytes(available)} ({availPct}%)
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-[#546457] dark:text-[#9AA99D]">Storage quota</dt>
                      <dd className="font-mono text-xs font-medium text-[#18231A] dark:text-[#E6EFE7] tabular-nums">
                        {formatBytes(quota)}
                      </dd>
                    </div>
                  </dl>

                  {!acc.isConnected && acc.provider === 'google_drive' && (
                    <div className="mt-4 space-y-2.5 border-t border-[#DCE5D5] pt-4 dark:border-[#27322C]">
                      <p className="text-xs leading-relaxed text-[#546457] dark:text-[#9AA99D]">
                        Your account is still saved. For security, Google Drive tokens stay in memory only and clear on page refresh or app update — tap below or press Sync now to refresh in 1 tap.
                      </p>
                      <div className="flex flex-wrap items-center gap-3">
                        <button
                          type="button"
                          disabled={isSigningIn}
                          onClick={() => onGoogleSignIn(false, acc.email)}
                          className="inline-flex items-center gap-2 rounded-lg bg-[#2E7D32] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#256728] disabled:opacity-50 whitespace-nowrap"
                        >
                          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{isSigningIn ? 'Refreshing...' : 'Refresh session (1 tap)'}</span>
                        </button>
                        {(standalonePwa || authError) && (
                          <button
                            type="button"
                            disabled={isSigningIn}
                            onClick={() => onGoogleRedirectSignIn(false, acc.email)}
                            className="text-xs font-medium text-[#2E7D32] underline-offset-2 hover:underline disabled:opacity-50 dark:text-[#81C784]"
                          >
                            Refresh via redirect
                          </button>
                        )}
                      </div>
                      {authError && (
                        <div
                          role="alert"
                          className="flex items-start justify-between gap-3 rounded-xl border border-[#F2B8B5] bg-[#FDECEB] px-3.5 py-2.5 text-xs text-[#8A1C1C] dark:border-[#63292B] dark:bg-[#311819] dark:text-[#FCA5A5]"
                        >
                          <span className="leading-relaxed">{authError}</span>
                          <button
                            type="button"
                            onClick={onClearAuthError}
                            className="shrink-0 font-semibold underline"
                          >
                            Dismiss
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
