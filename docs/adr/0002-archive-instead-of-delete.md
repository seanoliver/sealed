# ADR-0002: Archive contacts instead of deleting them

**Date:** 2026-12-05
**Status:** Accepted
**Decision owners:** Product owner
**Related:** #185, #186, `supabase/migrations/20261205120000_archive_contacts.sql`, `supabase/migrations/20261206120000_archive_restore_on_reply.sql`

## Context

Each year some households come off the holiday-card list. Delete was the only way to remove a contact, which loses the address and send history for people who may come back next year. The 2026 cuts were 15 households at once.

## Decision

- `contacts.archived_at` marks a contact archived. Archived contacts leave the active list, summary counts, duplicate detection, the CSV export, and address requests. `requestAddresses` drops them on the server.
- Archive works in bulk from the selection bar (with a confirm step) and singly from the row menu (with Undo) or the contact page (where the button becomes Restore contact). The Archived view restores one or many.
- Applying a reply from an archived contact (Review approve, or a token reply that applies directly) restores it.
- Address links already sent stay live after archiving.
- Archiving and restoring do not change `updated_at` or the editor save token, so they do not read as an edit.
- An archived contact still holds its email. Create and import say so instead of a plain duplicate error.
- Delete stays, on the contact page and through agent delete requests. Archive is how people come off the list.

## Alternatives considered

### Delete

Simple, but loses the address and history, and next year's re-add starts from nothing.

### Keep archived contacts archived when they reply

Cuts would stick, but a person who sends a new address would stay hidden and miss a card without the owner noticing.

### Expire address links on archive

Stops a cut person restoring themselves by confirming an old link, at the cost of a migration and a second way to reach them. Not done for 2026; revisit if cut people come back unintentionally.

## Consequences

### Positive

- Cuts are reversible and keep history.
- Replies are never filed into a hidden contact.

### Negative

- An archived contact blocks its email for new contacts until restored.
- Some agent read tools skip archived contacts (#186).

## Verification

- `supabase/tests/database/15_archive_contacts.sql` checks that a new contact starts active, the owner can archive it, and someone outside the book cannot.
- `supabase/tests/database/16_archive_restore_on_reply.sql` checks that archiving and restoring leave `updated_at` and the save token alone, and that an applied token reply restores the contact.
- `src/app/dashboard/review/actions.test.ts` covers restore on Review approve.
- `e2e/archive.spec.ts` covers archive from the row menu (with Undo), in bulk, and from the contact page, and restore from the Archived view.
