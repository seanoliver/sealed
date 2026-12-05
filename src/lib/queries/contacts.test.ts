import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { dbAdmin } from "@/lib/db/admin";
import { countContactsByState, listContacts } from "./contacts";

const U = "00000000-0000-4000-8000-0000000c9001";
const B = "10000000-0000-4000-8000-0000000c9001";
const SOLO = "20000000-0000-4000-8000-0000000c9001";
const COUPLE = "20000000-0000-4000-8000-0000000c9002";
const HALF_FAILED = "20000000-0000-4000-8000-0000000c9003";
const CONFIRMED = "20000000-0000-4000-8000-0000000c9004";
const RESENT = "20000000-0000-4000-8000-0000000c9005";
const AFTER_ONLY = "20000000-0000-4000-8000-0000000c9006";

async function send(contactId: string, recipient: string, status: string, minutesAgo: number) {
  await dbAdmin.execute(sql`
    insert into public.email_sends (contact_id, book_id, recipient, status, failure_reason, sent_at)
    values (${contactId}, ${B}, ${recipient}, ${status},
            ${status === "failed" ? "rejected" : null},
            now() - make_interval(mins => ${minutesAgo}))`);
}

describe("listContacts", () => {
  beforeAll(async () => {
    await dbAdmin.execute(sql`delete from public.books where id = ${B}`);
    await dbAdmin.execute(sql`
      insert into auth.users (id, email) values (${U}, 'lc-owner@test.dev')
      on conflict (id) do nothing`);
    await dbAdmin.execute(sql`insert into public.books (id, owner_id, slug) values (${B}, ${U}, 'lc-test-book')`);
    await dbAdmin.execute(sql`
      insert into public.contacts (id, book_id, full_name, email, partner_email) values
        (${SOLO}, ${B}, 'A Solo', 'solo@lc.test', null),
        (${COUPLE}, ${B}, 'B Couple', 'b1@lc.test', 'b2@lc.test'),
        (${HALF_FAILED}, ${B}, 'C Half', 'c1@lc.test', 'c2@lc.test'),
        (${CONFIRMED}, ${B}, 'D Confirmed', 'd1@lc.test', null),
        (${RESENT}, ${B}, 'E Resent', 'e1@lc.test', null),
        (${AFTER_ONLY}, ${B}, 'F After', 'f1@lc.test', null)`);
    await send(SOLO, "primary", "sent", 30);
    await send(SOLO, "primary", "failed", 10);
    await send(COUPLE, "primary", "delivered", 10);
    await send(COUPLE, "partner", "opened", 10);
    await send(HALF_FAILED, "primary", "opened", 10);
    await send(HALF_FAILED, "partner", "failed", 5);
    await send(CONFIRMED, "primary", "delivered", 10);
    await send(RESENT, "primary", "delivered", 10);
    await send(AFTER_ONLY, "primary", "delivered", 10);
    await dbAdmin.execute(sql`
      insert into public.contact_events (contact_id, source, recipient, diff, created_at)
      values (${COUPLE}, 'token', 'partner', '{}', now() - interval '5 min')`);
    await dbAdmin.execute(sql`
      insert into public.contact_events (contact_id, source, recipient, diff, created_at)
      values (${CONFIRMED}, 'token', 'primary',
              '{"before": {"city": "Seattle"}, "after": {"city": "Seattle"}, "payload": {}}',
              now() - interval '5 min')`);
  });

  afterAll(async () => {
    await dbAdmin.execute(sql`delete from public.books where id = ${B}`);
  });

  it("returns the partner email and each person's latest send", async () => {
    const [solo, couple, half] = await listContacts({ sub: U });

    expect(solo).toMatchObject({
      partnerEmail: null,
      sendStatus: "failed",
      sendFailureReason: "rejected",
      needsAttention: true,
      sendStatuses: {
        primary: { status: "failed", failureReason: "rejected" },
        partner: { status: "none", failureReason: null },
      },
    });

    expect(couple).toMatchObject({
      partnerEmail: "b2@lc.test",
      sendStatus: "opened",
      needsAttention: false,
      sendStatuses: {
        primary: { status: "delivered" },
        partner: { status: "opened" },
      },
      updatedAfterSend: true,
      changedAfterSend: true,
    });

    expect(half).toMatchObject({
      sendStatus: "opened",
      sendFailureReason: null,
      needsAttention: true,
      sendStatuses: {
        primary: { status: "opened" },
        partner: { status: "failed", failureReason: "rejected" },
      },
      updatedAfterSend: false,
      changedAfterSend: false,
    });
  });

  it("counts only replies since the latest send, and a missing before as a change", async () => {
    // An edit, then a re-send, then a confirm: the confirm is all that's new.
    await dbAdmin.execute(sql`
      insert into public.contact_events (contact_id, source, recipient, diff, created_at) values
        (${RESENT}, 'token', 'primary', '{"before": {"city": "A"}, "after": {"city": "B"}}',
         now() - interval '20 min'),
        (${RESENT}, 'token', 'primary', '{"before": {"city": "B"}, "after": {"city": "B"}}',
         now() - interval '5 min'),
        (${AFTER_ONLY}, 'token', 'primary', '{"after": {"city": "B"}}', now() - interval '5 min')`);
    const rows = await listContacts({ sub: U });
    expect(rows.find((row) => row.id === RESENT)).toMatchObject({
      updatedAfterSend: true,
      changedAfterSend: false,
    });
    expect(rows.find((row) => row.id === AFTER_ONLY)).toMatchObject({
      updatedAfterSend: true,
      changedAfterSend: true,
    });
  });

  it("tells a no-op confirm apart from a reply that changed something", async () => {
    const rows = await listContacts({ sub: U });
    expect(rows.find((row) => row.id === CONFIRMED)).toMatchObject({
      updatedAfterSend: true,
      changedAfterSend: false,
    });
  });
});

describe("listContacts pinyin search", () => {
  const PU = "00000000-0000-4000-8000-0000000c9101";
  const PB = "10000000-0000-4000-8000-0000000c9101";

  beforeAll(async () => {
    await dbAdmin.execute(sql`delete from public.books where id = ${PB}`);
    await dbAdmin.execute(sql`
      insert into auth.users (id, email) values (${PU}, 'lc-pinyin@test.dev')
      on conflict (id) do nothing`);
    await dbAdmin.execute(sql`insert into public.books (id, owner_id, slug) values (${PB}, ${PU}, 'lc-pinyin-book')`);
    await dbAdmin.execute(sql`
      insert into public.contacts (book_id, full_name, partner_name) values
        (${PB}, '张伟', '李娜'),
        (${PB}, '曾雨桐', null),
        (${PB}, 'Zhang Ada', null),
        (${PB}, 'Tom Reyes', '单丽')`);
  });

  afterAll(async () => {
    await dbAdmin.execute(sql`delete from public.books where id = ${PB}`);
  });

  const names = async (query: string) =>
    (await listContacts({ sub: PU }, query)).map((row) => row.fullName).sort();

  it("finds names in Chinese characters by pinyin, with or without tones", async () => {
    expect(await names("zhang wei")).toEqual(["张伟"]);
    expect(await names("zhāng")).toEqual(["张伟"]);
    expect(await names("zhang")).toEqual(["Zhang Ada", "张伟"].sort());
    expect(await names("li na")).toEqual(["张伟"]);
    expect(await names("shan li")).toEqual(["Tom Reyes"]);
  });

  it("reads surnames in surname mode and matches either name order", async () => {
    expect(await names("zeng")).toEqual(["曾雨桐"]);
    expect(await names("ceng")).toEqual([]);
    expect(await names("wei zhang")).toEqual(["张伟"]);
    expect(await names("yutong zeng")).toEqual(["曾雨桐"]);
  });

  it("keeps plain substring search", async () => {
    expect(await names("张")).toEqual(["张伟"]);
    expect(await names("reyes")).toEqual(["Tom Reyes"]);
  });
});

describe("countContactsByState", () => {
  const CU = "00000000-0000-4000-8000-0000000c9101";
  const CB = "10000000-0000-4000-8000-0000000c9101";

  beforeAll(async () => {
    await dbAdmin.execute(sql`delete from public.books where id = ${CB}`);
    await dbAdmin.execute(sql`
      insert into auth.users (id, email) values (${CU}, 'cc-owner@test.dev')
      on conflict (id) do nothing`);
    await dbAdmin.execute(sql`insert into public.books (id, owner_id, slug) values (${CB}, ${CU}, 'cc-test-book')`);
    await dbAdmin.execute(sql`
      insert into public.contacts (book_id, full_name, archived_at) values
        (${CB}, 'Active One', null),
        (${CB}, 'Active Two', null),
        (${CB}, 'Archived One', now())`);
  });

  afterAll(async () => {
    await dbAdmin.execute(sql`delete from public.books where id = ${CB}`);
    await dbAdmin.execute(sql`delete from auth.users where id = ${CU}`);
  });

  it("counts active and archived contacts separately", async () => {
    expect(await countContactsByState({ sub: CU })).toEqual({ active: 2, archived: 1 });
  });

  it("is zero for a user with no book", async () => {
    expect(await countContactsByState({ sub: "00000000-0000-4000-8000-0000000c9199" })).toEqual({
      active: 0,
      archived: 0,
    });
  });
});
