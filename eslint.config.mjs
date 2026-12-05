import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const dbAdminImport = {
  group: ["**/db/admin"],
  message:
    "dbAdmin bypasses RLS. Use withRls from @/lib/db for owner-facing data access; dbAdmin is only for private.* SECURITY DEFINER calls, update_token minting, and webhook status updates (see the allowlisted paths in eslint.config.mjs).",
};
const supabaseAdminImport = {
  group: ["**/supabase/admin"],
  message:
    "The Supabase admin client holds the secret key and bypasses Auth checks. Only src/app/admin/** may import it.",
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // dbAdmin bypasses RLS and the Supabase admin client bypasses Auth:
  // restrict imports of both admin modules to the
  // sanctioned call sites (private.* definer calls, token minting, webhook
  // status updates). Everything owner-facing goes through withRls.
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [dbAdminImport, supabaseAdminImport] },
      ],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/db/admin.ts", "src/**/*.test.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.object.name='dbAdmin'][callee.property.name='transaction']",
          message: "Use adminTransaction from @/lib/db/admin, which applies the transaction limits withRls uses.",
        },
      ],
    },
  },
  {
    files: [
      "src/lib/db/**",
      "src/app/api/webhooks/**",
      "src/app/u/**",
      "src/app/b/**",
      "src/app/dashboard/actions.ts",
      "src/app/dashboard/actions.test.ts",
      "src/app/dashboard/member-access.test.ts",
      // Sanctioned: the public permalink surface is unauthenticated (no
      // claims for withRls); this module selects ONLY title/owner name/
      // enabled-field flags by slug — never ids, counts, or contact data.
      "src/lib/queries/public-book.ts",
      // ... and its integration test, which seeds fixtures as admin.
      "src/lib/queries/public-book.test.ts",
      // Sanctioned for linking book_members invites only.
      "src/lib/queries/books.ts",
      "src/lib/queries/books.test.ts",
      // Sanctioned for reading the sender name and Reply-To emails only.
      "src/lib/email/sender.ts",
      // Sanctioned for contact_events audit appends only. Contact writes in
      // this file must stay on withRls; lint no longer checks them here.
      "src/app/dashboard/contacts/write.ts",
      // Sanctioned for agent_previews only, scoped by the token's user. Contact
      // writes in this file must stay on withRls; lint no longer checks them here.
      "src/lib/agent/requests.ts",
      // ... and the concurrency guardrail test, which seeds fixtures and
      // asserts post-conditions as admin (the replayed approve transactions
      // themselves run through withRls).
      "src/app/dashboard/review/approve-race.test.ts",
      "src/app/dashboard/review/merge.test.ts",
      "src/app/dashboard/import/actions.test.ts",
      "src/app/dashboard/contacts/actions.test.ts",
      "src/lib/queries/contacts.test.ts",
      "src/lib/queries/contacts-pinyin-load.test.ts",
      "src/lib/queries/submissions.test.ts",
      "src/lib/queries/export.test.ts",
      "src/app/dashboard/export/route.test.ts",
      "src/app/dashboard/review/actions.test.ts",
      "src/app/dashboard/review/duplicates.test.ts",
      "src/lib/queries/duplicates.test.ts",
      "src/lib/queries/duplicates-cache.test.ts",
      "src/lib/agent/tokens.ts",
      "src/lib/agent/*.test.ts",
      "src/app/api/mcp/route.test.ts",
      "src/app/dashboard/settings/agent-token-actions.test.ts",
      "src/app/dashboard/settings/actions.test.ts",
    ],
    rules: {
      "no-restricted-imports": ["error", { patterns: [supabaseAdminImport] }],
    },
  },
  // Sanctioned: the waitlist is private-schema only, and the invitation's
  // sign-in link needs the Auth admin API; every call is gated by
  // requireAdmin (ADMIN_EMAILS).
  {
    files: ["src/app/admin/**"],
    rules: { "no-restricted-imports": "off" },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
