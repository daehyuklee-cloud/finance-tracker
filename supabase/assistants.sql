-- Assistant access for acountee. Review, then run ONCE in Supabase > SQL Editor.
-- Safe to re-run. It does not change your existing policy on finance_data;
-- it only adds read + update for people you have invited.
begin;

create table if not exists public.account_access (
  id            bigint generated always as identity primary key,
  owner_id      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  owner_name    text not null default '',
  invitee_email text not null check (invitee_email = lower(invitee_email)),
  created_at    timestamptz not null default now(),
  accepted_at   timestamptz,
  unique (owner_id, invitee_email)
);
alter table public.account_access enable row level security;

-- The caller's email, only if they have confirmed it.
create or replace function public.my_verified_email() returns text
language sql stable security definer set search_path = '' as $$
  select lower(email) from auth.users where id = auth.uid() and email_confirmed_at is not null
$$;

create or replace function public.can_help(owner text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.account_access a
                 where a.owner_id::text = owner and a.invitee_email = public.my_verified_email())
$$;

drop policy if exists "owner manages invites" on public.account_access;
create policy "owner manages invites" on public.account_access for all to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

drop policy if exists "invitee sees own invite" on public.account_access;
create policy "invitee sees own invite" on public.account_access for select to authenticated
  using (invitee_email = public.my_verified_email());

create or replace function public.accept_invites() returns void
language sql security definer set search_path = '' as $$
  update public.account_access set accepted_at = now()
  where accepted_at is null and invitee_email = public.my_verified_email()
$$;

-- Assistants may read and update. No insert, no delete.
drop policy if exists "assistants read" on public.finance_data;
create policy "assistants read" on public.finance_data for select to authenticated
  using (public.can_help(user_id::text));

drop policy if exists "assistants update" on public.finance_data;
create policy "assistants update" on public.finance_data for update to authenticated
  using (public.can_help(user_id::text)) with check (public.can_help(user_id::text));

-- History of every change made by someone other than the owner. Written by the
-- database itself; assistants cannot read, edit or delete it.
create table if not exists public.finance_history (
  id          bigint generated always as identity primary key,
  owner_id    text not null,
  actor_email text not null,
  changed_at  timestamptz not null default now(),
  before_data jsonb not null,
  after_data  jsonb not null
);
alter table public.finance_history enable row level security;
drop policy if exists "owner reads history" on public.finance_history;
create policy "owner reads history" on public.finance_history for select to authenticated
  using (owner_id = auth.uid()::text);

create or replace function public.log_assistant_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.user_id is distinct from old.user_id then
    raise exception 'user_id cannot be changed';
  end if;
  if auth.uid() is not null and auth.uid()::text <> old.user_id::text then
    insert into public.finance_history (owner_id, actor_email, before_data, after_data)
    values (old.user_id::text, coalesce(public.my_verified_email(), 'unknown'),
            to_jsonb(old.data), to_jsonb(new.data));
    delete from public.finance_history h where h.owner_id = old.user_id::text and h.id not in (
      select id from public.finance_history where owner_id = old.user_id::text order by id desc limit 100);
  end if;
  return new;
end $$;

drop trigger if exists log_assistant_change on public.finance_data;
create trigger log_assistant_change before update on public.finance_data
  for each row execute function public.log_assistant_change();

commit;
