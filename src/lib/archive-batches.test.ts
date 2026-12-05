import { describe, expect, it, vi } from "vitest";
import { ARCHIVE_BATCH_SIZE, runInBatches } from "./archive-batches";

const ids = Array.from({ length: ARCHIVE_BATCH_SIZE + 1 }, (_, index) => `id-${index}`);

describe("runInBatches", () => {
  it("sends 1,001 ids as a batch of 1,000 then a batch of 1, and adds up what changed", async () => {
    const action = vi.fn(async (batch: string[]) => ({ changed: batch.length }));
    await expect(runInBatches(action, ids)).resolves.toEqual({ ok: true, changed: 1001 });
    expect(action.mock.calls.map(([batch]) => batch.length)).toEqual([1000, 1]);
    expect(action.mock.calls.flatMap(([batch]) => batch)).toEqual(ids);
  });

  it("stops at the first failed batch and reports what succeeded and what is left", async () => {
    const action = vi
      .fn<(batch: string[]) => Promise<{ error?: string; changed?: number }>>()
      .mockResolvedValueOnce({ changed: 1000 })
      .mockResolvedValueOnce({ error: "Something went wrong. Please try again." });
    await expect(runInBatches(action, ids)).resolves.toEqual({
      ok: false,
      changed: 1000,
      remaining: ["id-1000"],
      error: "Something went wrong. Please try again.",
    });
  });

  it("does not send later batches after one throws", async () => {
    const thrown = new Error("offline");
    const action = vi.fn().mockRejectedValue(thrown);
    await expect(runInBatches(action, ids)).resolves.toEqual({
      ok: false,
      changed: 0,
      remaining: ids,
      thrown,
    });
    expect(action).toHaveBeenCalledTimes(1);
  });
});
