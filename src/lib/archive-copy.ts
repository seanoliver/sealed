export type ArchiveVerb = "archive" | "restore";

export const CHECK_CONNECTION = "Check your connection and try again.";
export const PAGE_OUT_OF_DATE = "This page is out of date. Reload, then try again.";

export function contactsLabel(count: number): string {
  return `${count} ${count === 1 ? "contact" : "contacts"}`;
}

function archiveFailureReason({
  verb,
  label,
  reason = CHECK_CONNECTION,
}: {
  verb: ArchiveVerb;
  label: string;
  reason?: string;
}): string {
  return `Couldn't ${verb} ${label}. ${reason}`;
}

/** `done` is how many went through before a later batch failed. */
export function archiveFailedText({
  done = 0,
  ...failure
}: Parameters<typeof archiveFailureReason>[0] & { done?: number }): string {
  const text = archiveFailureReason(failure);
  if (done === 0) return text;
  return `${text} ${contactsLabel(done)} ${done === 1 ? "was" : "were"} ${
    failure.verb === "archive" ? "archived" : "restored"
  } before that.`;
}

export function archiveDoneText({ verb, label }: { verb: ArchiveVerb; label: string }): string {
  return `${verb === "archive" ? "Archived" : "Restored"} ${label}.`;
}
