"use client";

import { unstable_isUnrecognizedActionError, unstable_rethrow } from "next/navigation";
import { type ArchiveContactsResult } from "@/app/dashboard/contacts/actions";
import { archiveFailedText, PAGE_OUT_OF_DATE, type ArchiveVerb } from "@/lib/archive-copy";

export type ArchiveRun = { ok: true; changed: number } | { ok: false; message: string };

export async function runArchive(
  action: (ids: string[]) => Promise<ArchiveContactsResult>,
  ids: string[],
  { verb, label }: { verb: ArchiveVerb; label: string },
): Promise<ArchiveRun> {
  try {
    const result = await action(ids);
    if (result.error) {
      return { ok: false, message: archiveFailedText({ verb, label, reason: result.error }) };
    }
    return { ok: true, changed: result.changed ?? 0 };
  } catch (error) {
    unstable_rethrow(error);
    return {
      ok: false,
      message: archiveFailedText({
        verb,
        label,
        reason: unstable_isUnrecognizedActionError(error) ? PAGE_OUT_OF_DATE : undefined,
      }),
    };
  }
}

export function ArchiveFailedAlert({
  message,
  busy,
  onRetry,
}: {
  message: string;
  busy: boolean;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200"
    >
      {/* Wide enough that "Try again" wraps under the message on phones. */}
      <span className="min-w-[240px] flex-1">{message}</span>
      <button
        type="button"
        disabled={busy}
        onClick={onRetry}
        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-input bg-card px-3 text-sm font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
      >
        Try again
      </button>
    </div>
  );
}
