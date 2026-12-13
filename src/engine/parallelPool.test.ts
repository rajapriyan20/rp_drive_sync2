import assert from 'node:assert/strict';
import test from 'node:test';
import { runParallelPool } from './parallelPool.ts';

test('runParallelPool bounds concurrency and processes every item', async () => {
  const items = Array.from({ length: 12 }, (_, i) => i);
  let active = 0;
  let maxObserved = 0;
  const processed: number[] = [];

  await runParallelPool({
    items,
    concurrency: 3,
    worker: async (item) => {
      active++;
      maxObserved = Math.max(maxObserved, active);
      await new Promise((r) => setTimeout(r, 8));
      processed.push(item);
      active--;
    },
  });

  assert.equal(maxObserved, 3);
  assert.deepEqual(processed.sort((a, b) => a - b), items);
});

test('runParallelPool stops pulling new items immediately when aborted', async () => {
  const controller = new AbortController();
  const started: number[] = [];

  await assert.rejects(
    () =>
      runParallelPool({
        items: [0, 1, 2, 3, 4, 5, 6, 7],
        concurrency: 2,
        signal: controller.signal,
        worker: async (item) => {
          started.push(item);
          if (started.length >= 2) {
            controller.abort();
          }
          await new Promise((r) => setTimeout(r, 10));
          if (controller.signal.aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }
        },
      }),
    (err: Error) => err.name === 'AbortError'
  );

  assert.ok(started.length <= 3, `Expected at most 3 items started before abort, got ${started.length}`);
});
