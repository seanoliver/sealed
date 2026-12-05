/** Must match archiveIdsSchema's cap in contacts/actions.ts, or a full batch is refused. */
export const ARCHIVE_BATCH_SIZE = 1000;

export type BatchResult = { error?: string; changed?: number };

export type BatchRun =
  | { ok: true; changed: number }
  | { ok: false; changed: number; remaining: string[]; error?: string; thrown?: unknown };

/** One batch at a time, stopping at the first failure so `remaining` is exactly what was not done. */
export async function runInBatches(
  action: (ids: string[]) => Promise<BatchResult>,
  ids: string[],
  { size = ARCHIVE_BATCH_SIZE }: { size?: number } = {},
): Promise<BatchRun> {
  let changed = 0;
  for (let start = 0; start < ids.length; start += size) {
    const remaining = ids.slice(start);
    let result: BatchResult;
    try {
      result = await action(ids.slice(start, start + size));
    } catch (thrown) {
      return { ok: false, changed, remaining, thrown };
    }
    if (result.error) return { ok: false, changed, remaining, error: result.error };
    changed += result.changed ?? 0;
  }
  return { ok: true, changed };
}
