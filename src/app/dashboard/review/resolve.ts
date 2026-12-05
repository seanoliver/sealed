import "server-only";
import { and, eq } from "drizzle-orm";
import { bookAccessibleBy } from "@/lib/queries/books";
import { type SessionClaims } from "@/lib/auth";
import { withRls, type RlsTx } from "@/lib/db";
import { isUniqueViolation } from "@/lib/db/errors";
import { books, contacts, submissions } from "@/lib/db/schema";
import { sameSlots } from "@/lib/household-match";
import { logDbError } from "@/lib/log";
import {
  clearedFields,
  parsePartnerEmail,
  parsePartnerPersonalEmail,
  parseSubmissionPayload,
  payloadNames,
  withoutInviteAddresses,
  withoutBlanks,
} from "@/lib/validation/submission";
import { recordContactEvent } from "../contacts/write";
import {
  changedFields,
  definedFields,
  mergeUpdate,
  rowToSnapshot,
  toInsertRow,
  type Snapshot,
} from "./merge";

/**
 * `submissions.payload` is ATTACKER-CONTROLLED: every approval must run the
 * strict parseSubmissionPayload and dropDisabledFields before touching contacts.
 */

export const GENERIC_ERROR = "Something went wrong. Please try again.";
export const NOT_FOUND = "Submission not found — it may already be reviewed.";
const INVALID_PAYLOAD =
  "This submission contains invalid data and can't be approved — reject it instead.";
const DUPLICATE_EMAIL =
  "You already have a contact with this email — use Apply update on the matching card or reject this one.";
const NO_MATCH =
  "This submission isn't linked to an existing contact — use Add contact instead.";

export type ResolveResult =
  | { ok: true; contactId?: string; eventId?: string }
  | { ok: false; error: string };


/**
 * Call in the contact write's transaction, after read-only checks and before any
 * write: only one concurrent approval gets a row back, and a failed write rolls the flip back.
 */
async function winApprovalFlip(
  tx: RlsTx,
  submissionId: string,
  bookId: string,
): Promise<boolean> {
  const rows = await tx
    .update(submissions)
    .set({ status: "approved" })
    .where(
      and(
        eq(submissions.id, submissionId),
        eq(submissions.bookId, bookId),
        eq(submissions.status, "pending"),
      ),
    )
    .returning({ id: submissions.id });
  return rows.length === 1;
}

/** Read-only: winApprovalFlip, not this select, is the authoritative pending check. */
async function loadPendingSubmission(tx: RlsTx, userId: string, id: string) {
  const [book] = await tx
    .select({ id: books.id, enabledFields: books.enabledFields })
    .from(books)
    .where(bookAccessibleBy(userId))
    .limit(1);
  if (!book) return undefined;
  const [submission] = await tx
    .select()
    .from(submissions)
    .where(
      and(
        eq(submissions.id, id),
        eq(submissions.bookId, book.id),
        eq(submissions.status, "pending"),
      ),
    )
    .limit(1);
  if (!submission) return undefined;
  return { book, submission };
}

/** Approve an unmatched submission: create a new contact from the payload. */
export async function approveNewAs(
  claims: SessionClaims,
  id: string,
): Promise<ResolveResult> {
  type Outcome =
    | { kind: "not_found" }
    | { kind: "invalid" }
    | { kind: "ok"; contactId: string; after: Partial<Snapshot> };

  let outcome: Outcome;
  try {
    outcome = await withRls(claims, async (tx): Promise<Outcome> => {
      const loaded = await loadPendingSubmission(tx, claims.sub, id);
      if (!loaded) return { kind: "not_found" };
      const { book, submission } = loaded;

      const parsed = parseSubmissionPayload(
        submission.source === "token"
          ? submission.payload
          : withoutInviteAddresses(submission.payload),
        book.enabledFields,
      );
      if (!parsed.success) return { kind: "invalid" };
      const gated = parsed.data;

      if (!(await winApprovalFlip(tx, submission.id, book.id))) {
        return { kind: "not_found" };
      }

      const [row] = await tx
        .insert(contacts)
        .values({ bookId: book.id, ...toInsertRow(gated) })
        .returning();
      return {
        kind: "ok",
        contactId: row.id,
        after: definedFields(rowToSnapshot(row)),
      };
    });
  } catch (err) {
    // Unique-violation ⇒ the tx rolled back: contact not created, submission
    // still pending, so the owner can Apply update / reject instead.
    if (isUniqueViolation(err, "contacts_book_email_unique")) {
      return { ok: false, error: DUPLICATE_EMAIL };
    }
    logDbError("[rv] [approveNew] failed", err);
    return { ok: false, error: GENERIC_ERROR };
  }
  if (outcome.kind === "not_found") return { ok: false, error: NOT_FOUND };
  if (outcome.kind === "invalid") return { ok: false, error: INVALID_PAYLOAD };

  const eventId = await recordContactEvent(
    {
      contactId: outcome.contactId,
      diff: { after: outcome.after },
    },
    "submission",
  );
  return { ok: true, contactId: outcome.contactId, eventId };
}

/** Approve a matched submission: merge the payload into the matched contact. */
export async function approveMergeAs(
  claims: SessionClaims,
  id: string,
  { contactId }: { contactId?: string } = {},
): Promise<ResolveResult> {
  type Outcome =
    | { kind: "not_found" }
    | { kind: "invalid" }
    | { kind: "no_match" }
    | {
        kind: "ok";
        contactId: string;
        diff: ReturnType<typeof changedFields>;
      };

  let outcome: Outcome;
  try {
    outcome = await withRls(claims, async (tx): Promise<Outcome> => {
      const loaded = await loadPendingSubmission(tx, claims.sub, id);
      if (!loaded) return { kind: "not_found" };
      const { book, submission } = loaded;
      const compared = submission.source === "permalink" ? contactId : undefined;
      const targetId = submission.matchedContactId ?? compared;
      if (!targetId) return { kind: "no_match" };
      const byName = submission.matchedContactId === null;

      const token = submission.source === "token";
      const payload = token
        ? withoutBlanks(submission.payload)
        : withoutInviteAddresses(submission.payload);
      const parsed = parseSubmissionPayload(payload, book.enabledFields);
      const partnerEmail = parsePartnerEmail(payload);
      const partnerPersonalEmail = parsePartnerPersonalEmail(payload);
      if (!parsed.success || !partnerEmail.success || !partnerPersonalEmail.success) {
        return { kind: "invalid" };
      }
      const gated = parsed.data;

      // Scoped by id AND bookId (RLS backstops the same predicate). The FK
      // is ON DELETE SET NULL, so a dangling match is unreachable in
      // practice — no_match covers the race anyway.
      const [existing] = await tx
        .select()
        .from(contacts)
        .where(
          and(
            eq(contacts.id, targetId),
            eq(contacts.bookId, book.id),
          ),
        )
        .limit(1)
        .for("update");
      if (!existing) return { kind: "no_match" };
      if (byName) {
        const names = payloadNames(submission.payload, book.enabledFields);
        if (!names || !sameSlots(existing, names)) return { kind: "no_match" };
      }

      // Absent keys stay untouched and "" counts as absent: a permalink payload
      // can never clear a column (token replies can; see clearedFields).
      const before = rowToSnapshot(existing);
      // A name alone never earns an email, or anyone could type a contact's name
      // and collect their next address request.
      const set = mergeUpdate(before, byName ? { ...gated, email: undefined } : gated, {
        partnerEmail: byName ? undefined : partnerEmail.data,
        partnerPersonalEmail: byName ? undefined : partnerPersonalEmail.data,
        clear: token ? clearedFields(submission.payload, book.enabledFields) : [],
      });

      if (!(await winApprovalFlip(tx, submission.id, book.id))) {
        return { kind: "not_found" };
      }

      // Applying a reply always restores an archived contact, even when nothing else changes.
      const restore = existing.archivedAt === null ? {} : { archivedAt: null };
      if (!set && existing.archivedAt === null) {
        return { kind: "ok", contactId: existing.id, diff: undefined };
      }
      const [row] = await tx
        .update(contacts)
        .set({ ...set, ...restore })
        .where(
          and(eq(contacts.id, existing.id), eq(contacts.bookId, book.id)),
        )
        .returning();
      // Diff the stored row so trigger-derived display strings are audited.
      return {
        kind: "ok",
        contactId: existing.id,
        diff: changedFields(before, rowToSnapshot(row)),
      };
    });
  } catch (err) {
    if (isUniqueViolation(err, "contacts_book_email_unique")) {
      return { ok: false, error: DUPLICATE_EMAIL };
    }
    logDbError("[rv] [approveMerge] failed", err);
    return { ok: false, error: GENERIC_ERROR };
  }
  if (outcome.kind === "not_found") return { ok: false, error: NOT_FOUND };
  if (outcome.kind === "invalid") return { ok: false, error: INVALID_PAYLOAD };
  if (outcome.kind === "no_match") return { ok: false, error: NO_MATCH };

  // No audit row for a no-op merge (nothing changed).
  const eventId = outcome.diff
    ? await recordContactEvent(
        { contactId: outcome.contactId, diff: outcome.diff },
        "submission",
      )
    : undefined;
  return { ok: true, contactId: outcome.contactId, eventId };
}

/** Reject a pending submission. No audit row — nothing changed. */
export async function rejectAs(claims: SessionClaims, id: string): Promise<ResolveResult> {
  let rejected: { id: string } | undefined;
  try {
    rejected = await withRls(claims, async (tx) => {
      const [book] = await tx
        .select({ id: books.id })
        .from(books)
        .where(bookAccessibleBy(claims.sub))
        .limit(1);
      if (!book) return undefined;
      const [row] = await tx
        .update(submissions)
        .set({ status: "rejected" })
        .where(
          and(
            eq(submissions.id, id),
            eq(submissions.bookId, book.id),
            eq(submissions.status, "pending"),
          ),
        )
        .returning({ id: submissions.id });
      return row;
    });
  } catch (err) {
    logDbError("[rv] [reject] failed", err);
    return { ok: false, error: GENERIC_ERROR };
  }
  if (!rejected) return { ok: false, error: NOT_FOUND };
  return { ok: true };
}
