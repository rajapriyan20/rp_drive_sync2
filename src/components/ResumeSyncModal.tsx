import React, { useEffect } from 'react';
import { FastForward, Play, RefreshCw, X } from 'lucide-react';
import { formatFriendlyTimestamp } from '../engine/chunking';
import { summarizeSavedQueue } from '../engine/savedQueue';
import { SavedSyncQueue } from '../types/sync';

interface ResumeSyncModalProps {
  savedQueue: SavedSyncQueue | null;
  isOpen: boolean;
  onContinueWithoutScan: () => void;
  onScanAgain: () => void;
  onClose: () => void;
}

export const ResumeSyncModal: React.FC<ResumeSyncModalProps> = ({
  savedQueue,
  isOpen,
  onContinueWithoutScan,
  onScanAgain,
  onClose,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !savedQueue) return null;

  const summary = summarizeSavedQueue(savedQueue);
  const parts: string[] = [];
  if (summary.uploadsRemaining > 0) {
    parts.push(
      `${summary.uploadsRemaining.toLocaleString()} ${summary.uploadsRemaining === 1 ? 'upload' : 'uploads'}`
    );
  }
  if (summary.downloadsRemaining > 0) {
    parts.push(
      `${summary.downloadsRemaining.toLocaleString()} ${summary.downloadsRemaining === 1 ? 'download' : 'downloads'}`
    );
  }
  if (summary.deletesRemaining > 0) {
    parts.push(
      `${summary.deletesRemaining.toLocaleString()} ${summary.deletesRemaining === 1 ? 'deletion' : 'deletions'}`
    );
  }
  if (parts.length === 0) {
    parts.push(`${summary.totalRemaining.toLocaleString()} remaining`);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="resume-choice-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-[#DCE5D5] bg-[#F7F9F4] p-6 shadow-2xl dark:border-[#2B3730] dark:bg-[#161D19]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#C8E6C9] text-[#143B18] dark:bg-[#1E3A24] dark:text-[#CBEFCC]">
              <FastForward className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2
                id="resume-choice-title"
                className="text-base font-semibold text-[#18231A] dark:text-[#E6EFE7]"
              >
                Resume from earlier scan?
              </h2>
              <p className="mt-1 text-xs text-[#546457] dark:text-[#9AA99D]">
                Saved {formatFriendlyTimestamp(savedQueue.updatedAt)} ·{' '}
                {summary.pairNames.join(', ')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="rounded-lg p-1.5 text-[#546457] hover:bg-[#E4ECE0] dark:text-[#9AA99D] dark:hover:bg-[#222D27]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-4 rounded-xl border border-[#DCE5D5] bg-[#EFF3EA] px-4 py-3 text-xs text-[#2B3E2E] dark:border-[#27322C] dark:bg-[#1C2520] dark:text-[#C5D8C8]">
          <p className="font-mono font-semibold text-[#18231A] dark:text-[#E6EFE7] tabular-nums">
            Remaining queue: {parts.join(' · ')}
          </p>
          <p className="mt-1 leading-relaxed">
            Already-uploaded files are automatically skipped using your encrypted local manifest.
          </p>
        </div>

        <div className="mt-5 space-y-2.5">
          <button
            type="button"
            onClick={onContinueWithoutScan}
            className="flex w-full items-start gap-3 rounded-xl bg-[#2E7D32] px-4 py-3.5 text-left text-white hover:bg-[#256728] dark:bg-[#388E3C] dark:hover:bg-[#2E7D32] transition-colors"
          >
            <Play className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-sm font-semibold">
                Continue where I left off (skip scan)
              </p>
              <p className="mt-0.5 text-xs text-white/85">
                Start transferring the remaining files right away without re-scanning your device or Drive.
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={onScanAgain}
            className="flex w-full items-start gap-3 rounded-xl border border-[#CED9C7] bg-white px-4 py-3.5 text-left text-[#18231A] hover:bg-[#EFF3EA] dark:border-[#304036] dark:bg-[#121814] dark:text-[#E6EFE7] dark:hover:bg-[#1C2620] transition-colors"
          >
            <RefreshCw
              className="mt-0.5 h-4 w-4 shrink-0 text-[#2E7D32] dark:text-[#81C784]"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <p className="text-sm font-semibold">Scan again &amp; sync</p>
              <p className="mt-0.5 text-xs text-[#546457] dark:text-[#9AA99D]">
                Re-scan your device folder and Google Drive to pick up any newly added or deleted files.
              </p>
            </div>
          </button>
        </div>

        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-3 py-1.5 text-xs font-medium text-[#546457] hover:text-[#18231A] dark:text-[#9AA99D] dark:hover:text-[#E6EFE7]"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
};
