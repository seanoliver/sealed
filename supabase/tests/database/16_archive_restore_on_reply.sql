begin;
create extension if not exists pgtap with schema extensions;
select plan(11);

insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000a7e01', 'ar-reply-owner@test.dev');
insert into public.books (id, owner_id, slug) values
  ('10000000-0000-4000-8000-0000000a7e01', '00000000-0000-4000-8000-0000000a7e01', 'ar-book');
insert into public.contacts (id, book_id, full_name, email, city, last_save_token, updated_at) values
  ('20000000-0000-4000-8000-0000000a7e01', '10000000-0000-4000-8000-0000000a7e01', 'Ana Reyes',
   'ana@acme.test', 'Oslo', '30000000-0000-4000-8000-0000000a7e01', '2026-01-01 00:00:00+00'),
  ('20000000-0000-4000-8000-0000000a7e02', '10000000-0000-4000-8000-0000000a7e01', 'Bo Lund',
   'bo@acme.test', 'Oslo', null, '2026-01-01 00:00:00+00');
insert into public.contacts (id, book_id, full_name, email, city, last_save_token, updated_at, archived_at) values
  ('20000000-0000-4000-8000-0000000a7e03', '10000000-0000-4000-8000-0000000a7e01', 'Cy Berg',
   'cy@acme.test', 'Oslo', '30000000-0000-4000-8000-0000000a7e03', '2026-01-01 00:00:00+00', now());
insert into public.update_tokens (contact_id, token_hash, expires_at, recipient) values
  ('20000000-0000-4000-8000-0000000a7e02', extensions.digest('ar-bo', 'sha256'), now() + interval '1 day', 'primary');

create function pg_temp.ana() returns public.contacts language sql as $$
  select c from public.contacts c where id = '20000000-0000-4000-8000-0000000a7e01'
$$;
create function pg_temp.cy() returns public.contacts language sql as $$
  select c from public.contacts c where id = '20000000-0000-4000-8000-0000000a7e03'
$$;
create function pg_temp.bo() returns public.contacts language sql as $$
  select c from public.contacts c where id = '20000000-0000-4000-8000-0000000a7e02'
$$;

update public.contacts set archived_at = now() where id = '20000000-0000-4000-8000-0000000a7e01';
select is((pg_temp.ana()).updated_at, '2026-01-01 00:00:00+00'::timestamptz, 'archiving leaves updated_at alone');
select is((pg_temp.ana()).last_save_token, '30000000-0000-4000-8000-0000000a7e01'::uuid,
  'archiving keeps the save token');

update public.contacts set archived_at = null where id = '20000000-0000-4000-8000-0000000a7e01';
select is((pg_temp.ana()).updated_at, '2026-01-01 00:00:00+00'::timestamptz, 'restoring leaves updated_at alone');
select is((pg_temp.ana()).last_save_token, '30000000-0000-4000-8000-0000000a7e01'::uuid,
  'restoring keeps the save token');

update public.contacts set city = 'Bergen' where id = '20000000-0000-4000-8000-0000000a7e01';
select isnt((pg_temp.ana()).updated_at, '2026-01-01 00:00:00+00'::timestamptz, 'a normal edit still bumps updated_at');
select is((pg_temp.ana()).last_save_token, null, 'a normal edit still clears the save token');

update public.contacts set archived_at = null, city = 'Bergen' where id = '20000000-0000-4000-8000-0000000a7e03';
select isnt((pg_temp.cy()).updated_at, '2026-01-01 00:00:00+00'::timestamptz,
  'restoring and editing in one update bumps updated_at');
select is((pg_temp.cy()).last_save_token, null, 'restoring and editing in one update clears the save token');

update public.contacts set archived_at = now() where id = '20000000-0000-4000-8000-0000000a7e02';
select is(private.apply_token_reply('ar-bo', '{"city": "Rome"}'), 'applied', 'a reply to an archived contact applies');
select is((pg_temp.bo()).archived_at, null, 'an applied reply restores the archived contact');
select is((pg_temp.bo()).city, 'Rome', 'and saves the new address');

select * from finish();
rollback;
