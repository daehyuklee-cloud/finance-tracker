-- Personal API keys for acountee. Run once in Supabase > SQL Editor, after
-- assistants.sql (it writes to that script's finance_history table).
begin;

create table if not exists public.api_keys (
  id           bigint generated always as identity primary key,
  owner_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name         text not null default '',
  key_hash     text not null unique,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz
);
alter table public.api_keys enable row level security;
drop policy if exists "owner manages api keys" on public.api_keys;
create policy "owner manages api keys" on public.api_keys for all to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- Read the key owner's books. Null if the key is unknown or revoked.
create or replace function public.api_load(api_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare owner uuid; result jsonb;
begin
  update public.api_keys set last_used_at = now()
   where key_hash = encode(sha256(convert_to(api_key, 'UTF8')), 'hex')
   returning owner_id into owner;
  if owner is null then return null; end if;
  select jsonb_build_object('data', to_jsonb(f.data), 'stamp', f.updated_at::text) into result
    from public.finance_data f where f.user_id::text = owner::text;
  return result;
end $$;

-- Every id in the books. Used to refuse any save that would remove something,
-- even if someone calls this function directly with a valid key.
create or replace function public.api_ids(d jsonb) returns setof text
language sql immutable set search_path = '' as $$
  select 'bank:' || (b->>'id') from jsonb_array_elements(coalesce(d->'banks', '[]')) b
  union all
  select 'env:' || (b->>'id') || ':' || (e->>'id') from jsonb_array_elements(coalesce(d->'banks', '[]')) b,
    jsonb_array_elements(coalesce(b->'envelopes', '[]')) e
  union all
  select 'tx:' || (t->>'id') from jsonb_array_elements(coalesce(d->'banks', '[]')) b,
    jsonb_array_elements(coalesce(b->'envelopes', '[]')) e, jsonb_array_elements(coalesce(e->'transactions', '[]')) t
  union all
  select 'inv:' || (i->>'id') from jsonb_array_elements(coalesce(d->'investments', '[]')) i
  union all
  select 'item:' || (i->>'id') || ':' || (it->>'id') from jsonb_array_elements(coalesce(d->'investments', '[]')) i,
    jsonb_array_elements(coalesce(i->'items', '[]')) it
$$;

-- Save if nothing changed since api_load. Returns false on a conflict.
create or replace function public.api_save(api_key text, new_data jsonb, expected_stamp text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare k public.api_keys; old_row record; old_data jsonb;
begin
  select * into k from public.api_keys where key_hash = encode(sha256(convert_to(api_key, 'UTF8')), 'hex');
  if k.id is null then raise exception 'invalid api key'; end if;
  select f.data, f.updated_at::text as stamp into old_row
    from public.finance_data f where f.user_id::text = k.owner_id::text for update;
  if not found or old_row.stamp <> expected_stamp then return false; end if;
  old_data := to_jsonb(old_row.data);

  if exists (select public.api_ids(old_data) except all select public.api_ids(new_data)) then
    raise exception 'the api cannot delete anything';
  end if;
  if (old_data - 'banks' - 'investments' - 'tags') is distinct from (new_data - 'banks' - 'investments' - 'tags')
     or not coalesce(new_data->'tags', '[]') @> coalesce(old_data->'tags', '[]') then
    raise exception 'the api cannot change settings, notes or remove tags';
  end if;

  update public.finance_data set data = new_data, updated_at = now() where user_id::text = k.owner_id::text;
  insert into public.finance_history (owner_id, actor_email, before_data, after_data)
  values (k.owner_id::text, 'API key "' || k.name || '"', old_data, new_data);
  delete from public.finance_history h where h.owner_id = k.owner_id::text and h.id not in (
    select id from public.finance_history where owner_id = k.owner_id::text order by id desc limit 100);
  return true;
end $$;

revoke execute on function public.api_load(text), public.api_save(text, jsonb, text) from public;
grant execute on function public.api_load(text), public.api_save(text, jsonb, text) to anon, authenticated;

commit;
