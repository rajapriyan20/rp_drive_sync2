import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  FolderSearch,
  HardDrive,
  Pause,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { formatBytes } from '../engine/chunking';
import { LiveSyncPhase, LiveSyncProgress } from '../types/sync';

interface LiveSyncPanelProps {
  progress: LiveSyncProgress;
  onPause: () => void;
}

const PHASE_META: Record<
  LiveSyncPhase,
  { step: string; label: string }
> = {
  scanning_local: { step: 'Step 1 of 4', label: 'Scanning device folder' },
  scanning_remote: { step: 'Step 2 of 4', label: 'Scanning Google Drive' },
  verifying_checksums: { step: 'Step 3 of 4', label: 'Verifying checksums' },
  comparing: { step: 'Step 3 of 4', label: 'Comparing changes' },
  transferring: { step: 'Step 4 of 4', label: 'Syncing files' },
};

function formatElapsed(startedAt: number, now: number): string {
  const totalSeconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

function computeProgressPercent(progress: LiveSyncProgress): number | null {
  if (progress.phase === 'scanning_local' && progress.localFilesExpected && progress.localFilesExpected > 0) {
    return Math.min(100, Math.round((progress.localFilesScanned / progress.localFilesExpected) * 100));
  }
  if (progress.phase === 'verifying_checksums' && progress.checksumsTotal > 0) {
    return Math.min(100, Math.round((progress.checksumsCompleted / progress.checksumsTotal) * 100));
  }
  if (progress.phase === 'transferring' && progress.actionsTotal > 0) {
    return Math.min(100, Math.round((progress.actionsCompleted / progress.actionsTotal) * 100));
  }
  return null;
}

export const LiveSyncPanel: React.FC<LiveSyncPanelProps> = ({ progress, onPause }) => {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const meta = PHASE_META[progress.phase];
  const pct = computeProgressPercent(progress);
  const filePct =
    progress.currentFileTotalBytes > 0
      ? Math.min(
          100,
          Math.round((progress.currentFileBytes / progress.currentFileTotalBytes) * 100)
        )
      : null;

  return (
    <section
      aria-label="Live sync progress"
      aria-live="polite"
      className="rounded-2xl border border-[#A5D6A7] bg-[#EBF5EC] p-5 sm:p-6 dark:border-[#2C5331] dark:bg-[#152418]"
    >
      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#CCE6CE] dark:border-[#244028]">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#2E7D32] text-white dark:bg-[#388E3C]">
            <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-medium text-[#2E7D32] dark:text-[#81C784]">
              <span>{meta.step}</span>
              <span aria-hidden="true">·</span>
              <span>{meta.label}</span>
              {progress.totalPairs > 1 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    Pair {progress.pairIndex}/{progress.totalPairs}
                  </span>
                </>
              )}
            </div>
            <h2 className="truncate text-sm sm:text-base font-semibold text-[#143B18] dark:text-[#E6EFE7]">
              {progress.headline}
            </h2>
          </div>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <span className="font-mono text-xs font-medium text-[#345938] dark:text-[#A5C9A8] tabular-nums">
            {formatElapsed(progress.startedAt, now)}
          </span>
          <button
            type="button"
            onClick={onPause}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#B2D8B5] bg-white px-3 py-1.5 text-xs font-semibold text-[#18231A] hover:bg-[#F7F9F4] dark:border-[#305635] dark:bg-[#111A13] dark:text-[#E6EFE7]"
          >
            <Pause className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Pause</span>
          </button>
        </div>
      </div>

      {/* Current item + primary progress bar */}
      <div className="mt-4 space-y-2">
        <div className="flex items-center justify-between gap-3 text-xs">
          <span className="truncate font-mono text-[#2F4F33] dark:text-[#B4D1B7]">
            {progress.currentItem || `Working on "${progress.pairName}"...`}
          </span>
          {pct !== null ? (
            <span className="shrink-0 font-mono font-semibold text-[#1F5C24] dark:text-[#81C784] tabular-nums">
              {pct}%
            </span>
          ) : (
            <span className="shrink-0 font-mono text-[#4A6B4E] dark:text-[#96B89A]">
              Scanning...
            </span>
          )}
        </div>

        <div
          className="h-2 w-full overflow-hidden rounded-full bg-[#CDE6CF] dark:bg-[#223B26]"
          role="progressbar"
          aria-valuenow={pct ?? undefined}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={progress.headline}
        >
          {pct !== null ? (
            <div
              className="h-full rounded-full bg-[#2E7D32] dark:bg-[#4CAF50] transition-[width] duration-200"
              style={{ width: `${Math.max(2, pct)}%` }}
            />
          ) : (
            <div className="h-full w-1/3 rounded-full bg-[#2E7D32] dark:bg-[#4CAF50] animate-pulse" />
          )}
        </div>

        {/* Active parallel upload / download progress bars */}
        {progress.phase === 'transferring' && progress.activeTransfers.length > 0 ? (
          <div className="pt-2 space-y-2">
            <div className="flex items-center justify-between text-[11px] font-medium text-[#345938] dark:text-[#9FC6A3]">
              <span>
                {progress.activeTransfers.length > 1
                  ? `${progress.activeTransfers.length} parallel uploads active`
                  : progress.activeTransfers[0].direction === 'upload'
                    ? 'Active upload'
                    : 'Active download'}
              </span>
              <span className="font-mono tabular-nums">
                Up to {progress.parallelConcurrency}x parallel · Checkpointed
              </span>
            </div>
            <div className="space-y-1.5">
              {progress.activeTransfers.map((xfer) => {
                const xPct =
                  xfer.totalBytes > 0
                    ? Math.min(100, Math.round((xfer.bytesTransferred / xfer.totalBytes) * 100))
                    : 100;
                return (
                  <div
                    key={xfer.id}
                    className="rounded-lg bg-white/75 border border-[#D4E8D6] px-3 py-2 dark:bg-[#111A13]/75 dark:border-[#244028]"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs font-mono tabular-nums">
                      <span className="truncate text-[#18231A] dark:text-[#E6EFE7]">
                        {xfer.resumed ? '[Resumed] ' : ''}
                        {xfer.fileName}
                      </span>
                      <span className="shrink-0 text-[#345938] dark:text-[#A5C9A8]">
                        {formatBytes(xfer.bytesTransferred)} / {formatBytes(xfer.totalBytes)} ({xPct}%)
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#DCEAD9] dark:bg-[#223B26]">
                      <div
                        className="h-full rounded-full bg-[#2E7D32] dark:bg-[#4CAF50] transition-[width] duration-200"
                        style={{ width: `${Math.max(2, xPct)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          progress.phase === 'transferring' &&
          progress.currentFileName &&
          filePct !== null && (
            <div className="pt-1 text-xs text-[#345938] dark:text-[#A5C9A8] flex flex-wrap items-center justify-between gap-2 font-mono tabular-nums">
              <span className="truncate max-w-full sm:max-w-[65%]">
                File: {progress.currentFileName}
              </span>
              <span>
                {formatBytes(progress.currentFileBytes)} / {formatBytes(progress.currentFileTotalBytes)} ({filePct}%)
              </span>
            </div>
          )
        )}
      </div>

      {/* Live counters strip (2x2 on phone, 4-col on desktop) */}
      <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <div className="rounded-xl bg-white/80 px-3 py-2.5 border border-[#D4E8D6] dark:bg-[#111A13]/80 dark:border-[#244028]">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#4A644D] dark:text-[#9AB59D]">
            <HardDrive className="h-3.5 w-3.5 text-[#2E7D32] dark:text-[#66BB6A]" aria-hidden="true" />
            <span>Device files</span>
          </div>
          <p className="mt-1 font-mono text-sm font-semibold text-[#18231A] dark:text-[#E6EFE7] tabular-nums">
            {progress.localFilesScanned.toLocaleString()}
            {progress.localFilesExpected ? ` / ${progress.localFilesExpected.toLocaleString()}` : ''}
          </p>
          <p className="text-[11px] text-[#546457] dark:text-[#8DA391] font-mono tabular-nums">
            {formatBytes(progress.localBytesScanned)}
          </p>
        </div>

        <div className="rounded-xl bg-white/80 px-3 py-2.5 border border-[#D4E8D6] dark:bg-[#111A13]/80 dark:border-[#244028]">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#4A644D] dark:text-[#9AB59D]">
            <Cloud className="h-3.5 w-3.5 text-[#2E7D32] dark:text-[#66BB6A]" aria-hidden="true" />
            <span>Google Drive</span>
          </div>
          <p className="mt-1 font-mono text-sm font-semibold text-[#18231A] dark:text-[#E6EFE7] tabular-nums">
            {progress.remoteFilesScanned.toLocaleString()} files
          </p>
          <p className="text-[11px] text-[#546457] dark:text-[#8DA391] font-mono tabular-nums">
            {progress.remoteFoldersScanned.toLocaleString()}{' '}
            {progress.remoteFoldersScanned === 1 ? 'folder' : 'folders'}
          </p>
        </div>

        <div className="rounded-xl bg-white/80 px-3 py-2.5 border border-[#D4E8D6] dark:bg-[#111A13]/80 dark:border-[#244028]">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#4A644D] dark:text-[#9AB59D]">
            <ShieldCheck className="h-3.5 w-3.5 text-[#2E7D32] dark:text-[#66BB6A]" aria-hidden="true" />
            <span>Already synced</span>
          </div>
          <p className="mt-1 font-mono text-sm font-semibold text-[#18231A] dark:text-[#E6EFE7] tabular-nums">
            {progress.skippedCount.toLocaleString()} skipped
          </p>
          <p className="text-[11px] text-[#546457] dark:text-[#8DA391] font-mono tabular-nums">
            {progress.checksumsTotal > 0
              ? `MD5 ${progress.checksumsCompleted}/${progress.checksumsTotal}`
              : 'Dedup active'}
          </p>
        </div>

        <div className="rounded-xl bg-white/80 px-3 py-2.5 border border-[#D4E8D6] dark:bg-[#111A13]/80 dark:border-[#244028]">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#4A644D] dark:text-[#9AB59D]">
            {progress.phase === 'transferring' ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-[#2E7D32] dark:text-[#66BB6A]" aria-hidden="true" />
            ) : (
              <FolderSearch className="h-3.5 w-3.5 text-[#2E7D32] dark:text-[#66BB6A]" aria-hidden="true" />
            )}
            <span>Transfers</span>
          </div>
          <p className="mt-1 font-mono text-sm font-semibold text-[#18231A] dark:text-[#E6EFE7] tabular-nums">
            {progress.actionsTotal > 0
              ? `${progress.actionsCompleted.toLocaleString()} / ${progress.actionsTotal.toLocaleString()}`
              : 'Planning...'}
          </p>
          <p className="text-[11px] text-[#546457] dark:text-[#8DA391] font-mono tabular-nums">
            {progress.uploadedCount} up · {progress.downloadedCount} down
          </p>
        </div>
      </div>

      {/* Live micro-activity log */}
      {progress.recentEvents.length > 0 && (
        <div className="mt-4 rounded-xl bg-white/70 border border-[#D4E8D6] px-3.5 py-2.5 dark:bg-[#111A13]/60 dark:border-[#244028]">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#4A644D] dark:text-[#8FB093]">
            Live activity
          </p>
          <ul className="mt-1.5 space-y-1 text-xs font-mono text-[#283F2B] dark:text-[#C4DEC7]">
            {progress.recentEvents.map((evt, idx) => (
              <li key={`${idx}-${evt}`} className="truncate">
                {evt}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
};

interface LiveSyncCompactBannerProps {
  progress: LiveSyncProgress;
  onViewStatus: () => void;
  onPause: () => void;
}

export const LiveSyncCompactBanner: React.FC<LiveSyncCompactBannerProps> = ({
  progress,
  onViewStatus,
  onPause,
}) => {
  return (
    <div
      role="status"
      aria-live="polite"
      className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#A5D6A7] bg-[#EBF5EC] px-4 py-3 text-xs dark:border-[#2C5331] dark:bg-[#152418]"
    >
      <div className="flex items-center gap-2.5 min-w-0 flex-1">
        <RefreshCw
          className="h-4 w-4 shrink-0 animate-spin text-[#2E7D32] dark:text-[#66BB6A]"
          aria-hidden="true"
        />
        <div className="min-w-0">
          <p className="truncate font-semibold text-[#143B18] dark:text-[#E6EFE7]">
            {progress.headline}
          </p>
          <p className="truncate font-mono text-[#345938] dark:text-[#A5C9A8] tabular-nums">
            Device: {progress.localFilesScanned.toLocaleString()} · Drive:{' '}
            {progress.remoteFilesScanned.toLocaleString()}
            {progress.currentItem ? ` · ${progress.currentItem}` : ''}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={onViewStatus}
          className="font-semibold text-[#2E7D32] underline-offset-2 hover:underline dark:text-[#81C784]"
        >
          Live details
        </button>
        <button
          type="button"
          onClick={onPause}
          className="rounded-lg border border-[#B2D8B5] bg-white px-2.5 py-1 font-medium text-[#18231A] hover:bg-[#F7F9F4] dark:border-[#305635] dark:bg-[#111A13] dark:text-[#E6EFE7]"
        >
          Pause
        </button>
      </div>
    </div>
  );
};
