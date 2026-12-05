"use server";

import { revalidatePath } from "next/cache";
import { bookAccessibleBy } from "@/lib/queries/books";
import { redirect } from "next/navigation";
import { and, count, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { withRls } from "@/lib/db";
import { contactDetailsToRow, householdToRow, legacyCountryAfter } from "@/lib/db/contact-row";
import { isUniqueViolation } from "@/lib/db/errors";
import { books, contacts } from "@/lib/db/schema";
import { logDbError } from "@/lib/log";
import { isUntouchedPrefill, type StoredNames } from "@/lib/names";
import {
  CONTACT_FIELDS,
  type ContactDetailsInput,
  type ContactFormValues,
} from "@/lib/validation/contact";
import {
  householdSchema,
  parseHouseholdForm,
  readHouseholdValues,
  type HouseholdFieldErrors,
  type HouseholdInput,
  type HouseholdValues,
} from "@/lib/validation/household";
import {
  changedFields,
  type ContactRow,
  createContactAs,
  DETAIL_FIELDS,
  type DetailField,
  duplicateEmailAfterRollback,
  GENERIC_ERROR,
  parseDetails,
  type ParsedDetails,
  patchContactAs,
  recordContactEvent,
  type Row,
  rowToSnapshot,
  storedNames,
  updatedAtText,
  invitesStillGoTo,
  personalEmailConflict,
  releaseSaveToken,
} from "./write";

export type ContactFormState = {
  error?: string;
  /** Set when an archived contact holds the email: where the owner can find and restore it. */
  archivedHref?: string;
  saved?: boolean;
  /**
   * Submitted values, echoed back on error. React 19 resets uncontrolled
   * inputs to their defaultValue after a form action completes — the form
   * uses these as defaults so a failed save doesn't wipe the user's input.
   */
  values?: ContactFormValues;
  household?: HouseholdValues;
  fieldErrors?: HouseholdFieldErrors;
};

export type DeleteContactState = { error?: string };

export type PatchContactResult = { error?: string; archivedHref?: string };

export type ArchiveContactsResult = { error?: string; changed?: number };

const uuidSchema = z.uuid();

const CHANGED_SINCE_OPENED = "This contact changed since you opened it. Reload to see the latest.";

function readSaveToken(formData: FormData): string | undefined {
  const token = String(formData.get("save_token") ?? "");
  return uuidSchema.safeParse(token).success ? token : undefined;
}

function readContactForm(formData: FormData): ContactFormValues {
  return Object.fromEntries(
    CONTACT_FIELDS.map((field) => [field, String(formData.get(field) ?? "")]),
  ) as ContactFormValues;
}

function inputToRow(details: ContactDetailsInput, household: HouseholdInput): Row {
  return { ...householdToRow(household), ...contactDetailsToRow(details) };
}

type ParsedContactForm =
  | { ok: true; details: ContactDetailsInput; household: HouseholdInput }
  | { ok: false; state: ContactFormState };

function detailsErrorState(
  details: Extract<ParsedDetails, { success: false }>,
): Pick<ContactFormState, "error" | "fieldErrors"> {
  return details.field
    ? { fieldErrors: { [details.field]: details.error } }
    : { error: details.error };
}

const PERSONAL_EMAIL_FIELDS = ["personal_email", "partner_personal_email"] as const;

const KEPT_WHEN_ABSENT = {
  partner_email: "partnerEmail",
  personal_email: "personalEmail",
  partner_personal_email: "partnerPersonalEmail",
  email_kind: "emailKind",
  partner_email_kind: "partnerEmailKind",
  address_line1: "addressLine1",
  address_line2: "addressLine2",
  district: "district",
  city: "city",
  state_region: "stateRegion",
  postal_code: "postalCode",
  country_code: "countryCode",
} as const;

/** A field the form didn't post (hidden for the contact's country) keeps its stored value. */
function withStoredAbsentFields(
  formData: FormData,
  values: ContactFormValues,
  existing: ContactRow,
): ContactFormValues {
  const kept = { ...values };
  for (const [field, column] of Object.entries(KEPT_WHEN_ABSENT) as [
    keyof typeof KEPT_WHEN_ABSENT,
    (typeof KEPT_WHEN_ABSENT)[keyof typeof KEPT_WHEN_ABSENT],
  ][]) {
    if (!formData.has(field)) kept[field] = existing[column] ?? "";
  }
  return kept;
}

function parseContactForm(
  formData: FormData,
  { values = readContactForm(formData), stored }: { values?: ContactFormValues; stored?: ContactRow } = {},
): ParsedContactForm {
  const household = parseHouseholdForm(formData);
  const details = parseDetails(values, { stored });
  if (household.ok && details.success) {
    return { ok: true, details: details.data, household: household.data };
  }
  const detailErrors = details.success ? {} : detailsErrorState(details);
  const fieldErrors = {
    ...(household.ok ? {} : household.fieldErrors),
    ...detailErrors.fieldErrors,
  };
  return {
    ok: false,
    state: {
      error: detailErrors.error ?? (household.ok ? undefined : household.error),
      fieldErrors: Object.keys(fieldErrors).length > 0 ? fieldErrors : undefined,
      values,
      household: household.values,
    },
  };
}

export async function createContact(
  _prevState: ContactFormState,
  formData: FormData,
): Promise<ContactFormState> {
  const claims = await requireUser();

  const parsed = parseContactForm(formData);
  if (!parsed.ok) return parsed.state;
  const echo = {
    values: readContactForm(formData),
    household: readHouseholdValues(formData),
  };
  const created = await createContactAs(
    claims,
    { details: parsed.details, household: parsed.household },
    { source: "owner" },
    { id: readSaveToken(formData) },
  );
  if (!created.ok) return { error: created.error, archivedHref: created.archivedHref, ...echo };
  const inserted = created.value;

  revalidatePath("/dashboard");
  revalidatePath(`/dashboard/contacts/${inserted.id}`);
  redirect(`/dashboard?added=${inserted.id}`);
}

export async function updateContact(
  _prevState: ContactFormState,
  formData: FormData,
): Promise<ContactFormState> {
  const claims = await requireUser();

  const echo = {
    values: readContactForm(formData),
    household: readHouseholdValues(formData),
  };
  const id = String(formData.get("id") ?? "");
  if (!uuidSchema.safeParse(id).success) {
    return { error: "Contact not found.", ...echo };
  }

  const version = String(formData.get("version") ?? "");
  const saveToken = readSaveToken(formData);
  let before: ContactRow | undefined;
  let row: Partial<Row> | undefined;
  let invalid: ContactFormState | undefined;
  try {
    before = await withRls(claims, async (tx) => {
      const [book] = await tx
        .select({ id: books.id })
        .from(books)
        .where(bookAccessibleBy(claims.sub))
        .limit(1);
      if (!book) return undefined;
      // Scoped by id AND bookId (RLS backstops the same predicate).
      const [locked] = await tx
        .select({ contact: contacts, version: updatedAtText })
        .from(contacts)
        .where(and(eq(contacts.id, id), eq(contacts.bookId, book.id)))
        .limit(1)
        .for("update");
      if (!locked) return undefined;
      const existing = locked.contact;
      const ownRetry = saveToken !== undefined && existing.lastSaveToken === saveToken;
      if (locked.version !== version && !ownRetry) {
        invalid = { error: CHANGED_SINCE_OPENED, ...echo };
        return existing;
      }
      const values = withStoredAbsentFields(formData, echo.values, existing);
      const keepNames = isUntouchedPrefill(
        storedNames(existing),
        readHouseholdValues(formData, { kidsLimit: Infinity }),
      );
      if (keepNames) {
        const details = parseDetails(values, { stored: existing });
        if (!details.success) {
          invalid = { ...detailsErrorState(details), ...echo };
          return existing;
        }
        row = contactDetailsToRow(details.data);
      } else {
        const parsed = parseContactForm(formData, { values, stored: existing });
        if (!parsed.ok) {
          invalid = parsed.state;
          return existing;
        }
        row = inputToRow(parsed.details, parsed.household);
      }
      row = { ...row, legacyCountry: legacyCountryAfter(existing, row.countryCode ?? null) };
      const after = rowToSnapshot({ ...existing, ...row });
      const stillGoes = invitesStillGoTo(rowToSnapshot(existing), after, {
        confirmed: PERSONAL_EMAIL_FIELDS.filter((field) => formData.has(`keep_${field}`)),
      });
      if (stillGoes) {
        invalid = { error: stillGoes, ...echo };
        return existing;
      }
      const diff = changedFields(rowToSnapshot(existing), after);
      if (diff) {
        const conflict = await personalEmailConflict(tx, {
          bookId: book.id,
          contactId: id,
          after: diff.after,
        });
        if (conflict) {
          invalid = { ...conflict, ...echo };
          return existing;
        }
        if (ownRetry) await releaseSaveToken(tx, id, book.id);
        await tx
          .update(contacts)
          .set({ ...row, lastSaveToken: saveToken ?? null })
          .where(and(eq(contacts.id, id), eq(contacts.bookId, book.id)));
      }
      return existing;
    });
  } catch (err) {
    if (isUniqueViolation(err, "contacts_book_email_unique")) {
      const conflict = await duplicateEmailAfterRollback(claims, echo.values.email.trim(), { contactId: id });
      return { ...conflict, ...echo };
    }
    logDbError("[ct] [updateContact] update failed", err);
    return { error: GENERIC_ERROR, ...echo };
  }
  if (!before) {
    return { error: "Contact not found.", ...echo };
  }
  if (invalid) return invalid;

  const diff = changedFields(rowToSnapshot(before), rowToSnapshot({ ...before, ...row }));
  if (diff) await recordContactEvent({ contactId: id, diff }, "owner");

  revalidatePath("/dashboard");
  revalidatePath(`/dashboard/contacts/${id}`);
  return { saved: true, ...echo };
}

// No name fields here: writing full_name alone clears the structured names.
const patchSchema = z.strictObject({
  values: z
    .strictObject(
      Object.fromEntries(
        DETAIL_FIELDS.map((field) => [field, z.string().optional()]),
      ) as Record<DetailField, z.ZodOptional<z.ZodString>>,
    )
    .optional(),
  household: householdSchema().optional(),
  namesBase: z.unknown().optional(),
});

export type ContactPatch = {
  values?: Partial<Record<DetailField, string>>;
  household?: z.input<ReturnType<typeof householdSchema>>;
  namesBase?: StoredNames;
};

export async function patchContact(
  id: string,
  patch: ContactPatch,
): Promise<PatchContactResult> {
  const claims = await requireUser();
  if (!uuidSchema.safeParse(id).success) return { error: "Contact not found." };
  const fields = patchSchema.safeParse(patch);
  if (!fields.success) return { error: "Invalid input" };

  const result = await patchContactAs(claims, id, fields.data, { source: "owner" });
  if (!result.ok) return { error: result.error, archivedHref: result.archivedHref };

  revalidatePath("/dashboard");
  revalidatePath(`/dashboard/contacts/${id}`);
  return {};
}

export async function deleteContact(
  _prevState: DeleteContactState,
  formData: FormData,
): Promise<DeleteContactState> {
  const claims = await requireUser();

  const id = String(formData.get("id") ?? "");
  if (!uuidSchema.safeParse(id).success) {
    return { error: "Contact not found." };
  }

  let deleted: { id: string } | undefined;
  try {
    deleted = await withRls(claims, async (tx) => {
      const [book] = await tx
        .select({ id: books.id })
        .from(books)
        .where(bookAccessibleBy(claims.sub))
        .limit(1);
      if (!book) return undefined;
      const [row] = await tx
        .delete(contacts)
        .where(and(eq(contacts.id, id), eq(contacts.bookId, book.id)))
        .returning({ id: contacts.id });
      return row;
    });
  } catch (err) {
    logDbError("[ct] [deleteContact] delete failed", err);
    return { error: "Something went wrong. Please try again." };
  }
  if (!deleted) {
    return { error: "Contact not found." };
  }

  // No audit row for deletes: contact_events.contact_id references
  // contacts(id) ON DELETE CASCADE, so a delete-audit row would either
  // violate the FK (inserted after) or be cascade-removed with the contact
  // (inserted before). The trail intentionally lives and dies with the
  // contact.

  revalidatePath("/dashboard");
  redirect("/dashboard");
}

const archiveIdsSchema = z.array(z.uuid()).min(1).max(1000);

async function setArchived(
  ids: string[],
  { archived }: { archived: boolean },
): Promise<ArchiveContactsResult> {
  const claims = await requireUser();
  const parsed = archiveIdsSchema.safeParse(ids);
  if (!parsed.success) return { error: "Contact not found." };
  const wanted = [...new Set(parsed.data)];

  let result: ArchiveContactsResult;
  try {
    result = await withRls(claims, async (tx) => {
      const [book] = await tx
        .select({ id: books.id })
        .from(books)
        .where(bookAccessibleBy(claims.sub))
        .limit(1);
      if (!book) return { error: "Contact not found." };
      const inBook = and(eq(contacts.bookId, book.id), inArray(contacts.id, wanted));
      // The state filter keeps the first archived_at when an id is archived again.
      const changed = await tx
        .update(contacts)
        .set({ archivedAt: archived ? new Date() : null })
        .where(
          and(inBook, archived ? isNull(contacts.archivedAt) : isNotNull(contacts.archivedAt)),
        )
        .returning({ id: contacts.id });
      if (changed.length > 0) return { changed: changed.length };
      // Zero changed is fine if the ids are in this book (already in that state), an error if not.
      const [found] = await tx.select({ n: count() }).from(contacts).where(inBook);
      return Number(found?.n ?? 0) > 0 ? { changed: 0 } : { error: "Contact not found." };
    });
  } catch (err) {
    logDbError(`[ar] [${archived ? "archiveContacts" : "unarchiveContacts"}] update failed`, err);
    return { error: "Something went wrong. Please try again." };
  }
  if (result.error) return result;

  revalidatePath("/dashboard");
  return result;
}

export async function archiveContacts(ids: string[]): Promise<ArchiveContactsResult> {
  return setArchived(ids, { archived: true });
}

export async function unarchiveContacts(ids: string[]): Promise<ArchiveContactsResult> {
  return setArchived(ids, { archived: false });
}
