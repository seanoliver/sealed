import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { dbAdmin } from "@/lib/db/admin";
import { contacts, submissions } from "@/lib/db/schema";
import { approveMerge, approveNew, reject } from "./actions";

vi.mock("@/lib/auth", () => ({ requireUser: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const U = "00000000-0000-4000-8000-0000000ab001";
const B = "10000000-0000-4000-8000-0000000ab001";
const C = "20000000-0000-4000-8000-0000000ab001";
const S = "30000000-0000-4000-8000-0000000ab001";

const form = (id: string) => {
  const data = new FormData();
  data.set("id", id);
  return data;
};

async function queue(payload: Record<string, unknown>) {
  await dbAdmin.execute(sql`
    insert into public.submissions
      (id, book_id, payload, matched_contact_id, source, recipient, saved_by)
    values (${S}, ${B}, ${JSON.stringify(payload)}::jsonb, ${C}, 'token', 'partner', 'primary')`);
}

describe("review actions", () => {
  beforeEach(async () => {
    vi.mocked(requireUser).mockResolvedValue({ sub: U });
    vi.mocked(revalidatePath).mockClear();
    await dbAdmin.execute(sql`delete from public.books where id = ${B}`);
    await dbAdmin.execute(sql`
      insert into auth.users (id, email) values (${U}, 'rv-owner@test.dev')
      on conflict (id) do nothing`);
    await dbAdmin.execute(sql`
      insert into public.books (id, owner_id, slug, enabled_fields)
      values (${B}, ${U}, 'rv-test-book', '{"partner_name": true, "kids_names": true, "birthday": false}')`);
    await dbAdmin.execute(sql`
      insert into public.contacts (id, book_id, full_name, first_name, last_name,
        partner_first_name, email, partner_email, address_line1, address_line2, city)
      values (${C}, ${B}, 'Satya Rao', 'Satya', 'Rao', 'Mei', 'satya@rv.test',
        'mei@rv.test', '4410 Fremont Ave N', 'Apt 2', 'Seattle')`);
  });

  afterAll(async () => {
    await dbAdmin.execute(sql`delete from public.books where id = ${B}`);
  });

  it("rejecting a reply refreshes the sheet, which shows it as Two answers", async () => {
    await queue({ city: "Tacoma" });
    await expect(reject({}, form(S))).resolves.toEqual({});
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard");
    const [row] = await dbAdmin.select().from(submissions).where(eq(submissions.id, S));
    expect(row.status).toBe("rejected");
  });

  describe("a reply from an archived contact", () => {
    const archive = () =>
      dbAdmin.execute(sql`update public.contacts set archived_at = now() where id = ${C}`);
    const pendingId = async () => {
      const [row] = await dbAdmin.select().from(submissions).where(eq(submissions.bookId, B));
      return row.id;
    };

    it("restores the contact with the new address when the owner applies it", async () => {
      await archive();
      await dbAdmin.execute(sql`
        select private.submit_to_book('rv-test-book',
          '{"full_name":"Satya Rao","email":"SATYA@rv.test","address_line1":"9 Pine St","city":"Tacoma"}'::jsonb)`);
      await expect(approveMerge({}, form(await pendingId()))).resolves.toEqual({});
      const [row] = await dbAdmin.select().from(contacts).where(eq(contacts.id, C));
      expect(row).toMatchObject({ archivedAt: null, addressLine1: "9 Pine St", city: "Tacoma" });
    });

    it("restores the contact even when the reply changes nothing", async () => {
      await archive();
      await queue({ first_name: "Satya", last_name: "Rao", city: "Seattle" });
      await expect(approveMerge({}, form(S))).resolves.toEqual({});
      const [row] = await dbAdmin.select().from(contacts).where(eq(contacts.id, C));
      expect(row.archivedAt).toBeNull();
    });
  });

  it("using a link reply clears the fields it emptied", async () => {
    await queue({
      first_name: "Satya",
      last_name: "Rao",
      partner_first_name: "",
      partner_last_name: "",
      email: "",
      partner_email: "mei@rv.test",
      address_line1: "4410 Fremont Ave N",
      address_line2: "",
      city: "Seattle",
    });
    await expect(approveMerge({}, form(S))).resolves.toEqual({});
    const [row] = await dbAdmin.select().from(contacts).where(eq(contacts.id, C));
    expect(row).toMatchObject({
      email: "satya@rv.test",
      partnerEmail: "mei@rv.test",
      addressLine2: null,
      partnerFirstName: null,
      partnerName: null,
    });
  });

  it("clears a personal email a queued reply emptied", async () => {
    await dbAdmin.update(contacts).set({ personalEmail: "satya@home.test" }).where(eq(contacts.id, C));
    await queue({ first_name: "Satya", last_name: "Rao", personal_email: "" });
    await expect(approveMerge({}, form(S))).resolves.toEqual({});
    const [row] = await dbAdmin.select().from(contacts).where(eq(contacts.id, C));
    expect(row.personalEmail).toBeNull();
  });

  it("ignores a personal email when adding a permalink submission as a new contact", async () => {
    await dbAdmin.execute(sql`
      insert into public.submissions (id, book_id, payload) values (${S}, ${B}, ${JSON.stringify({
        first_name: "Jo",
        last_name: "Fox",
        email: "jo@rv.test",
        personal_email: "x@attacker.test",
        partner_personal_email: "y@attacker.test",
      })}::jsonb)`);
    await expect(approveNew({}, form(S))).resolves.toEqual({});
    const [row] = await dbAdmin.select().from(contacts).where(eq(contacts.email, "jo@rv.test"));
    expect(row).toMatchObject({ personalEmail: null, partnerPersonalEmail: null });
  });

  it("ignores a personal email in a stored permalink payload", async () => {
    await queue({ first_name: "Satya", last_name: "Rao" });
    await dbAdmin
      .update(submissions)
      .set({
        source: "permalink",
        recipient: null,
        savedBy: null,
        payload: {
          first_name: "Satya",
          last_name: "Rao",
          personal_email: "x@attacker.test",
          partner_personal_email: "y@attacker.test",
        },
      })
      .where(eq(submissions.id, S));
    await expect(approveMerge({}, form(S))).resolves.toEqual({});
    const [row] = await dbAdmin.select().from(contacts).where(eq(contacts.id, C));
    expect(row).toMatchObject({ personalEmail: null, partnerPersonalEmail: null });
  });

  describe("a name match opened with Compare", () => {
    const permalink = async (payload: Record<string, unknown>) => {
      await dbAdmin.execute(sql`
        insert into public.submissions (id, book_id, payload) values (${S}, ${B}, ${JSON.stringify(payload)}::jsonb)`);
    };
    const compare = () => {
      const data = form(S);
      data.set("contact_id", C);
      return data;
    };
    const storedEmail = async () =>
      (await dbAdmin.select().from(contacts).where(eq(contacts.id, C)))[0].email;

    it("refuses a partner replying alone, which would overwrite the other person", async () => {
      await permalink({ full_name: "Mei Rao", city: "Bend" });
      await expect(approveMerge({}, compare())).resolves.toMatchObject({ error: expect.any(String) });
      const [row] = await dbAdmin.select().from(contacts).where(eq(contacts.id, C));
      expect(row).toMatchObject({ fullName: "Satya Rao", city: "Seattle" });
    });

    it("updates the compared contact but never its stored email", async () => {
      const before = await storedEmail();
      expect(before).not.toBeNull();
      await permalink({ full_name: "Satya Rao", email: "attacker@ab.test", city: "Bend" });
      await expect(approveMerge({}, compare())).resolves.toEqual({});
      const [row] = await dbAdmin.select().from(contacts).where(eq(contacts.id, C));
      expect(row.email).toBe(before);
      expect(row.city).toBe("Bend");
    });

    it("never sets an email on a contact that has none", async () => {
      await dbAdmin.execute(sql`update public.contacts set email = null, partner_email = null where id = ${C}`);
      await permalink({ full_name: "Satya Rao", email: "attacker@ab.test", partner_email: "too@ab.test", city: "Bend" });
      await expect(approveMerge({}, compare())).resolves.toEqual({});
      const [row] = await dbAdmin.select().from(contacts).where(eq(contacts.id, C));
      expect(row).toMatchObject({ email: null, partnerEmail: null, city: "Bend" });
    });

    it("needs the Compare step: an unlinked submission alone cannot merge", async () => {
      await permalink({ full_name: "Someone", city: "Bend" });
      await expect(approveMerge({}, form(S))).resolves.toMatchObject({ error: expect.any(String) });
    });

    it("ignores a compared contact on a token reply", async () => {
      await dbAdmin.execute(sql`
        insert into public.submissions (id, book_id, payload, source, recipient, saved_by)
        values (${S}, ${B}, '{"full_name":"Satya Rao","city":"Bend"}'::jsonb, 'token', 'primary', 'partner')`);
      await expect(approveMerge({}, compare())).resolves.toMatchObject({ error: expect.any(String) });
      const [row] = await dbAdmin.select().from(contacts).where(eq(contacts.id, C));
      expect(row.city).toBe("Seattle");
    });
  });
});
