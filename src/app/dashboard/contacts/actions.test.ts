import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { dbAdmin } from "@/lib/db/admin";
import { contactEvents, contacts } from "@/lib/db/schema";
import { SAME_PARTNER_EMAIL } from "@/lib/validation/contact";
import { mintAgentToken } from "@/lib/agent/tokens";
import { listArchivedContacts, listContacts } from "@/lib/queries/contacts";
import { listDetectedDuplicates } from "@/lib/queries/duplicates";
import {
  archiveContacts,
  createContact,
  patchContact,
  unarchiveContacts,
  updateContact,
} from "./actions";
import {
  ARCHIVED_DUPLICATE_EMAIL,
  CHANGED_SINCE_ADDED,
  DUPLICATE_EMAIL,
  GENERIC_ERROR,
  patchContactAs,
} from "./write";

vi.mock("@/lib/auth", () => ({ requireUser: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

const U = "00000000-0000-4000-8000-0000000c5001";
const B = "10000000-0000-4000-8000-0000000c5001";
const C = "20000000-0000-4000-8000-0000000c5001";

const stored = async () =>
  (await dbAdmin.select().from(contacts).where(eq(contacts.id, C)))[0];

const version = async () =>
  (
    await dbAdmin
      .select({ version: sql<string>`${contacts.updatedAt}::text` })
      .from(contacts)
      .where(eq(contacts.id, C))
  )[0].version;

async function editForm(fields: Record<string, string>) {
  const form = new FormData();
  for (const [key, value] of Object.entries({
    id: C,
    version: await version(),
    first_name: "Ana",
    last_name: "Reyes",
    email: "ana@ce.test",
    ...fields,
  })) {
    form.set(key, value);
  }
  return form;
}

describe("owner edits of the partner's email", () => {
  beforeEach(async () => {
    vi.mocked(requireUser).mockResolvedValue({ sub: U });
    await dbAdmin.execute(sql`delete from public.books where id = ${B}`);
    await dbAdmin.execute(sql`
      insert into auth.users (id, email) values (${U}, 'ce-owner@test.dev')
      on conflict (id) do nothing`);
    await dbAdmin.execute(sql`insert into public.books (id, owner_id, slug) values (${B}, ${U}, 'ce-test-book')`);
    await dbAdmin.execute(sql`
      insert into public.contacts (id, book_id, full_name, first_name, last_name, email, partner_email)
      values (${C}, ${B}, 'Ana Reyes', 'Ana', 'Reyes', 'ana@ce.test', 'mark@ce.test')`);
  });

  afterAll(async () => {
    await dbAdmin.execute(sql`delete from public.books where id = ${B}`);
    await dbAdmin.execute(sql`delete from public.agent_tokens where user_id = ${U}`);
  });

  it("patches the partner's email", async () => {
    await expect(
      patchContact(C, { values: { partner_email: "mark@new.test" } }),
    ).resolves.toEqual({});
    expect((await stored()).partnerEmail).toBe("mark@new.test");
  });

  it("refuses a partner email that repeats the email, ignoring case", async () => {
    await expect(
      patchContact(C, { values: { partner_email: "ANA@ce.test" } }),
    ).resolves.toEqual({ error: SAME_PARTNER_EMAIL });
    await expect(
      patchContact(C, { values: { email: "MARK@ce.test" } }),
    ).resolves.toEqual({ error: SAME_PARTNER_EMAIL });
    expect(await stored()).toMatchObject({ email: "ana@ce.test", partnerEmail: "mark@ce.test" });
  });

  it("validates the partner's email like the email", async () => {
    await expect(
      patchContact(C, { values: { partner_email: "not-an-email" } }),
    ).resolves.toHaveProperty("error");
  });

  describe("personal emails", () => {
    const OTHER = "20000000-0000-4000-8000-0000000c5002";

    beforeEach(async () => {
      await dbAdmin.execute(sql`
        insert into public.contacts (id, book_id, full_name, email, personal_email)
        values (${OTHER}, ${B}, 'Cal Ortiz', 'cal@ce.test', 'cal@home.test')`);
    });

    it("saves a personal email without touching the email", async () => {
      await expect(
        patchContact(C, { values: { personal_email: "ana@home.test" } }),
      ).resolves.toEqual({});
      expect(await stored()).toMatchObject({ email: "ana@ce.test", personalEmail: "ana@home.test" });
    });

    it.each(["cal@ce.test", "CAL@home.test"])(
      "refuses a personal email another contact uses: %s",
      async (address) => {
        await expect(
          patchContact(C, { values: { personal_email: address } }),
        ).resolves.toEqual({ error: expect.stringContaining(DUPLICATE_EMAIL) });
        expect((await stored()).personalEmail).toBeNull();
      },
    );

    it("keeps a stored personal email and override when the form doesn't post them", async () => {
      await dbAdmin
        .update(contacts)
        .set({ personalEmail: "ana@home.test", emailKind: "work" })
        .where(eq(contacts.id, C));
      await expect(updateContact({}, await editForm({ city: "Oslo" }))).resolves.toMatchObject({
        saved: true,
      });
      expect(await stored()).toMatchObject({ personalEmail: "ana@home.test", emailKind: "work" });
    });

    it("saves the owner's override", async () => {
      await expect(patchContact(C, { values: { email_kind: "personal" } })).resolves.toEqual({});
      expect((await stored()).emailKind).toBe("personal");
      await expect(patchContact(C, { values: { email_kind: "nonsense" } })).resolves.toHaveProperty(
        "error",
      );
    });

    it("refuses the partner's personal email another contact uses", async () => {
      await dbAdmin.execute(sql`
        update public.contacts set partner_personal_email = 'cal.partner@home.test' where id = ${OTHER}`);
      await expect(
        patchContact(C, { values: { personal_email: "cal.partner@home.test" } }),
      ).resolves.toEqual({ error: expect.stringContaining(DUPLICATE_EMAIL) });
    });

    describe("clearing an email while a personal address stays", () => {
      beforeEach(async () => {
        await dbAdmin.update(contacts).set({ personalEmail: "ana@home.test" }).where(eq(contacts.id, C));
      });

      it("refuses, naming the address", async () => {
        await expect(patchContact(C, { values: { email: "" } })).resolves.toEqual({
          error: expect.stringContaining("Invites would still go to ana@home.test"),
        });
        await expect(updateContact({}, await editForm({ email: "" }))).resolves.toMatchObject({
          error: expect.stringContaining("Invites would still go to ana@home.test"),
        });
        expect((await stored()).email).toBe("ana@ce.test");
      });

      it("saves once the owner confirms on the form", async () => {
        await expect(
          updateContact({}, await editForm({ email: "", keep_personal_email: "on" })),
        ).resolves.toMatchObject({ saved: true });
        expect(await stored()).toMatchObject({ email: null, personalEmail: "ana@home.test" });
      });

      it("saves when both are cleared", async () => {
        await expect(
          patchContact(C, { values: { email: "", personal_email: "" } }),
        ).resolves.toEqual({});
        expect(await stored()).toMatchObject({ email: null, personalEmail: null });
      });

      it("says nothing when the email is only changed", async () => {
        await expect(patchContact(C, { values: { email: "ana.new@ce.test" } })).resolves.toEqual({});
      });
    });

    it("refuses a duplicate on a new contact", async () => {
      const form = await editForm({ email: "new@ce.test", personal_email: "CAL@home.test" });
      form.delete("id");
      form.delete("version");
      await expect(createContact({}, form)).resolves.toMatchObject({
        error: expect.stringContaining(DUPLICATE_EMAIL),
      });
      const rows = await dbAdmin.select().from(contacts).where(eq(contacts.email, "new@ce.test"));
      expect(rows).toEqual([]);
    });

    describe("when the contact holding the email is archived", () => {
      const archivedHref = "/dashboard?view=archived&q=Cal%20Ortiz";

      beforeEach(async () => {
        await dbAdmin.execute(sql`update public.contacts set archived_at = now() where id = ${OTHER}`);
      });

      it("says so on a new contact and links to the archived one", async () => {
        const form = await editForm({ email: "CAL@ce.test" });
        form.delete("id");
        form.delete("version");
        await expect(createContact({}, form)).resolves.toMatchObject({
          error: ARCHIVED_DUPLICATE_EMAIL,
          archivedHref,
        });
      });

      it("says so on an edit, from the sheet and from the form", async () => {
        await expect(patchContact(C, { values: { email: "cal@ce.test" } })).resolves.toEqual({
          error: ARCHIVED_DUPLICATE_EMAIL,
          archivedHref,
        });
        await expect(
          updateContact({}, await editForm({ personal_email: "cal@home.test" })),
        ).resolves.toMatchObject({
          error: `${ARCHIVED_DUPLICATE_EMAIL} (personal email).`,
          archivedHref,
        });
        expect(await stored()).toMatchObject({ email: "ana@ce.test", personalEmail: null });
      });

      it("says so when the form's primary email hits the unique index", async () => {
        await expect(updateContact({}, await editForm({ email: "CAL@ce.test" }))).resolves.toMatchObject({
          error: ARCHIVED_DUPLICATE_EMAIL,
          archivedHref,
        });
        expect((await stored()).email).toBe("ana@ce.test");
      });

      it("keeps the plain wording when an active contact holds it too", async () => {
        await dbAdmin.execute(sql`
          insert into public.contacts (book_id, full_name, personal_email)
          values (${B}, 'Active Cal', 'cal@ce.test')`);
        const result = await patchContact(C, { values: { personal_email: "cal@ce.test" } });
        expect(result.error).toContain(DUPLICATE_EMAIL);
        expect(result.archivedHref).toBeUndefined();
      });
    });

    it("refuses a duplicate from the contact form too", async () => {
      await expect(
        updateContact({}, await editForm({ personal_email: "cal@ce.test" })),
      ).resolves.toMatchObject({ error: expect.stringContaining(DUPLICATE_EMAIL) });
      expect((await stored()).personalEmail).toBeNull();
    });

    it("holds an agent's partner personal email change for the owner", async () => {
      const { summary } = await mintAgentToken(U, { name: "ce partner", scopes: ["write"] });
      const result = await patchContactAs(
        { sub: U },
        C,
        { values: { partner_personal_email: "mark@home.test" } },
        { source: "agent", tokenId: summary.id },
        { holdEmails: true },
      );
      expect(result).toMatchObject({
        ok: true,
        value: { emailRequest: { changes: { partner_personal_email: [null, "mark@home.test"] } } },
      });
      expect((await stored()).partnerPersonalEmail).toBeNull();
    });

    it("holds an agent's personal email change for the owner", async () => {
      const { summary } = await mintAgentToken(U, { name: "ce personal", scopes: ["write"] });
      const result = await patchContactAs(
        { sub: U },
        C,
        { values: { personal_email: "ana@home.test" } },
        { source: "agent", tokenId: summary.id },
        { holdEmails: true },
      );
      expect(result).toMatchObject({
        ok: true,
        value: { emailRequest: { changes: { personal_email: [null, "ana@home.test"] } } },
      });
      expect((await stored()).personalEmail).toBeNull();
    });
  });

  it("refuses a form opened before an agent's edit, keeping the agent's value", async () => {
    const stale = await editForm({ city: "Oslo" });
    const { summary } = await mintAgentToken(U, { name: "ce agent", scopes: ["write"] });
    const agentEdit = await patchContactAs(
      { sub: U },
      C,
      { values: { city: "Bergen" } },
      { source: "agent", tokenId: summary.id },
    );
    expect(agentEdit.ok).toBe(true);
    await expect(updateContact({}, stale)).resolves.toMatchObject({
      error: "This contact changed since you opened it. Reload to see the latest.",
    });
    expect((await stored()).city).toBe("Bergen");
  });

  it("doesn't write a save that changes nothing on a contact whose country text became a code", async () => {
    await dbAdmin.execute(sql`update public.contacts set country = 'USA' where id = ${C}`);
    expect(await stored()).toMatchObject({ countryCode: "US", legacyCountry: null });
    const before = await version();
    const events = async () =>
      (await dbAdmin.execute(sql`select count(*)::int as n from public.contact_events where contact_id = ${C}`)).rows[0].n;
    const eventsBefore = await events();
    await expect(updateContact({}, await editForm({ country_code: "US" }))).resolves.toMatchObject({ saved: true });
    expect(await version()).toBe(before);
    expect(await events()).toBe(eventsBefore);
  });

  it("doesn't write a save that changes nothing", async () => {
    const before = await version();
    await expect(updateContact({}, await editForm({}))).resolves.toMatchObject({ saved: true });
    expect(await version()).toBe(before);
  });

  it("clears old country text when the form clears the country, and keeps fields it doesn't post", async () => {
    await dbAdmin.execute(sql`
      update public.contacts set country = 'USA', country_code = 'US', state_region = 'Avon', city = 'Bath'
      where id = ${C}`);
    const form = await editForm({ country_code: "", city: "Bath" });
    expect(await updateContact({}, form)).toMatchObject({ saved: true });
    expect(await stored()).toMatchObject({ countryCode: null, legacyCountry: null, stateRegion: "Avon" });
  });

  it("keeps unrecognized country text while the country stays blank", async () => {
    await dbAdmin.execute(sql`update public.contacts set country = 'Atlantis', country_code = null where id = ${C}`);
    expect(await updateContact({}, await editForm({ country_code: "", city: "Port Royal" }))).toMatchObject({
      saved: true,
    });
    expect(await stored()).toMatchObject({ countryCode: null, legacyCountry: "Atlantis", city: "Port Royal" });
  });

  it("re-checks a stored postcode only once it changes, comparing it as saved", async () => {
    await dbAdmin.execute(sql`update public.contacts set postal_code = 'nope', country_code = 'GB' where id = ${C}`);
    expect(await updateContact({}, await editForm({ country_code: "GB", postal_code: "NOPE" }))).toMatchObject({
      saved: true,
    });
    expect(await updateContact({}, await editForm({ country_code: "GB", postal_code: "BS6" }))).toMatchObject({
      fieldErrors: { postal_code: "A UK postcode looks like EC1Y 8SY." },
    });
  });

  it("keeps the stored partner email when the edit form doesn't post one", async () => {
    await expect(updateContact({}, await editForm({ city: "Oslo" }))).resolves.toMatchObject({
      saved: true,
    });
    expect(await stored()).toMatchObject({ city: "Oslo", partnerEmail: "mark@ce.test" });
  });

  it("saves or clears the partner email when the form posts one", async () => {
    await updateContact({}, await editForm({ partner_email: "mark@new.test" }));
    expect((await stored()).partnerEmail).toBe("mark@new.test");
    await updateContact({}, await editForm({ partner_email: "" }));
    expect((await stored()).partnerEmail).toBeNull();
  });

  it("refuses a posted partner email that repeats the email, on that field", async () => {
    const state = await updateContact({}, await editForm({ partner_email: "Ana@ce.test" }));
    expect(state).toMatchObject({ fieldErrors: { partner_email: SAME_PARTNER_EMAIL } });
    expect(state.error).toBeUndefined();
    expect((await stored()).partnerEmail).toBe("mark@ce.test");
  });

  it("shows an invalid partner email on that field", async () => {
    await expect(
      updateContact({}, await editForm({ partner_email: "not-an-email" })),
    ).resolves.toMatchObject({ fieldErrors: { partner_email: "Invalid email address" } });
  });

  it("saves the partner email on a new contact", async () => {
    const form = await editForm({ email: "bo@ce.test", partner_email: "cy@ce.test" });
    form.delete("id");
    form.set("first_name", "Bo");
    await createContact({}, form);
    const [row] = await dbAdmin
      .select({ partnerEmail: contacts.partnerEmail })
      .from(contacts)
      .where(eq(contacts.email, "bo@ce.test"));
    expect(row?.partnerEmail).toBe("cy@ce.test");
  });

  it("refuses a new contact whose partner email repeats the email, on that field", async () => {
    const form = await editForm({ email: "di@ce.test", partner_email: "DI@ce.test" });
    form.delete("id");
    await expect(createContact({}, form)).resolves.toMatchObject({
      fieldErrors: { partner_email: SAME_PARTNER_EMAIL },
    });
  });
});

describe("retrying a save whose response was lost", () => {
  const U2 = "00000000-0000-4000-8000-0000000c5002";
  const B2 = "10000000-0000-4000-8000-0000000c5002";
  const OTHER = "20000000-0000-4000-8000-0000000c5009";
  const TOKEN = "30000000-0000-4000-8000-0000000c5001";

  beforeEach(async () => {
    vi.mocked(requireUser).mockResolvedValue({ sub: U });
    await dbAdmin.execute(sql`delete from public.books where id in (${B}, ${B2})`);
    await dbAdmin.execute(sql`
      insert into auth.users (id, email) values (${U}, 'ce-owner@test.dev'), (${U2}, 'ce-other@test.dev')
      on conflict (id) do nothing`);
    await dbAdmin.execute(sql`insert into public.books (id, owner_id, slug) values (${B}, ${U}, 'ce-test-book')`);
    await dbAdmin.execute(sql`insert into public.books (id, owner_id, slug) values (${B2}, ${U2}, 'ce-other-book')`);
    await dbAdmin.execute(sql`
      insert into public.contacts (id, book_id, full_name, first_name, last_name, email)
      values (${C}, ${B}, 'Ana Reyes', 'Ana', 'Reyes', 'ana@ce.test'),
             (${OTHER}, ${B2}, 'Zed Quinn', 'Zed', 'Quinn', null)`);
  });

  afterAll(async () => {
    await dbAdmin.execute(sql`delete from public.books where id in (${B}, ${B2})`);
  });

  async function newForm(fields: Record<string, string>) {
    const form = await editForm({ email: "", ...fields });
    form.delete("id");
    form.delete("version");
    return form;
  }

  const byId = async (id: string) => (await dbAdmin.select().from(contacts).where(eq(contacts.id, id)))[0];

  it("adds once, then applies the retry's newer values to that contact", async () => {
    await createContact({}, await newForm({ first_name: "Wren", save_token: TOKEN }));
    await createContact({}, await newForm({ first_name: "Wren", last_name: "Hale", save_token: TOKEN }));
    const rows = await dbAdmin.select().from(contacts).where(eq(contacts.firstName, "Wren"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: TOKEN, lastName: "Hale" });
  });

  it("refuses to overwrite an added contact that changed somewhere else since", async () => {
    await createContact({}, await newForm({ first_name: "Wren", save_token: TOKEN }));
    await dbAdmin.update(contacts).set({ city: "Oslo" }).where(eq(contacts.id, TOKEN));
    await expect(
      createContact({}, await newForm({ first_name: "Wren", last_name: "Hale", save_token: TOKEN })),
    ).resolves.toMatchObject({ error: CHANGED_SINCE_ADDED });
    expect((await byId(TOKEN)).lastName).toBe("Reyes");
  });

  it("ignores a save token that isn't a uuid", async () => {
    await createContact({}, await newForm({ first_name: "Wren", save_token: "not-a-uuid" }));
    const [row] = await dbAdmin.select().from(contacts).where(eq(contacts.firstName, "Wren"));
    expect(row.id).not.toBe("not-a-uuid");
    expect(row.lastSaveToken).toBeNull();
  });

  it("can't reach a contact in another book through the save token", async () => {
    await expect(
      createContact({}, await newForm({ first_name: "Wren", save_token: OTHER })),
    ).resolves.toMatchObject({ error: GENERIC_ERROR });
    expect(await byId(OTHER)).toMatchObject({ bookId: B2, firstName: "Zed" });
  });

  it("accepts a stale version when the last write was this save's own", async () => {
    const first = await editForm({ notes: "first", save_token: TOKEN });
    await updateContact({}, first);
    const retry = await editForm({ notes: "first, then more", save_token: TOKEN });
    retry.set("version", first.get("version") as string);
    await expect(updateContact({}, retry)).resolves.toMatchObject({ saved: true });
    expect((await stored()).notes).toBe("first, then more");
  });

  it("accepts a third attempt after two lost responses with edits in between", async () => {
    const first = await editForm({ notes: "one", save_token: TOKEN });
    const opened = first.get("version") as string;
    await updateContact({}, first);
    for (const notes of ["one, two", "one, two, three"]) {
      const retry = await editForm({ notes, save_token: TOKEN });
      retry.set("version", opened);
      await expect(updateContact({}, retry)).resolves.toMatchObject({ saved: true });
    }
    expect((await stored()).notes).toBe("one, two, three");
  });

  it("applies a third add attempt after two lost responses with edits in between", async () => {
    await createContact({}, await newForm({ first_name: "Wren", save_token: TOKEN }));
    await createContact({}, await newForm({ first_name: "Wren", last_name: "Hale", save_token: TOKEN }));
    await createContact({}, await newForm({ first_name: "Wren", last_name: "Hale", notes: "third", save_token: TOKEN }));
    expect(await byId(TOKEN)).toMatchObject({ lastName: "Hale", notes: "third" });
  });

  it("refuses a retried add whose newer personal email another contact already has", async () => {
    await dbAdmin.update(contacts).set({ personalEmail: "ana@home.test" }).where(eq(contacts.id, C));
    await createContact({}, await newForm({ first_name: "Wren", save_token: TOKEN }));
    const retried = await createContact(
      {},
      await newForm({ first_name: "Wren", personal_email: "ana@home.test", save_token: TOKEN }),
    );
    expect(retried.error).toContain(DUPLICATE_EMAIL);
    expect((await byId(TOKEN)).personalEmail).toBeNull();
  });

  it("records the retried add's newer values in the contact's history, and nothing for an identical retry", async () => {
    await createContact({}, await newForm({ first_name: "Wren", save_token: TOKEN }));
    const events = async () => dbAdmin.select().from(contactEvents).where(eq(contactEvents.contactId, TOKEN));
    expect(await events()).toHaveLength(1);
    await createContact({}, await newForm({ first_name: "Wren", save_token: TOKEN }));
    expect(await events()).toHaveLength(1);
    await createContact({}, await newForm({ first_name: "Wren", last_name: "Hale", save_token: TOKEN }));
    const after = await events();
    expect(after).toHaveLength(2);
    expect(JSON.stringify(after.map((event) => event.diff))).toContain("Hale");
  });

  it("still refuses a stale version when someone else wrote in between", async () => {
    const first = await editForm({ notes: "first", save_token: TOKEN });
    await updateContact({}, first);
    await dbAdmin.update(contacts).set({ city: "Oslo" }).where(eq(contacts.id, C));
    const retry = await editForm({ notes: "first, then more", save_token: TOKEN });
    retry.set("version", first.get("version") as string);
    await expect(updateContact({}, retry)).resolves.toMatchObject({
      error: "This contact changed since you opened it. Reload to see the latest.",
    });
    expect((await stored()).city).toBe("Oslo");
  });
});

const AR_U = "00000000-0000-4000-8000-0000000a7c01";
const AR_MEMBER = "00000000-0000-4000-8000-0000000a7c02";
const AR_OTHER = "00000000-0000-4000-8000-0000000a7c03";
const AR_B = "10000000-0000-4000-8000-0000000a7c01";
const AR_B_OTHER = "10000000-0000-4000-8000-0000000a7c02";
const AR_THEO = "20000000-0000-4000-8000-0000000a7c01";
const AR_NINA = "20000000-0000-4000-8000-0000000a7c02";
const AR_ANA = "20000000-0000-4000-8000-0000000a7c03";
const AR_FOREIGN = "20000000-0000-4000-8000-0000000a7c04";

const archivedAt = async (ids: string[]) =>
  Object.fromEntries(
    (
      await dbAdmin
        .select({ id: contacts.id, archivedAt: contacts.archivedAt })
        .from(contacts)
        .where(inArray(contacts.id, ids))
    ).map((row) => [row.id, row.archivedAt]),
  );

describe("archiving contacts", () => {
  beforeEach(async () => {
    vi.mocked(requireUser).mockResolvedValue({ sub: AR_U });
    vi.mocked(revalidatePath).mockClear();
    await dbAdmin.execute(sql`delete from public.books where id in (${AR_B}, ${AR_B_OTHER})`);
    await dbAdmin.execute(sql`
      insert into auth.users (id, email) values
        (${AR_U}, 'ar-owner@test.dev'), (${AR_MEMBER}, 'ar-member@test.dev'), (${AR_OTHER}, 'ar-other@test.dev')
      on conflict (id) do nothing`);
    await dbAdmin.execute(sql`
      insert into public.books (id, owner_id, slug) values
        (${AR_B}, ${AR_U}, 'ar-test-book'), (${AR_B_OTHER}, ${AR_OTHER}, 'ar-other-book')`);
    await dbAdmin.execute(sql`
      insert into public.book_members (book_id, email, user_id, linked_at)
      values (${AR_B}, 'ar-member@test.dev', ${AR_MEMBER}, now())`);
    await dbAdmin.execute(sql`
      insert into public.contacts (id, book_id, full_name, partner_name, email) values
        (${AR_THEO}, ${AR_B}, 'Theo', 'Nina', 'theo@ar.test'),
        (${AR_NINA}, ${AR_B}, 'Nina', 'Theo', 'nina@ar.test'),
        (${AR_ANA}, ${AR_B}, 'Ana Ruiz', null, 'ana@ar.test'),
        (${AR_FOREIGN}, ${AR_B_OTHER}, 'Not Yours', null, 'foreign@ar.test')`);
  });

  afterAll(async () => {
    await dbAdmin.execute(sql`delete from public.books where id in (${AR_B}, ${AR_B_OTHER})`);
  });

  it("moves contacts from the active list to the archived list in one call", async () => {
    await expect(archiveContacts([AR_THEO, AR_ANA])).resolves.toEqual({ changed: 2 });
    expect((await listContacts({ sub: AR_U })).map((row) => row.id)).toEqual([AR_NINA]);
    const archived = await listArchivedContacts({ sub: AR_U });
    expect(archived.map((row) => row.id)).toEqual([AR_ANA, AR_THEO]);
    expect(archived.every((row) => row.archivedAt instanceof Date)).toBe(true);
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard");
  });

  it("searches the archived list like the active one", async () => {
    await archiveContacts([AR_THEO, AR_ANA]);
    expect(
      (await listArchivedContacts({ sub: AR_U }, { search: "ana" })).map((row) => row.id),
    ).toEqual([AR_ANA]);
  });

  it("leaves an archived contact out of duplicate detection", async () => {
    expect(await listDetectedDuplicates({ sub: AR_U })).toHaveLength(1);
    await archiveContacts([AR_NINA]);
    // listDetectedDuplicates is cached per request; a fresh claims object is a fresh key.
    expect(await listDetectedDuplicates({ sub: AR_U })).toEqual([]);
  });

  it("brings contacts back with unarchive", async () => {
    await archiveContacts([AR_THEO, AR_ANA]);
    await expect(unarchiveContacts([AR_THEO])).resolves.toEqual({ changed: 1 });
    expect((await listContacts({ sub: AR_U })).map((row) => row.id).sort()).toEqual(
      [AR_NINA, AR_THEO].sort(),
    );
    expect(await archivedAt([AR_THEO])).toEqual({ [AR_THEO]: null });
  });

  it("keeps the first archived time when a contact is archived again", async () => {
    await archiveContacts([AR_ANA]);
    const first = (await archivedAt([AR_ANA]))[AR_ANA];
    await expect(archiveContacts([AR_ANA, AR_ANA])).resolves.toEqual({ changed: 0 });
    expect((await archivedAt([AR_ANA]))[AR_ANA]).toEqual(first);
  });

  it("never touches another book's contact", async () => {
    await expect(archiveContacts([AR_FOREIGN])).resolves.toEqual({ error: "Contact not found." });
    await expect(archiveContacts([AR_ANA, AR_FOREIGN])).resolves.toEqual({ changed: 1 });
    expect(await archivedAt([AR_FOREIGN])).toEqual({ [AR_FOREIGN]: null });
    expect(revalidatePath).toHaveBeenCalledTimes(1);
  });

  it("refuses an empty list or a non-uuid id", async () => {
    await expect(archiveContacts([])).resolves.toEqual({ error: "Contact not found." });
    await expect(unarchiveContacts(["not-a-uuid"])).resolves.toEqual({
      error: "Contact not found.",
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses more than 1,000 ids and archives none of them", async () => {
    const ids = [
      AR_ANA,
      ...Array.from({ length: 1000 }, (_, i) => `30000000-0000-4000-8000-${i.toString(16).padStart(12, "0")}`),
    ];
    await expect(archiveContacts(ids)).resolves.toEqual({ error: "Contact not found." });
    expect(await archivedAt([AR_ANA])).toEqual({ [AR_ANA]: null });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("lets a book member archive and unarchive", async () => {
    vi.mocked(requireUser).mockResolvedValue({ sub: AR_MEMBER });
    await expect(archiveContacts([AR_ANA])).resolves.toEqual({ changed: 1 });
    expect((await listArchivedContacts({ sub: AR_MEMBER })).map((row) => row.id)).toEqual([AR_ANA]);
    await expect(unarchiveContacts([AR_ANA])).resolves.toEqual({ changed: 1 });
  });
});
