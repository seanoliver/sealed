"use server";

import { revalidatePath } from "next/cache";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { withRls } from "@/lib/db";
import { contactInputToRow } from "@/lib/db/contact-row";
import { books, contacts } from "@/lib/db/schema";
import { logDbError } from "@/lib/log";
import { checkAddress, contactSchema, withoutSamePartnerEmail } from "@/lib/validation/contact";
import { bookAccessibleBy } from "@/lib/queries/books";

const importSchema = z
  .array(contactSchema.extend({ country: z.string().trim().min(1).max(120).optional() }))
  .max(1000);

/** `archivedMatches` rows share an email with an archived contact; they are not in `skipped`. */
export type ImportCounts = { imported: number; skipped: number; archivedMatches: number };
export type ImportResult = ImportCounts | { error: string };

export async function importContacts(rows: unknown): Promise<ImportResult> {
  const claims = await requireUser();

  // Defense in depth: the client parsed and validated already, but the rows
  // crossed the network — re-validate every row and the cap server-side.
  const parsed = importSchema.safeParse(rows);
  if (!parsed.success) return { error: "Invalid import data." };
  if (parsed.data.length === 0) return { imported: 0, skipped: 0, archivedMatches: 0 };
  const checked = parsed.data.map((row) => checkAddress(row));
  if (checked.some((row) => !row.ok)) return { error: "Invalid import data." };
  const valid = checked.flatMap((row) => (row.ok ? [row.data] : []));

  let result: ImportCounts | undefined;
  try {
    result = await withRls(claims, async (tx) => {
      // Resolve the book inside the RLS tx — never trust a client bookId.
      const [book] = await tx
        .select({ id: books.id })
        .from(books)
        .where(bookAccessibleBy(claims.sub))
        .limit(1);
      if (!book) return undefined;

      const held = await tx
        .select({
          email: contacts.email,
          personalEmail: contacts.personalEmail,
          partner: contacts.partnerPersonalEmail,
          archived: sql<boolean>`${contacts.archivedAt} is not null`,
        })
        .from(contacts)
        .where(eq(contacts.bookId, book.id));
      // An address an active contact also holds counts as theirs, not as an archived match.
      const archivedByAddress = new Map<string, boolean>();
      for (const row of held) {
        for (const address of [row.email, row.personalEmail, row.partner]) {
          if (!address) continue;
          const key = address.toLowerCase();
          archivedByAddress.set(key, row.archived && (archivedByAddress.get(key) ?? true));
        }
      }
      const holder = (d: (typeof valid)[number]) =>
        d.email ? archivedByAddress.get(d.email.toLowerCase()) : undefined;
      // Never auto-restored: the owner archived them on purpose, so they decide.
      const archivedMatches = valid.filter((d) => holder(d) === true).length;
      const fresh = valid.filter((d) => holder(d) === undefined);
      if (fresh.length === 0) {
        return { imported: 0, skipped: parsed.data.length - archivedMatches, archivedMatches };
      }

      const inserted = await tx
        .insert(contacts)
        .values(
          fresh.map((d) => ({
            bookId: book.id,
            ...contactInputToRow(withoutSamePartnerEmail(d)),
            legacyCountry: d.country_code ? null : (d.country ?? null),
          })),
        )
        // Targets the partial unique index contacts_book_email_unique
        // (book_id, email) WHERE email IS NOT NULL — the `where` here is the
        // index predicate, required for ON CONFLICT to match a partial index.
        // Rows whose email already exists in the book are skipped, not
        // errors. Rows WITHOUT an email never conflict (the partial index
        // excludes NULLs), so re-importing a file duplicates its email-less
        // rows. The preview flags those by name and the owner decides;
        // whatever lands here shows up as detected duplicates on Review.
        .onConflictDoNothing({
          target: [contacts.bookId, contacts.email],
          where: sql`email is not null`,
        })
        .returning({ id: contacts.id });

      return {
        imported: inserted.length,
        skipped: parsed.data.length - inserted.length - archivedMatches,
        archivedMatches,
      };
    });
  } catch (err) {
    logDbError("[im] [importContacts] bulk insert failed", err);
    return { error: "Something went wrong. Please try again." };
  }
  if (!result) return { error: "Set up your address book first." };

  // Audit decision: bulk import writes NO contact_events rows. Per-row audit
  // would mean an admin-connection loop over up to 1000 rows, and the schema
  // has no import-level event type; the uploaded CSV itself is the owner's
  // record of what came in. Documented deviation from the per-write audit
  // trail used by single-contact CRUD.

  revalidatePath("/dashboard");
  return result;
}
