import React, { useEffect } from 'react';
import { Database, FastForward, Play, RefreshCw, X } from 'lucide-react';
import { formatFriendlyTimestamp } from '../engine/chunking';
import { summarizeFolderIndexes } from '../engine/folderIndex';
import { summarizeSavedQueue } from '../engine/savedQueue';
import { FolderIndexSnapshot, FolderPair, SavedSyncQueue } from '../types/sync';

export type ResumeModalRequest =
  | {
      mode: 'saved_queue';
      queue: SavedSyncQueue;
      targetPairs: FolderPair[];
    }
  | {
      mode: 'folder_index';
      indexes: FolderIndexSnapshot[];
      targetPairs: FolderPair[];
    };

interface ResumeSyncModalProps {
  request: ResumeModalRequest | null;
  onUseSavedState: () => void;
  onScanAgain: () => void;
  onClose: () => void;
}

export const ResumeSyncModal: React.FC<ResumeSyncModalProps> = ({
  request,
  onUseSavedState,
  onScanAgain,
  onClose,
}) => {
  const isOpen = Boolean(request);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!request) return null;

  const isQueueMode = request.mode === 'saved_queue';
  const queueSummary = isQueueMode ? summarizeSavedQueue(request.queue) : null;
  const indexSummary = !isQueueMode ? summarizeFolderIndexes(request.indexes) : null;

  const queueParts: string[] = [];
  if (queueSummary) {
    if (queueSummary.uploadsRemaining > 0) {
      queueParts.push(
        `${queueSummary.uploadsRemaining.toLocaleString()} ${queueSummary.uploadsRemaining === 1 ? 'upload' : 'uploads'}`
      );
    }
    if (queueSummary.downloadsRemaining > 0) {
      queueParts.push(
        `${queueSummary.downloadsRemaining.toLocaleString()} ${queueSummary.downloadsRemaining === 1 ? 'download' : 'downloads'}`
      );
    }
    if (queueSummary.deletesRemaining > 0) {
      queueParts.push(
        `${queueSummary.deletesRemaining.toLocaleString()} ${queueSummary.deletesRemaining === 1 ? 'deletion' : 'deletions'}`
      );
    }
    if (queueParts.length === 0) {
      queueParts.push(`${queueSummary.totalRemaining.toLocaleString()} remaining`);
    }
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
              {isQueueMode ? (
                <FastForward className="h-5 w-5" aria-hidden="true" />
              ) : (
                <Database className="h-5 w-5" aria-hidden="true" />
              )}
            </div>
            <div>
              <h2
                id="resume-choice-title"
                className="text-base font-semibold text-[#18231A] dark:text-[#E6EFE7]"
              >
                {isQueueMode ? 'Resume from earlier scan?' : 'Use saved device folder index?'}
              </h2>
              <p className="mt-1 text-xs text-[#546457] dark:text-[#9AA99D]">
                {isQueueMode && queueSummary
                  ? `Saved ${formatFriendlyTimestamp(request.queue.updatedAt)} · ${queueSummary.pairNames.join(', ')}`
                  : indexSummary
                    ? `Indexed ${formatFriendlyTimestamp(indexSummary.latestUpdatedAt)} · ${indexSummary.pairNames.join(', ')}`
                    : ''}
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
          {isQueueMode ? (
            <>
              <p className="font-mono font-semibold text-[#18231A] dark:text-[#E6EFE7] tabular-nums">
                Remaining queue: {queueParts.join(' · ')}
              </p>
              <p className="mt-1 leading-relaxed">
                Already-uploaded files are automatically skipped using your encrypted local manifest.
              </p>
            </>
          ) : (
            indexSummary && (
              <>
                <p className="font-mono font-semibold text-[#18231A] dark:text-[#E6EFE7] tabular-nums">
                  On-device index: {indexSummary.totalLocalFiles.toLocaleString()} device{' '}
                  {indexSummary.totalLocalFiles === 1 ? 'file' : 'files'}
                  {indexSummary.allRemoteIndexed
                    ? ` · ${indexSummary.totalRemoteFiles.toLocaleString()} Drive files`
                    : ' · Drive scan pending'}
                </p>
                <p className="mt-1 leading-relaxed">
                  Stored privately in your on-device database so app updates never force a full folder re-scan.
                </p>
              </>
            )
          )}
        </div>

        <div className="mt-5 space-y-2.5">
          <button
            type="button"
            onClick={onUseSavedState}
            className="flex w-full items-start gap-3 rounded-xl bg-[#2E7D32] px-4 py-3.5 text-left text-white hover:bg-[#256728] dark:bg-[#388E3C] dark:hover:bg-[#2E7D32] transition-colors"
          >
            <Play className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-sm font-semibold">
                {isQueueMode
                  ? 'Continue where I left off (skip scan)'
                  : 'Use saved device index (skip device scan)'}
              </p>
              <p className="mt-0.5 text-xs text-white/85">
                {isQueueMode
                  ? 'Start transferring the remaining files right away without re-scanning your device or Drive.'
                  : indexSummary?.allRemoteIndexed
                    ? 'Compare your saved on-device index immediately without walking your device folder again.'
                    : 'Skip walking your device folder and finish only the Google Drive comparison.'}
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
              <p className="text-sm font-semibold">Scan device folder again &amp; sync</p>
              <p className="mt-0.5 text-xs text-[#546457] dark:text-[#9AA99D]">
                Re-scan your device folder and Google Drive to pick up newly added or deleted files and refresh the saved index.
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
