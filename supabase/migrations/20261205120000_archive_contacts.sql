set lock_timeout = '5s';

alter table public.contacts add column archived_at timestamptz;
