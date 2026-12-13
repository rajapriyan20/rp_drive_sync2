import React, { useMemo, useState } from 'react';
import { Download, Search, Trash2 } from 'lucide-react';
import { formatBytes, formatIsoLocalTimestamp } from '../engine/chunking';
import { RowDensity, SyncLogEntry } from '../types/sync';

type HistoryFilter = 'all' | 'uploads' | 'downloads' | 'deletions' | 'issues';

interface SyncHistoryViewProps {
  logs: SyncLogEntry[];
  density: RowDensity;
  onExportLogs: () => void;
  onClearLogs: () => void;
}

const FILTER_OPTIONS: Array<{ id: HistoryFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'uploads', label: 'Uploads' },
  { id: 'downloads', label: 'Downloads' },
  { id: 'deletions', label: 'Deletions' },
  { id: 'issues', label: 'Errors & Skipped' },
];

export const SyncHistoryView: React.FC<SyncHistoryViewProps> = ({
  logs,
  density,
  onExportLogs,
  onClearLogs,
}) => {
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return logs.filter((entry) => {
      if (filter === 'uploads' && entry.kind !== 'uploaded' && entry.kind !== 'resumed') {
        return false;
      }
      if (filter === 'downloads' && entry.kind !== 'downloaded') {
        return false;
      }
      if (
        filter === 'deletions' &&
        entry.kind !== 'deleted_local' &&
        entry.kind !== 'deleted_remote'
      ) {
        return false;
      }
      if (
        filter === 'issues' &&
        entry.kind !== 'error' &&
        entry.kind !== 'skipped' &&
        entry.kind !== 'already_synced' &&
        entry.kind !== 'conflict_resolved'
      ) {
        return false;
      }
      if (!q) return true;
      return (
        entry.title.toLowerCase().includes(q) ||
        (entry.subtitle?.toLowerCase().includes(q) ?? false) ||
        (entry.filePath?.toLowerCase().includes(q) ?? false) ||
        (entry.pairName?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [logs, filter, searchQuery]);

  const rowPadding = density === 'compact' ? 'px-4 py-2.5' : 'px-5 py-3.5';

  return (
    <div className="space-y-4">
      {/* Filter & Search Toolbar */}
      <div className="rounded-2xl border border-[#DCE5D5] bg-[#EFF3EA] p-4 dark:border-[#27322C] dark:bg-[#19201C] space-y-3">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          {/* Interactive Segmented Filter Controls */}
          <div
            role="group"
            aria-label="Filter sync history events"
            className="flex flex-wrap items-center gap-1 rounded-xl bg-[#E3EADD] p-1 dark:bg-[#121814]"
          >
            {FILTER_OPTIONS.map((opt) => {
              const active = filter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setFilter(opt.id)}
                  aria-pressed={active}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-[#C8E6C9] text-[#143B18] shadow-xs dark:bg-[#234329] dark:text-[#D3F3D5]'
                      : 'text-[#4A5D4E] hover:text-[#18231A] dark:text-[#98AA9C] dark:hover:text-[#E6EFE7]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onExportLogs}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#C6D5C0] bg-white px-3 py-2 text-xs font-medium text-[#18231A] hover:bg-[#F7F9F4] dark:border-[#304036] dark:bg-[#131815] dark:text-[#E6EFE7] whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Export logs</span>
            </button>
            {logs.length > 0 && (
              <button
                type="button"
                onClick={onClearLogs}
                aria-label="Clear sync history"
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCE5D5] bg-white px-3 py-2 text-xs font-medium text-[#546457] hover:text-[#B3261E] hover:border-[#F2B8B5] dark:border-[#304036] dark:bg-[#131815] dark:text-[#9AA99D] dark:hover:text-[#F28B82] whitespace-nowrap"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Clear</span>
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#647567] dark:text-[#86998A]"
              aria-hidden="true"
            />
            <label htmlFor="history-search-input" className="sr-only">
              Search sync history by path or reason
            </label>
            <input
              id="history-search-input"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search file paths, folder pairs, or reasons..."
              className="w-full rounded-xl border border-[#CED9C7] bg-white py-2 pl-9 pr-3 text-sm text-[#18231A] placeholder:text-[#768779] focus:border-[#2E7D32] focus:outline-none dark:border-[#304036] dark:bg-[#121814] dark:text-[#E6EFE7] dark:placeholder:text-[#738477]"
            />
          </div>
          <p className="text-xs text-[#546457] dark:text-[#9AA99D] tabular-nums">
            Showing {filteredLogs.length} of {logs.length}{' '}
            {logs.length === 1 ? 'event' : 'events'}
          </p>
        </div>
      </div>

      {/* Event Stream */}
      {filteredLogs.length === 0 ? (
        <div className="rounded-2xl border border-[#DCE5D5] bg-[#EFF3EA] px-6 py-12 text-center dark:border-[#27322C] dark:bg-[#19201C]">
          <p className="text-sm font-medium text-[#18231A] dark:text-[#E6EFE7]">
            No matching sync events
          </p>
          <p className="mt-1 text-xs text-[#546457] dark:text-[#9AA99D]">
            Try clearing your search filter or run a manual sync to record new activity.
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-[#DCE5D5] bg-white dark:border-[#27322C] dark:bg-[#161D19]">
          <ul className="divide-y divide-[#E4ECE0] dark:divide-[#242F28]" aria-label="Sync history stream">
            {filteredLogs.map((entry) => {
              const isSessionHeader =
                entry.kind === 'session_start' || entry.kind === 'session_end';

              if (isSessionHeader) {
                return (
                  <li
                    key={entry.id}
                    className={`flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between bg-[#E8EFE3] dark:bg-[#1E2722] ${rowPadding}`}
                  >
                    <div className="min-w-0">
                      <span className="text-xs font-semibold tracking-tight text-[#2B3D2F] dark:text-[#CFE0D2]">
                        {entry.title}
                      </span>
                      {entry.subtitle && (
                        <span className="ml-2 text-xs text-[#546457] dark:text-[#96A89A]">
                          · {entry.subtitle}
                        </span>
                      )}
                    </div>
                    <time
                      dateTime={entry.timestamp}
                      className="font-mono text-xs text-[#546457] dark:text-[#96A89A] tabular-nums shrink-0"
                    >
                      {formatIsoLocalTimestamp(entry.timestamp)}
                    </time>
                  </li>
                );
              }

              const rowBg =
                entry.severity === 'error'
                  ? 'bg-[#FDECEB] dark:bg-[#311819]'
                  : entry.severity === 'warning'
                    ? 'bg-[#FFF9C4] dark:bg-[#2E2714]'
                    : 'bg-white dark:bg-[#161D19]';

              const titleColor =
                entry.severity === 'error'
                  ? 'text-[#8A1C1C] dark:text-[#FCA5A5]'
                  : entry.severity === 'warning'
                    ? 'text-[#5D4200] dark:text-[#FDE68A]'
                    : 'text-[#18231A] dark:text-[#E6EFE7]';

              return (
                <li
                  key={entry.id}
                  className={`flex flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between ${rowBg} ${rowPadding}`}
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className={`text-sm font-semibold ${titleColor}`}>
                        {entry.title}
                      </span>
                      {entry.pairName && (
                        <span className="text-xs text-[#546457] dark:text-[#96A89A]">
                          · {entry.pairName}
                        </span>
                      )}
                    </div>
                    {entry.subtitle && (
                      <p className="text-xs text-[#4C5C4F] dark:text-[#B3C3B6]">
                        {entry.subtitle}
                      </p>
                    )}
                    {entry.filePath && (
                      <p className="break-all font-mono text-xs text-[#314134] dark:text-[#C5D5C8] tabular-nums">
                        {entry.filePath}
                        {typeof entry.fileSizeBytes === 'number'
                          ? ` (${formatBytes(entry.fileSizeBytes)})`
                          : ''}
                      </p>
                    )}
                  </div>
                  <time
                    dateTime={entry.timestamp}
                    className="font-mono text-xs text-[#546457] dark:text-[#9AA99D] tabular-nums shrink-0 sm:pt-0.5"
                  >
                    {formatIsoLocalTimestamp(entry.timestamp)}
                  </time>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
};
