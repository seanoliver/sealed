import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { requireUser } from "@/lib/auth";
import { dbAdmin } from "@/lib/db/admin";
import { GET } from "./route";

vi.mock("@/lib/auth", () => ({ requireUser: vi.fn() }));

const U = "00000000-0000-4000-8000-0000000ef201";
const B = "10000000-0000-4000-8000-0000000ef201";

describe("GET /dashboard/export", () => {
  beforeAll(async () => {
    vi.mocked(requireUser).mockResolvedValue({ sub: U });
    await dbAdmin.execute(sql`delete from public.books where id = ${B}`);
    await dbAdmin.execute(sql`
      insert into auth.users (id, email) values (${U}, 'ex-route@ex.test') on conflict (id) do nothing`);
    await dbAdmin.execute(sql`insert into public.books (id, owner_id, slug) values (${B}, ${U}, 'ex-route-book')`);
    await dbAdmin.execute(sql`
      insert into public.contacts (book_id, full_name, email, archived_at) values
        (${B}, 'Amy Active', 'amy@route.test', null),
        (${B}, 'Cal Archived', 'cal@route.test', now())`);
  });

  afterAll(async () => {
    await dbAdmin.execute(sql`delete from public.books where id = ${B}`);
    await dbAdmin.execute(sql`delete from auth.users where id = ${U}`);
  });

  it("downloads a CSV without archived contacts", async () => {
    const response = await GET();
    expect(response.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    const csv = await response.text();
    expect(csv).toContain("Amy Active");
    expect(csv).toContain("amy@route.test");
    expect(csv).not.toContain("Cal Archived");
    expect(csv).not.toContain("cal@route.test");
  });
});
