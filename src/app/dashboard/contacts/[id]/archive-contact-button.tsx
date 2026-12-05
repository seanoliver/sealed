"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Archive, ArchiveRestore } from "lucide-react";
import { archiveContacts, unarchiveContacts } from "@/app/dashboard/contacts/actions";
import { ArchiveFailedAlert, runArchive } from "@/app/dashboard/archive-controls";
import { type ArchiveVerb } from "@/lib/archive-copy";

const buttonClasses =
  "inline-flex h-10 items-center gap-1.5 self-start rounded-lg border border-input bg-card px-4 text-sm font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50";

export function ArchiveContactButton({
  contactId,
  archivedOn,
}: {
  contactId: string;
  archivedOn: string | null;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const verb: ArchiveVerb = archivedOn ? "restore" : "archive";

  function change() {
    if (pending) return;
    setPending(true);
    setFailure(null);
    void (async () => {
      const run = await runArchive(
        verb === "archive" ? archiveContacts : unarchiveContacts,
        [contactId],
        { verb, label: "this contact" },
      );
      setPending(false);
      if (run.ok) router.refresh();
      else setFailure(run.message);
    })();
  }

  return (
    <div className="flex flex-col gap-3">
      {archivedOn ? (
        <p className="rounded-lg border border-border bg-secondary/60 px-4 py-3 text-sm text-foreground/80">
          Archived {archivedOn}. This contact is off your list and its counts, and gets no address
          requests.
        </p>
      ) : null}
      <button type="button" disabled={pending} onClick={change} className={buttonClasses}>
        {archivedOn ? (
          <ArchiveRestore aria-hidden="true" className="size-4" />
        ) : (
          <Archive aria-hidden="true" className="size-4" />
        )}
        {archivedOn ? "Restore contact" : "Archive contact"}
      </button>
      {failure ? <ArchiveFailedAlert message={failure} busy={pending} onRetry={change} /> : null}
    </div>
  );
}
