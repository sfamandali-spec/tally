-- Tally database for Supabase.
-- Paste this whole file into Supabase > SQL Editor > New query, then click Run.
--
-- How access works: there are no accounts. Every group has a long random id
-- (22 characters) that lives in its link. The tables themselves are locked;
-- the app can only call the functions below, and every one of them needs the
-- group's id. So a group can be read or changed only by someone who has its link.

create table if not exists public.groups (
  id         text primary key check (char_length(id) between 16 and 64),
  name       text not null check (char_length(name) between 1 and 60),
  cur        text not null default 'USD' check (char_length(cur) = 3),
  members    jsonb not null default '[]'::jsonb
             check (jsonb_typeof(members) = 'array' and jsonb_array_length(members) <= 50),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.expenses (
  id         text primary key check (char_length(id) between 16 and 64),
  gid        text not null references public.groups(id) on delete cascade,
  data       jsonb not null check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 8192),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists expenses_gid_idx on public.expenses(gid);

-- Receipt photos, one per expense, stored as a small JPEG.
create table if not exists public.receipts (
  eid        text primary key check (char_length(eid) between 16 and 64),
  gid        text not null references public.groups(id) on delete cascade,
  img        text not null check (img like 'data:image/jpeg;base64,%' and char_length(img) <= 1200000),
  created_at timestamptz not null default now()
);
create index if not exists receipts_gid_idx on public.receipts(gid);

-- How many receipts each group has had read by AI each day (limits cost).
create table if not exists public.receipt_scans (
  gid  text not null references public.groups(id) on delete cascade,
  day  date not null default current_date,
  n    int  not null default 0,
  primary key (gid, day)
);

-- Lock the tables: no direct reads or writes from the app's public key.
alter table public.groups   enable row level security;
alter table public.expenses enable row level security;
alter table public.receipts enable row level security;
alter table public.receipt_scans enable row level security;
revoke all on public.groups, public.expenses, public.receipts, public.receipt_scans from anon, authenticated;

-- Read one group and all its expenses.
create or replace function public.get_group(p_gid text)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'group', jsonb_build_object(
      'name', g.name, 'cur', g.cur, 'members', g.members,
      'created', (extract(epoch from g.created_at) * 1000)::bigint),
    'expenses', coalesce(
      (select jsonb_object_agg(e.id, e.data) from public.expenses e where e.gid = g.id),
      '{}'::jsonb))
  from public.groups g
  where g.id = p_gid;
$$;

-- Create a group, or update its name, currency and people.
create or replace function public.save_group(p_gid text, p_name text, p_cur text, p_members jsonb)
returns void language sql security definer set search_path = public as $$
  insert into public.groups (id, name, cur, members)
  values (p_gid, p_name, p_cur, p_members)
  on conflict (id) do update
    set name = excluded.name, cur = excluded.cur, members = excluded.members, updated_at = now();
$$;

-- Delete a group and (through the foreign key) all its expenses.
create or replace function public.delete_group(p_gid text)
returns void language sql security definer set search_path = public as $$
  delete from public.groups where id = p_gid;
$$;

-- Add or edit an expense or payment in a group.
create or replace function public.save_expense(p_gid text, p_eid text, p_data jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.groups where id = p_gid) then
    raise exception 'group not found';
  end if;
  if not exists (select 1 from public.expenses where id = p_eid)
     and (select count(*) from public.expenses where gid = p_gid) >= 5000 then
    raise exception 'group is full';
  end if;
  insert into public.expenses (id, gid, data)
  values (p_eid, p_gid, p_data)
  on conflict (id) do update
    set data = excluded.data, updated_at = now()
    where public.expenses.gid = p_gid;   -- an expense id can never be moved to another group
end;
$$;

-- Remove an expense or payment from a group.
create or replace function public.delete_expense(p_gid text, p_eid text)
returns void language sql security definer set search_path = public as $$
  delete from public.expenses where id = p_eid and gid = p_gid;
  delete from public.receipts where eid = p_eid and gid = p_gid;
$$;

-- Add, replace or (with p_img null) remove an expense's receipt photo.
create or replace function public.save_receipt(p_gid text, p_eid text, p_img text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_img is null then
    delete from public.receipts where eid = p_eid and gid = p_gid;
    return;
  end if;
  if not exists (select 1 from public.groups where id = p_gid) then
    raise exception 'group not found';
  end if;
  if not exists (select 1 from public.receipts where eid = p_eid)
     and (select count(*) from public.receipts where gid = p_gid) >= 1000 then
    raise exception 'too many photos';
  end if;
  insert into public.receipts (eid, gid, img) values (p_eid, p_gid, p_img)
  on conflict (eid) do update set img = excluded.img
    where public.receipts.gid = p_gid;
end;
$$;

-- Read an expense's receipt photo.
create or replace function public.get_receipt(p_gid text, p_eid text)
returns text language sql stable security definer set search_path = public as $$
  select img from public.receipts where eid = p_eid and gid = p_gid;
$$;

-- Count one AI receipt read for a group. False if the group doesn't exist or
-- has used today's 40. Only the read-receipt Edge Function can call this.
create or replace function public.use_scan(p_gid text)
returns boolean language plpgsql security definer set search_path = public as $$
declare k int;
begin
  if not exists (select 1 from public.groups where id = p_gid) then return false; end if;
  insert into public.receipt_scans as r (gid, day, n) values (p_gid, current_date, 1)
    on conflict (gid, day) do update set n = r.n + 1
    returning n into k;
  return k <= 40;
end $$;

revoke all on function public.get_group(text)                       from public;
revoke all on function public.save_group(text, text, text, jsonb)   from public;
revoke all on function public.delete_group(text)                    from public;
revoke all on function public.save_expense(text, text, jsonb)       from public;
revoke all on function public.delete_expense(text, text)            from public;
revoke all on function public.save_receipt(text, text, text)        from public;
revoke all on function public.get_receipt(text, text)               from public;
grant execute on function public.get_group(text)                     to anon, authenticated;
grant execute on function public.save_group(text, text, text, jsonb) to anon, authenticated;
grant execute on function public.delete_group(text)                  to anon, authenticated;
grant execute on function public.save_expense(text, text, jsonb)     to anon, authenticated;
grant execute on function public.delete_expense(text, text)          to anon, authenticated;
grant execute on function public.save_receipt(text, text, text)      to anon, authenticated;
grant execute on function public.get_receipt(text, text)             to anon, authenticated;
revoke all on function public.use_scan(text) from public, anon, authenticated;
grant execute on function public.use_scan(text) to service_role;
