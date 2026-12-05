begin;
create extension if not exists pgtap with schema extensions;
select plan(4);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000a7d01', 'ac-owner@test.dev'),
  ('00000000-0000-4000-8000-0000000a7d02', 'ac-outsider@test.dev');
insert into public.books (id, owner_id, slug) values
  ('10000000-0000-4000-8000-0000000a7d01', '00000000-0000-4000-8000-0000000a7d01', 'ac-book');
insert into public.contacts (id, book_id, full_name) values
  ('20000000-0000-4000-8000-0000000a7d01', '10000000-0000-4000-8000-0000000a7d01', 'Ana Reyes');

select col_is_null('public', 'contacts', 'archived_at', 'archived_at is nullable');
select is(
  (select archived_at from public.contacts where id = '20000000-0000-4000-8000-0000000a7d01'),
  null, 'a new contact starts active');

select set_config('request.jwt.claims',
  '{"sub": "00000000-0000-4000-8000-0000000a7d02", "role": "authenticated"}', true);
set local role authenticated;
update public.contacts set archived_at = now() where id = '20000000-0000-4000-8000-0000000a7d01';
reset role;
select is(
  (select archived_at from public.contacts where id = '20000000-0000-4000-8000-0000000a7d01'),
  null, 'an outsider cannot archive a contact in someone else''s book');

select set_config('request.jwt.claims',
  '{"sub": "00000000-0000-4000-8000-0000000a7d01", "role": "authenticated"}', true);
set local role authenticated;
update public.contacts set archived_at = now() where id = '20000000-0000-4000-8000-0000000a7d01';
reset role;
select isnt(
  (select archived_at from public.contacts where id = '20000000-0000-4000-8000-0000000a7d01'),
  null, 'the owner can archive their own contact');

select * from finish();
rollback;
