import test from 'node:test';
import assert from 'node:assert/strict';
import {
  alignChunkSizeBytes,
  computeBackoffDelayMs,
  computeNextChunkSlice,
  DRIVE_CHUNK_GRANULARITY,
  formatBytes,
  formatDuration,
  parseDriveResumeRange,
} from './chunking';

test('alignChunkSizeBytes aligns requested MB to 256 KiB Drive multiples', () => {
  assert.equal(alignChunkSizeBytes(8), 8 * 1024 * 1024);
  assert.equal(alignChunkSizeBytes(16), 16 * 1024 * 1024);
  assert.equal(alignChunkSizeBytes(16) % DRIVE_CHUNK_GRANULARITY, 0);
  assert.equal(alignChunkSizeBytes(0), DRIVE_CHUNK_GRANULARITY);
});

test('computeNextChunkSlice produces valid Content-Range headers for multi-GB files', () => {
  const totalBytes = 5 * 1024 * 1024 * 1024; // 5 GiB
  const chunkBytes = 16 * 1024 * 1024; // 16 MiB

  const first = computeNextChunkSlice(0, totalBytes, chunkBytes);
  assert.equal(first.start, 0);
  assert.equal(first.endExclusive, chunkBytes);
  assert.equal(first.contentRangeHeader, `bytes 0-${chunkBytes - 1}/${totalBytes}`);
  assert.equal(first.isFinalChunk, false);

  const resumedOffset = totalBytes - 500_000;
  const finalChunk = computeNextChunkSlice(resumedOffset, totalBytes, chunkBytes);
  assert.equal(finalChunk.start, resumedOffset);
  assert.equal(finalChunk.endExclusive, totalBytes);
  assert.equal(
    finalChunk.contentRangeHeader,
    `bytes ${resumedOffset}-${totalBytes - 1}/${totalBytes}`
  );
  assert.equal(finalChunk.isFinalChunk, true);
});

test('parseDriveResumeRange extracts next byte offset from 308 Range header', () => {
  assert.equal(parseDriveResumeRange('bytes=0-16777215'), 16777216);
  assert.equal(parseDriveResumeRange('bytes=0-0'), 1);
  assert.equal(parseDriveResumeRange(null), 0);
  assert.equal(parseDriveResumeRange('invalid'), 0);
});

test('computeBackoffDelayMs grows exponentially with bounded cap and jitter', () => {
  assert.equal(computeBackoffDelayMs(0, 500, 32000, 0.25, () => 0), 500);
  assert.equal(computeBackoffDelayMs(1, 500, 32000, 0.25, () => 0), 1000);
  assert.equal(computeBackoffDelayMs(2, 500, 32000, 0.25, () => 1), 2500);
  assert.equal(computeBackoffDelayMs(10, 500, 32000, 0.25, () => 0), 32000);
});

test('formatBytes and formatDuration render human-readable metrics', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1_621_350_000), '1.51 GB');
  assert.equal(formatDuration(20), '20 seconds');
  assert.equal(formatDuration(125), '2m 5s');
});
