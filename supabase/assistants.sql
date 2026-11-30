-- Assistant access for acountee. Review, then run ONCE in Supabase > SQL Editor.
-- Re-running it is safe for your data, but removes current invites. It does not change your existing policy on finance_data;
-- it only adds read + update for people you have invited.
begin;

-- Invites are one-time links. Only a hash of each link's secret is stored.
-- (The drop only removes this feature's own invite list, never your books.)
drop table if exists public.account_access;
create table public.account_access (
  id           bigint generated always as identity primary key,
  owner_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  owner_name   text not null default '',
  token_hash   text unique,
  member_id    uuid references auth.users(id) on delete cascade,
  member_email text,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null default now() + interval '48 hours',
  accepted_at  timestamptz
);
alter table public.account_access enable row level security;

create policy "owner manages invites" on public.account_access for all to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy "member sees own access" on public.account_access for select to authenticated
  using (member_id = auth.uid());

create or replace function public.can_help(owner text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.account_access a
                 where a.owner_id::text = owner and a.member_id = auth.uid())
$$;

-- Turns an unused, unexpired link into access for the signed-in caller.
create or replace function public.redeem_invite(token text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then return false; end if;
  update public.account_access set
    member_id = auth.uid(),
    member_email = (select email from auth.users where id = auth.uid()),
    accepted_at = now(),
    token_hash = null
  where token_hash = encode(sha256(convert_to(token, 'UTF8')), 'hex')
    and member_id is null and expires_at > now() and owner_id <> auth.uid();
  return found;
end $$;
revoke execute on function public.redeem_invite(text) from public, anon;
grant execute on function public.redeem_invite(text) to authenticated;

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
    values (old.user_id::text, coalesce((select email from auth.users where id = auth.uid()), 'unknown'),
            to_jsonb(old.data), to_jsonb(new.data));
    delete from public.finance_history h where h.owner_id = old.user_id::text and h.id not in (
      select id from public.finance_history where owner_id = old.user_id::text order by id desc limit 100);
  end if;
  return new;
end $$;

drop trigger if exists log_assistant_change on public.finance_data;
create trigger log_assistant_change before update on public.finance_data
  for each row execute function public.log_assistant_change();

drop function if exists public.accept_invites();
drop function if exists public.my_verified_email();

commit;
