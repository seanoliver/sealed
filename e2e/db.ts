import { createHash, randomBytes, randomUUID } from "node:crypto";
import postgres from "postgres";

/**
 * Direct Postgres access for the e2e suite (seeding + cleanup).
 *
 * Deliberately NOT `src/lib/db/admin`: that module imports `server-only`,
 * which throws outside a React Server Components bundle — the Playwright
 * runner is plain Node. This tiny client owns the tables (superuser DSN), so
 * everything here bypasses RLS by design; e2e seeds are trusted fixtures.
 */

const url = process.env.DATABASE_URL;
if (!url) {
  throw new Error(
    "DATABASE_URL is not set — playwright.config.ts loads it from .env.local",
  );
}

// idle_timeout releases connections between tests so a worker process never
// lingers on an open socket after its spec files finish.
const db = postgres(url, { prepare: false, max: 2, idle_timeout: 5 });

/**
 * Mirrors src/lib/tokens.ts (server-only, unimportable here — keep in sync):
 * 32 random bytes as 43-char unpadded base64url; only the sha256 is stored.
 */
export function generateToken(): { token: string; hash: Buffer } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: createHash("sha256").update(token).digest() };
}

/** Auth user id for an email signed up through the UI. */
export async function getUserIdByEmail(email: string): Promise<string> {
  const rows = await db`select id from auth.users where email = ${email}`;
  if (rows.length !== 1) {
    throw new Error(`expected 1 auth user for ${email}, found ${rows.length}`);
  }
  return rows[0].id as string;
}

export type EnabledFields = {
  partner_name: boolean;
  kids_names: boolean;
  birthday: boolean;
};

export async function seedBook(opts: {
  ownerId: string;
  slug: string;
  displayName?: string;
  enabledFields?: EnabledFields;
}): Promise<string> {
  const enabled: EnabledFields = opts.enabledFields ?? {
    partner_name: true,
    kids_names: true,
    birthday: true,
  };
  await db`
    update public.profiles
    set display_name = ${opts.displayName ?? "E2E Owner"}
    where id = ${opts.ownerId}`;
  const rows = await db`
    insert into public.books (owner_id, slug, enabled_fields)
    values (${opts.ownerId}, ${opts.slug}, ${db.json(enabled)})
    returning id`;
  return rows[0].id as string;
}

export async function seedOwnerBook(opts: {
  email: string;
  displayName: string;
  slug: string;
  enabledFields?: EnabledFields;
}): Promise<{ ownerId: string; bookId: string }> {
  const ownerId = randomUUID();
  await db`insert into auth.users (id, email) values (${ownerId}, ${opts.email})`;
  const bookId = await seedBook({
    ownerId,
    slug: opts.slug,
    displayName: opts.displayName,
    enabledFields: opts.enabledFields,
  });
  return { ownerId, bookId };
}

export async function seedContact(opts: {
  bookId: string;
  fullName: string;
  email?: string;
  partnerEmail?: string;
  partnerName?: string;
  kidsNames?: string;
  addressLine1?: string;
  addressLine2?: string;
  district?: string;
  city?: string;
  stateRegion?: string;
  postalCode?: string;
  country?: string;
  countryCode?: string;
  household?: {
    firstName: string;
    lastName: string;
    partnerFirstName?: string;
    partnerLastName?: string;
    kids?: { first: string; last?: string }[];
  };
}): Promise<string> {
  const h = opts.household;
  const rows = await db`
    insert into public.contacts
      (book_id, full_name, email, partner_email, partner_name, kids_names, address_line1,
       address_line2, district, city, state_region, postal_code, country, country_code,
       first_name, last_name, partner_first_name, partner_last_name, kids)
    values
      (${opts.bookId}, ${opts.fullName}, ${opts.email ?? null},
       ${opts.partnerEmail ?? null}, ${opts.partnerName ?? null}, ${opts.kidsNames ?? null},
       ${opts.addressLine1 ?? null}, ${opts.addressLine2 ?? null}, ${opts.district ?? null},
       ${opts.city ?? null}, ${opts.stateRegion ?? null}, ${opts.postalCode ?? null},
       ${opts.country ?? null}, ${opts.countryCode ?? null},
       ${h?.firstName ?? null}, ${h?.lastName ?? null},
       ${h?.partnerFirstName ?? null}, ${h?.partnerLastName ?? null},
       ${h?.kids ? db.json(h.kids) : null})
    returning id`;
  return rows[0].id as string;
}

export async function getContactRow(
  contactId: string,
): Promise<{ city: string | null; updatedAt: Date }> {
  const rows = await db`
    select city, updated_at from public.contacts where id = ${contactId}`;
  return { city: rows[0].city, updatedAt: rows[0].updated_at };
}

export async function getContactNamesByEmail(email: string): Promise<{
  fullName: string;
  partnerName: string | null;
  kidsNames: string | null;
  firstName: string | null;
  lastName: string | null;
  partnerFirstName: string | null;
  partnerLastName: string | null;
  kids: unknown;
}> {
  const rows = await db`
    select full_name, partner_name, kids_names, first_name, last_name,
           partner_first_name, partner_last_name, kids
    from public.contacts where email = ${email}`;
  if (rows.length !== 1) {
    throw new Error(`expected 1 contact for ${email}, found ${rows.length}`);
  }
  const r = rows[0];
  return {
    fullName: r.full_name,
    partnerName: r.partner_name,
    kidsNames: r.kids_names,
    firstName: r.first_name,
    lastName: r.last_name,
    partnerFirstName: r.partner_first_name,
    partnerLastName: r.partner_last_name,
    kids: r.kids,
  };
}

export async function getContactEventDiffs(contactId: string): Promise<unknown[]> {
  const rows = await db`
    select diff from public.contact_events
    where contact_id = ${contactId} order by created_at`;
  return rows.map((r) => r.diff);
}

export async function seedAgentToken(opts: { userId: string; name: string }): Promise<string> {
  const rows = await db`
    insert into public.agent_tokens (user_id, name, token_hash, scopes)
    values (${opts.userId}, ${opts.name}, ${generateToken().hash}, ${["read", "write"]})
    returning id`;
  return rows[0].id as string;
}

export async function seedContactEvent(opts: {
  contactId: string;
  source: "owner" | "token" | "submission" | "agent";
  diff: unknown;
  recipient?: "primary" | "partner";
  agentTokenId?: string;
  minutesAgo?: number;
}): Promise<void> {
  await db`
    insert into public.contact_events (contact_id, source, recipient, agent_token_id, diff, created_at)
    values (${opts.contactId}, ${opts.source}, ${opts.recipient ?? null}, ${opts.agentTokenId ?? null},
            ${db.json(opts.diff as never)}, now() - make_interval(mins => ${opts.minutesAgo ?? 0}))`;
}

/** The contact as apply_token_reply snapshots it: the row minus timestamps. */
export async function getContactSnapshot(contactId: string): Promise<Record<string, unknown>> {
  const rows = await db`
    select to_jsonb(c) - 'created_at' - 'updated_at' as snap
    from public.contacts c where c.id = ${contactId}`;
  return rows[0].snap as Record<string, unknown>;
}

export async function setContactEmailFields(
  contactId: string,
  fields: { email_kind?: "personal" | "work"; personal_email?: string },
): Promise<void> {
  await db`update public.contacts set ${db(fields)} where id = ${contactId}`;
}

export async function getEmailColumns(contactId: string) {
  const [row] = await db`
    select email::text, partner_email::text, personal_email::text,
           partner_personal_email::text, email_kind
    from public.contacts where id = ${contactId}`;
  return row;
}

export async function setContactKidsByEmail(
  email: string,
  kids: { first: string; last?: string }[],
): Promise<void> {
  await db`update public.contacts set kids = ${db.json(kids)} where email = ${email}`;
}

export async function deleteContact(contactId: string): Promise<void> {
  await db`delete from public.contacts where id = ${contactId}`;
}

export async function setContactCity(
  contactId: string,
  city: string,
): Promise<void> {
  await db`update public.contacts set city = ${city} where id = ${contactId}`;
}

/** Mint a live update token for a contact and return the RAW token (URL part). */
export async function seedUpdateToken(
  contactId: string,
  { recipient = "primary" }: { recipient?: "primary" | "partner" } = {},
): Promise<string> {
  const { token, hash } = generateToken();
  await db`
    insert into public.update_tokens (contact_id, recipient, token_hash, expires_at)
    values (${contactId}, ${recipient}, ${hash}, now() + interval '30 days')`;
  return token;
}

/** A token the recipient already used, whose window has since closed. */
export async function seedSpentExpiredToken(contactId: string): Promise<string> {
  const { token, hash } = generateToken();
  await db`
    insert into public.update_tokens (contact_id, token_hash, created_at, expires_at, used_at)
    values (${contactId}, ${hash}, now() - interval '40 days', now() - interval '10 days',
            now() - interval '20 days')`;
  return token;
}

/** An email_sends row in its insert-time state ('sent'), as requestAddresses writes it. */
export async function seedEmailSend(opts: {
  contactId: string;
  bookId: string;
  resendId: string | null;
  status?: "sent" | "delivered" | "failed" | "unconfirmed" | "bounced";
  failureReason?: "rejected" | "quota" | "error";
  recipient?: "primary" | "partner";
}): Promise<void> {
  await db`
    insert into public.email_sends
      (contact_id, book_id, resend_id, status, failure_reason, recipient)
    values (${opts.contactId}, ${opts.bookId}, ${opts.resendId}, ${opts.status ?? "sent"},
            ${opts.failureReason ?? null}, ${opts.recipient ?? "primary"})`;
}

export async function seedPendingReply(opts: {
  bookId: string;
  contactId: string;
  payload: Record<string, unknown>;
  savedBy: "primary" | "partner";
}): Promise<string> {
  await db`
    insert into public.contact_events (contact_id, source, recipient, diff)
    values (${opts.contactId}, 'token', ${opts.savedBy}, '{}')`;
  const rows = await db`
    insert into public.submissions
      (book_id, payload, matched_contact_id, source, recipient, saved_by)
    values (${opts.bookId}, ${db.json(opts.payload as never)}, ${opts.contactId}, 'token',
            ${opts.savedBy === "primary" ? "partner" : "primary"}, ${opts.savedBy})
    returning id`;
  return rows[0].id as string;
}

export async function seedPermalinkSubmission(opts: {
  bookId: string;
  payload: Record<string, unknown>;
}): Promise<string> {
  const rows = await db`
    insert into public.submissions (book_id, payload)
    values (${opts.bookId}, ${db.json(opts.payload as never)})
    returning id`;
  return rows[0].id as string;
}

export async function rejectPendingSubmissions(bookId: string): Promise<void> {
  await db`update public.submissions set status = 'rejected' where book_id = ${bookId} and status = 'pending'`;
}

export async function getSubmissionStatus(id: string): Promise<string> {
  const rows = await db`select status from public.submissions where id = ${id}`;
  return rows[0].status as string;
}

export async function getContactEmails(
  contactId: string,
): Promise<{ email: string | null; partnerEmail: string | null; addressLine2: string | null }> {
  const rows = await db`
    select email, partner_email, address_line2 from public.contacts where id = ${contactId}`;
  return {
    email: rows[0].email,
    partnerEmail: rows[0].partner_email,
    addressLine2: rows[0].address_line2,
  };
}

/**
 * Delete a test user by email. auth.users cascades to profiles → books →
 * contacts → submissions/update_tokens/email_sends/contact_events, so one
 * delete removes everything a spec created.
 */
export async function cleanupUser(email: string): Promise<void> {
  await db`delete from auth.users where email = ${email}`;
  await db`delete from private.waitlist where email = ${email.toLowerCase()}`;
}

export async function approveEmail(email: string): Promise<void> {
  await db`select private.approve_waitlist_email(${email})`;
}

export async function seedPendingWaitlist(email: string): Promise<void> {
  await db`
    insert into private.waitlist (email, source)
    values (${email.toLowerCase()}, 'email')
    on conflict (email) do nothing`;
}

export async function seedApprovedWaitlist(
  email: string,
  opts: { invited: boolean },
): Promise<void> {
  await seedPendingWaitlist(email);
  await approveEmail(email);
  if (opts.invited) {
    await db`select private.mark_waitlist_invitation_sent(${email})`;
  }
}

export async function getWaitlistRow(
  email: string,
): Promise<{ status: string; source: string; invited: boolean } | null> {
  const rows = await db`
    select status, source, invitation_sent_at is not null as invited
    from private.waitlist where email = ${email.toLowerCase()}`;
  return (rows[0] as { status: string; source: string; invited: boolean }) ?? null;
}

export async function authUserExists(email: string): Promise<boolean> {
  const rows = await db`select 1 from auth.users where email = ${email.toLowerCase()}`;
  return rows.length > 0;
}

/**
 * Reset the app's fixed-window rate limits (token/permalink views + submits
 * share the runner's single IP). Keeps back-to-back suite runs from eating
 * a prior run's budget — e.g. permalink submits are capped at 5/hour/IP.
 */
export async function clearRateLimits(): Promise<void> {
  await db`delete from private.rate_limits`;
}

/** The suite shares one IP, and the entry form allows only 5 requests an hour per IP. */
export async function clearRequestAccessLimits(): Promise<void> {
  await db`delete from private.rate_limits where key like 'request-access%'`;
}

export async function countSends(
  contactId: string,
  recipient: "primary" | "partner",
): Promise<number> {
  const rows = await db`
    select count(*)::int as count from public.email_sends
    where contact_id = ${contactId} and recipient = ${recipient}`;
  return rows[0].count as number;
}

export async function isTokenLive(token: string): Promise<boolean> {
  const rows = await db`
    select 1 from public.update_tokens
    where token_hash = ${generateHash(token)} and used_at is null`;
  return rows.length === 1;
}

function generateHash(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

export async function setContactAddressLine2(contactId: string, line2: string): Promise<void> {
  await db`update public.contacts set address_line2 = ${line2} where id = ${contactId}`;
}

export async function getContactPostalCode(contactId: string): Promise<string | null> {
  const rows = await db`select postal_code from public.contacts where id = ${contactId}`;
  return rows[0].postal_code;
}

export async function getContactCity(contactId: string): Promise<string | null> {
  const rows = await db`select city from public.contacts where id = ${contactId}`;
  return rows[0].city;
}

export async function contactExists(contactId: string): Promise<boolean> {
  const rows = await db`select 1 from public.contacts where id = ${contactId}`;
  return rows.length > 0;
}

export type ContactAddress = {
  address_line1: string | null;
  address_line2: string | null;
  district: string | null;
  city: string | null;
  state_region: string | null;
  postal_code: string | null;
  country_code: string | null;
  country: string | null;
};

export async function getContactAddress(contactId: string): Promise<ContactAddress> {
  const rows = await db<ContactAddress[]>`
    select address_line1, address_line2, district, city, state_region, postal_code,
           country_code, country
    from public.contacts where id = ${contactId}`;
  return rows[0];
}

export async function getSenderCountry(bookId: string): Promise<string> {
  const rows = await db`select sender_country from public.books where id = ${bookId}`;
  return rows[0].sender_country;
}

export async function getContactByFirstName(bookId: string, firstName: string) {
  const [row] = await db`
    select full_name, partner_name, kids_names, partner_email::text, birthday::text,
           notes, country_code
    from public.contacts where book_id = ${bookId} and first_name = ${firstName}`;
  return row;
}

export async function countContactsByFirstName(bookId: string, firstName: string): Promise<number> {
  const [row] = await db`
    select count(*)::int as n from public.contacts where book_id = ${bookId} and first_name = ${firstName}`;
  return row.n as number;
}

export async function setContactArchived(contactId: string, archived: boolean): Promise<void> {
  await db`
    update public.contacts set archived_at = ${archived ? db`now()` : null}
    where id = ${contactId}`;
}

export async function isContactArchived(contactId: string): Promise<boolean> {
  const rows = await db`select archived_at from public.contacts where id = ${contactId}`;
  return rows[0].archived_at !== null;
}
