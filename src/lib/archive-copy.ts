export type ArchiveVerb = "archive" | "restore";

export const CHECK_CONNECTION = "Check your connection and try again.";
export const PAGE_OUT_OF_DATE = "This page is out of date. Reload, then try again.";

export function contactsLabel(count: number): string {
  return `${count} ${count === 1 ? "contact" : "contacts"}`;
}

export function archiveFailedText({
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

export function archiveDoneText({ verb, label }: { verb: ArchiveVerb; label: string }): string {
  return `${verb === "archive" ? "Archived" : "Restored"} ${label}.`;
}
