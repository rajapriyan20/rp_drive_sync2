/**
 * Google Drive resumable chunking, byte-range parsing, backoff, and formatting utilities.
 * Google Drive API requires chunk sizes to be multiples of 256 KiB (262,144 bytes).
 */

export const DRIVE_CHUNK_GRANULARITY = 256 * 1024; // 256 KiB

export function alignChunkSizeBytes(requestedMB: number): number {
  const rawBytes = Math.max(0, requestedMB) * 1024 * 1024;
  return Math.max(
    DRIVE_CHUNK_GRANULARITY,
    Math.floor(rawBytes / DRIVE_CHUNK_GRANULARITY) * DRIVE_CHUNK_GRANULARITY
  );
}

export interface ChunkSlicePlan {
  start: number;
  endExclusive: number;
  endInclusive: number;
  length: number;
  contentRangeHeader: string;
  isFinalChunk: boolean;
}

export function computeNextChunkSlice(
  offset: number,
  totalBytes: number,
  chunkSizeBytes: number
): ChunkSlicePlan {
  const safeOffset = Math.max(0, Math.min(offset, totalBytes));
  if (totalBytes === 0) {
    return {
      start: 0,
      endExclusive: 0,
      endInclusive: 0,
      length: 0,
      contentRangeHeader: 'bytes */0',
      isFinalChunk: true,
    };
  }
  const alignedChunk = Math.max(
    DRIVE_CHUNK_GRANULARITY,
    Math.floor(chunkSizeBytes / DRIVE_CHUNK_GRANULARITY) * DRIVE_CHUNK_GRANULARITY
  );
  const endExclusive = Math.min(safeOffset + alignedChunk, totalBytes);
  const endInclusive = endExclusive - 1;
  return {
    start: safeOffset,
    endExclusive,
    endInclusive,
    length: endExclusive - safeOffset,
    contentRangeHeader: `bytes ${safeOffset}-${endInclusive}/${totalBytes}`,
    isFinalChunk: endExclusive >= totalBytes,
  };
}

/**
 * Parses Google Drive 308 Resume Incomplete `Range` header (e.g. "bytes=0-16777215")
 * and returns the exact next byte offset to send (e.g. 16777216).
 */
export function parseDriveResumeRange(rangeHeader: string | null): number {
  if (!rangeHeader) return 0;
  const match = /bytes=\d+-(\d+)/i.exec(rangeHeader.trim());
  if (!match) return 0;
  const lastAckedByte = Number.parseInt(match[1], 10);
  if (!Number.isFinite(lastAckedByte) || lastAckedByte < 0) return 0;
  return lastAckedByte + 1;
}

/**
 * Computes exponential backoff with deterministic or random jitter for HTTP 429/5xx retries.
 */
export function computeBackoffDelayMs(
  attempt: number,
  baseMs = 500,
  maxMs = 32000,
  jitterFactor = 0.25,
  randomFn: () => number = Math.random
): number {
  const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, attempt)));
  const jitter = exp * jitterFactor * randomFn();
  return Math.round(exp + jitter);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exponent = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1
  );
  const value = bytes / Math.pow(1024, exponent);
  const decimals = exponent === 0 ? 0 : value >= 100 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[exponent]}`;
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '—';
  if (seconds < 60) return `${Math.round(seconds)} second${Math.round(seconds) === 1 ? '' : 's'}`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  if (mins < 60) {
    return secs > 0 ? `${mins}m ${secs}s` : `${mins} minute${mins === 1 ? '' : 's'}`;
  }
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}h ${remMins}m`;
}

export function formatFriendlyTimestamp(iso: string | null, now = new Date()): string {
  if (!iso) return 'Never';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';

  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();

  const timeStr = date
    .toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true })
    .toLowerCase();

  if (sameDay) return `today ${timeStr}`;
  if (isYesterday) return `yesterday ${timeStr}`;
  const dateStr = date.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `${dateStr}, ${timeStr}`;
}

export function formatIsoLocalTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
