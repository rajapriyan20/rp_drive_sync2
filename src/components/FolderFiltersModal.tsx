import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { FolderFilters, FolderPair } from '../types/sync';

interface FolderFiltersModalProps {
  pair: FolderPair | null;
  onClose: () => void;
  onSave: (pairId: string, filters: FolderFilters) => void;
}

export const FolderFiltersModal: React.FC<FolderFiltersModalProps> = ({
  pair,
  onClose,
  onSave,
}) => {
  const [patternsText, setPatternsText] = useState('');
  const [includeHidden, setIncludeHidden] = useState(false);
  const [skipAlreadySynced, setSkipAlreadySynced] = useState(true);
  const [verifyMd5, setVerifyMd5] = useState(false);
  const [deleteToTrash, setDeleteToTrash] = useState(true);
  const [minFileSizeMB, setMinFileSizeMB] = useState(0);
  const [maxFileSizeMB, setMaxFileSizeMB] = useState(0);

  useEffect(() => {
    if (!pair) return;
    setPatternsText(pair.filters.excludePatterns.join('\n'));
    setIncludeHidden(pair.filters.includeHidden);
    setSkipAlreadySynced(pair.filters.skipAlreadySyncedByOtherApps);
    setVerifyMd5(pair.filters.verifyMd5ForExistingMatches);
    setDeleteToTrash(pair.filters.deleteToTrash);
    setMinFileSizeMB(pair.filters.minFileSizeMB);
    setMaxFileSizeMB(pair.filters.maxFileSizeMB);
  }, [pair]);

  if (!pair) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const excludePatterns = patternsText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    onSave(pair.id, {
      excludePatterns,
      includeHidden,
      skipAlreadySyncedByOtherApps: skipAlreadySynced,
      verifyMd5ForExistingMatches: verifyMd5,
      deleteToTrash,
      minFileSizeMB: Math.max(0, Number(minFileSizeMB) || 0),
      maxFileSizeMB: Math.max(0, Number(maxFileSizeMB) || 0),
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="folder-filters-title"
    >
      <div className="my-8 w-full max-w-lg rounded-2xl border border-[#DCE5D5] bg-[#F7F9F4] shadow-2xl dark:border-[#2C3A32] dark:bg-[#171E1A]">
        <div className="flex items-center justify-between border-b border-[#DCE5D5] px-6 py-4 dark:border-[#27322C]">
          <div>
            <h2
              id="folder-filters-title"
              className="text-base font-semibold text-[#18231A] dark:text-[#E6EFE7]"
            >
              Folder filters
            </h2>
            <p className="text-xs text-[#546457] dark:text-[#9AA99D]">{pair.name}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close folder filters"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[#546457] hover:bg-[#E4ECE0] dark:text-[#9AA99D] dark:hover:bg-[#232F28]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 px-6 py-5">
          <div>
            <label
              htmlFor="exclude-patterns-input"
              className="block text-xs font-semibold text-[#3B4B3E] dark:text-[#B5C6B8]"
            >
              Exclude glob patterns (one per line)
            </label>
            <textarea
              id="exclude-patterns-input"
              rows={4}
              value={patternsText}
              onChange={(e) => setPatternsText(e.target.value)}
              placeholder="*.tmp&#10;*.part&#10;node_modules/**"
              className="mt-1.5 w-full rounded-xl border border-[#CED9C7] bg-white p-3 font-mono text-xs text-[#18231A] focus:border-[#2E7D32] focus:outline-none dark:border-[#304036] dark:bg-[#111613] dark:text-[#E6EFE7]"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="min-file-size"
                className="block text-xs font-semibold text-[#3B4B3E] dark:text-[#B5C6B8]"
              >
                Min size (MB, 0 = none)
              </label>
              <input
                id="min-file-size"
                type="number"
                min={0}
                value={minFileSizeMB}
                onChange={(e) => setMinFileSizeMB(Number(e.target.value))}
                className="mt-1.5 w-full rounded-xl border border-[#CED9C7] bg-white px-3 py-2 font-mono text-sm text-[#18231A] dark:border-[#304036] dark:bg-[#111613] dark:text-[#E6EFE7]"
              />
            </div>
            <div>
              <label
                htmlFor="max-file-size"
                className="block text-xs font-semibold text-[#3B4B3E] dark:text-[#B5C6B8]"
              >
                Max size (MB, 0 = unlimited)
              </label>
              <input
                id="max-file-size"
                type="number"
                min={0}
                value={maxFileSizeMB}
                onChange={(e) => setMaxFileSizeMB(Number(e.target.value))}
                className="mt-1.5 w-full rounded-xl border border-[#CED9C7] bg-white px-3 py-2 font-mono text-sm text-[#18231A] dark:border-[#304036] dark:bg-[#111613] dark:text-[#E6EFE7]"
              />
            </div>
          </div>

          <div className="space-y-2.5 rounded-xl border border-[#DCE5D5] bg-[#EFF3EA] p-3.5 dark:border-[#27322C] dark:bg-[#1D2520]">
            <label className="flex items-center gap-2.5 text-sm text-[#18231A] dark:text-[#E6EFE7] cursor-pointer">
              <input
                type="checkbox"
                checked={skipAlreadySynced}
                onChange={(e) => setSkipAlreadySynced(e.target.checked)}
                className="h-4 w-4 accent-[#2E7D32]"
              />
              <span>Skip files already synced by this app or other apps</span>
            </label>

            <label className="flex items-center gap-2.5 text-sm text-[#18231A] dark:text-[#E6EFE7] cursor-pointer">
              <input
                type="checkbox"
                checked={verifyMd5}
                onChange={(e) => setVerifyMd5(e.target.checked)}
                className="h-4 w-4 accent-[#2E7D32]"
              />
              <span>Verify MD5 checksums before skipping existing Drive files</span>
            </label>

            <label className="flex items-center gap-2.5 text-sm text-[#18231A] dark:text-[#E6EFE7] cursor-pointer">
              <input
                type="checkbox"
                checked={includeHidden}
                onChange={(e) => setIncludeHidden(e.target.checked)}
                className="h-4 w-4 accent-[#2E7D32]"
              />
              <span>Include hidden files and folders (starting with &ldquo;.&rdquo;)</span>
            </label>

            <label className="flex items-center gap-2.5 text-sm text-[#18231A] dark:text-[#E6EFE7] cursor-pointer">
              <input
                type="checkbox"
                checked={deleteToTrash}
                onChange={(e) => setDeleteToTrash(e.target.checked)}
                className="h-4 w-4 accent-[#2E7D32]"
              />
              <span>Move deleted Google Drive files to Trash instead of permanent delete</span>
            </label>
          </div>

          <div className="flex items-center justify-end gap-3 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-[#CED9C7] bg-white px-4 py-2 text-sm font-medium text-[#18231A] hover:bg-[#EFF3EA] dark:border-[#304036] dark:bg-[#121814] dark:text-[#E6EFE7]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-[#2E7D32] px-5 py-2 text-sm font-semibold text-white hover:bg-[#256728]"
            >
              Save filters
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
