export interface ParallelPoolOptions<T> {
  items: T[];
  concurrency: number;
  signal?: AbortSignal;
  worker: (item: T, itemIndex: number, slotIndex: number) => Promise<void>;
}

/**
 * Pure bounded-concurrency worker pool with AbortSignal support.
 * Launches at most `concurrency` workers simultaneously and stops pulling
 * new items immediately when `signal.aborted` becomes true.
 */
export async function runParallelPool<T>(opts: ParallelPoolOptions<T>): Promise<void> {
  const { items, signal, worker } = opts;
  if (items.length === 0) return;

  const limit = Math.max(1, Math.min(Math.floor(opts.concurrency || 1), items.length));
  let nextIndex = 0;
  let abortError: unknown = null;

  const runSlot = async (slotIndex: number): Promise<void> => {
    while (true) {
      if (signal?.aborted) {
        if (!abortError) {
          abortError = new DOMException('Sync paused by user', 'AbortError');
        }
        return;
      }
      const current = nextIndex++;
      if (current >= items.length) return;

      try {
        await worker(items[current], current, slotIndex);
      } catch (err) {
        if ((err as Error)?.name === 'AbortError' || signal?.aborted) {
          if (!abortError) {
            abortError =
              (err as Error)?.name === 'AbortError'
                ? err
                : new DOMException('Sync paused by user', 'AbortError');
          }
          return;
        }
        throw err;
      }
    }
  };

  await Promise.all(Array.from({ length: limit }, (_, slotIdx) => runSlot(slotIdx)));

  if (abortError) {
    throw abortError;
  }
}
