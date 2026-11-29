-- Working together: usernames, groups, people on a board, invites.
-- Who may do what is decided here and only here. The live sync server (sync/) has no key of its own: it calls these
-- functions with the connecting person's token.
--   board:  owner (one) · editor · viewer, directly or through the board's group
--   group:  owner (one) · editor · viewer; a group's people reach every board in it

-- ---------- board ids become unique across accounts ----------
alter table public.board_history drop constraint board_history_user_id_board_id_fkey;
alter table public.shares drop constraint shares_user_id_board_id_fkey;
do $$
declare r record; fresh text;
begin
  -- the same id in two accounts (imported files): everyone but the first gets a new one
  for r in select user_id, id from (select user_id, id, row_number() over (partition by id order by updated_at, user_id) n from public.boards) x where n > 1 loop
    fresh := replace(gen_random_uuid()::text, '-', '');
    update public.boards set id = fresh, data = jsonb_set(data, '{id}', to_jsonb(fresh)) where user_id = r.user_id and id = r.id;
    update public.board_history set board_id = fresh where user_id = r.user_id and board_id = r.id;
    update public.shares set board_id = fresh where user_id = r.user_id and board_id = r.id;
    update public.chats set board_id = fresh where user_id = r.user_id and board_id = r.id;
  end loop;
end $$;
alter table public.boards drop constraint boards_pkey;
alter table public.boards add primary key (id);
create index boards_user on public.boards (user_id);
alter table public.board_history drop constraint board_history_pkey;
alter table public.board_history drop constraint board_history_user_id_fkey;
drop policy "own history: read" on public.board_history;
alter table public.board_history drop column user_id;
alter table public.board_history add primary key (board_id, saved_at);
alter table public.board_history add foreign key (board_id) references public.boards (id) on delete cascade;
alter table public.shares add foreign key (board_id) references public.boards (id) on delete cascade;

create or replace function public.boards_keep_history() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  now_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  last_ms bigint;
begin
  if old.data is distinct from new.data then
    select max(saved_at) into last_ms from public.board_history where board_id = old.id;
    if last_ms is null or now_ms - last_ms >= 600000 then
      insert into public.board_history (board_id, saved_at, data) values (old.id, now_ms, old.data);
      delete from public.board_history h
       where h.board_id = old.id
         and h.saved_at not in (select saved_at from public.board_history where board_id = old.id order by saved_at desc limit 48);
    end if;
  end if;
  return new;
end $$;

-- ---------- people: what others may see of an account (settings stay in profiles) ----------
create table public.people (
  user_id      uuid primary key references auth.users on delete cascade,
  username     text unique not null check (username ~ '^[a-z0-9_]{3,20}$'),
  display_name text not null default '' check (length(display_name) <= 40),
  color        int  not null default 0 check (color between 0 and 11)
);
alter table public.people enable row level security;
-- an old username is kept free of others for a while, so nobody can step into it
create table public.username_holds (
  username text primary key,
  user_id  uuid not null references auth.users on delete cascade,
  until    timestamptz not null
);
alter table public.username_holds enable row level security;
create table public.username_lookups (
  user_id uuid not null references auth.users on delete cascade,
  at      timestamptz not null default now()
);
create index username_lookups_user on public.username_lookups (user_id, at);
alter table public.username_lookups enable row level security;

-- ---------- groups, people on boards and in groups, invites ----------
create table public.groups (
  id         text primary key default replace(gen_random_uuid()::text, '-', ''),
  name       text not null check (length(trim(name)) between 1 and 40),
  owner      uuid not null default auth.uid() references auth.users on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.groups enable row level security;
create table public.group_members (
  group_id text not null references public.groups on delete cascade,
  user_id  uuid not null references auth.users on delete cascade,
  role     text not null check (role in ('editor', 'viewer')),
  primary key (group_id, user_id)
);
create index group_members_user on public.group_members (user_id);
alter table public.group_members enable row level security;
create table public.board_members (
  board_id text not null references public.boards on delete cascade,
  user_id  uuid not null references auth.users on delete cascade,
  role     text not null check (role in ('editor', 'viewer')),
  primary key (board_id, user_id)
);
create index board_members_user on public.board_members (user_id);
alter table public.board_members enable row level security;
create table public.invites (
  id         uuid primary key default gen_random_uuid(),
  board_id   text references public.boards on delete cascade,
  group_id   text references public.groups on delete cascade,
  inviter    uuid not null references auth.users on delete cascade,
  invitee    uuid not null references auth.users on delete cascade,
  role       text not null check (role in ('editor', 'viewer')),
  created_at timestamptz not null default now(),
  check ((board_id is null) <> (group_id is null)),
  unique nulls not distinct (board_id, group_id, invitee)
);
create index invites_invitee on public.invites (invitee);
alter table public.invites enable row level security;

-- board groups (the plain label each account had) become real groups
alter table public.boards add column group_id text references public.groups on delete set null;
create index boards_group on public.boards (group_id);
do $$
declare r record; gid text;
begin
  for r in select distinct user_id, trim(grp) as name from public.boards where trim(coalesce(grp, '')) <> '' loop
    insert into public.groups (name, owner) values (r.name, r.user_id) returning id into gid;
    update public.boards set group_id = gid where user_id = r.user_id and trim(grp) = r.name;
  end loop;
end $$;
alter table public.boards drop column grp;

-- ---------- who may do what (outside the API; security definer so the policies below don't call each other in circles) ----------
create schema private;
grant usage on schema private to authenticated;

create function private.group_role(gid text, uid uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case when g.owner = uid then 'owner' else (select m.role from public.group_members m where m.group_id = gid and m.user_id = uid) end
    from public.groups g where g.id = gid
$$;
create function private.board_role(bid text, uid uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when uid is null then null
    when b.user_id = uid then 'owner'
    when r.direct = 'editor' or r.grp in ('owner', 'editor') then 'editor'
    when r.direct = 'viewer' or r.grp = 'viewer' then 'viewer'
  end
  from public.boards b
  cross join lateral (select
    (select m.role from public.board_members m where m.board_id = b.id and m.user_id = uid) as direct,
    (select private.group_role(b.group_id, uid)) as grp) r
  where b.id = bid
$$;
-- the caller's own role: what the policies use
create function private.my_group_role(gid text) returns text language sql stable security definer set search_path = '' as $$ select private.group_role(gid, auth.uid()) $$;
create function private.my_board_role(bid text) returns text language sql stable security definer set search_path = '' as $$ select private.board_role(bid, auth.uid()) $$;
-- everyone who can reach a board
create function private.board_people(bid text) returns table (user_id uuid, role text, via text)
language sql stable security definer set search_path = '' as $$
  select b.user_id, 'owner', 'owner' from public.boards b where b.id = bid
  union all
  select u.uid, private.board_role(bid, u.uid), case when exists (select 1 from public.board_members m where m.board_id = bid and m.user_id = u.uid) then 'board' else 'group' end
    from (select m.user_id as uid from public.board_members m where m.board_id = bid
          union select gm.user_id from public.group_members gm join public.boards b on b.group_id = gm.group_id where b.id = bid
          union select g.owner from public.groups g join public.boards b on b.group_id = g.id where b.id = bid) u
   where u.uid <> (select b.user_id from public.boards b where b.id = bid)
$$;
-- do we share a board or a group, or is there an invite between us
create function private.knows(other uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  with me as (select auth.uid() as id),
  my_groups as (select g.id from public.groups g, me where g.owner = me.id union select m.group_id from public.group_members m, me where m.user_id = me.id),
  my_boards as (select b.id, b.user_id, b.group_id from public.boards b, me where b.user_id = me.id or b.group_id in (select id from my_groups)
                or exists (select 1 from public.board_members m where m.board_id = b.id and m.user_id = me.id))
  select other = (select id from me)
    or exists (select 1 from public.groups g where g.owner = other and g.id in (select id from my_groups))
    or exists (select 1 from public.group_members m where m.user_id = other and m.group_id in (select id from my_groups))
    or exists (select 1 from my_boards b where b.user_id = other)
    or exists (select 1 from public.board_members m where m.user_id = other and m.board_id in (select id from my_boards))
    or exists (select 1 from my_boards b join public.groups g on g.id = b.group_id where g.owner = other)
    or exists (select 1 from my_boards b join public.group_members m on m.group_id = b.group_id where m.user_id = other)
    or exists (select 1 from public.invites i, me where (i.invitee = me.id and i.inviter = other) or (i.inviter = me.id and i.invitee = other))
$$;
revoke all on all functions in schema private from public, anon, authenticated;
grant execute on function private.my_group_role(text), private.my_board_role(text), private.knows(uuid) to authenticated;

-- ---------- policies ----------
drop policy "own boards: read" on public.boards;
drop policy "own boards: add" on public.boards;
drop policy "own boards: change" on public.boards;
drop policy "own boards: delete" on public.boards;
create policy "boards: read" on public.boards for select to authenticated using (user_id = (select auth.uid()) or private.my_board_role(id) is not null);
create policy "boards: add" on public.boards for insert to authenticated
  with check (user_id = (select auth.uid()) and (group_id is null or private.my_group_role(group_id) in ('owner', 'editor')));
create policy "boards: delete" on public.boards for delete to authenticated using (user_id = (select auth.uid()));
-- (no update policy: content arrives through save_snapshot, everything else through the functions below)
create policy "history: read" on public.board_history for select to authenticated using (private.my_board_role(board_id) in ('owner', 'editor'));
create policy "people: read" on public.people for select to authenticated using (private.knows(user_id));
create policy "groups: read" on public.groups for select to authenticated using (owner = (select auth.uid()) or private.my_group_role(id) is not null);
create policy "groups: add" on public.groups for insert to authenticated with check (owner = (select auth.uid()));
create policy "groups: rename" on public.groups for update to authenticated using (owner = (select auth.uid())) with check (owner = (select auth.uid()));
create policy "groups: delete" on public.groups for delete to authenticated using (owner = (select auth.uid()));
create policy "group members: read" on public.group_members for select to authenticated using (private.my_group_role(group_id) is not null);
create policy "board members: read" on public.board_members for select to authenticated using (private.my_board_role(board_id) is not null);
create policy "invites: read" on public.invites for select to authenticated
  using (inviter = (select auth.uid()) or invitee = (select auth.uid()) or private.my_board_role(board_id) = 'owner' or private.my_group_role(group_id) = 'owner');
-- public pages: only for boards you may edit, and only the person who made the link manages it
drop policy "own shares: add" on public.shares;
drop policy "own shares: change" on public.shares;
create policy "own shares: add" on public.shares for insert to authenticated with check (user_id = (select auth.uid()) and private.my_board_role(board_id) in ('owner', 'editor'));
create policy "own shares: change" on public.shares for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()) and private.my_board_role(board_id) in ('owner', 'editor'));

-- a page's link works for as long as whoever made it may edit the board
create or replace function public.get_share(share_id text) returns text
language sql stable security definer set search_path = '' as $$
  select html from public.shares s where s.id = share_id and private.board_role(s.board_id, s.user_id) in ('owner', 'editor')
$$;

-- ---------- usernames ----------
create function private.name_free(n text) returns boolean
language sql stable security definer set search_path = '' as $$
  select n ~ '^[a-z0-9_]{3,20}$'
    and n not in ('admin','administrator','support','help','betternotes','better_notes','system','root','owner','moderator','mod','staff','team','everyone','all','me','you','anonymous','unknown','null','undefined','claude','anthropic','official','security')
    and not exists (select 1 from public.people p where p.username = n and p.user_id <> auth.uid())
    and not exists (select 1 from public.username_holds h where h.username = n and h.until > now() and h.user_id <> auth.uid())
$$;
-- 60 lookups per 10 minutes: enough to type names, far too few to try them all
create function private.count_lookup() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  delete from public.username_lookups where user_id = auth.uid() and at < now() - interval '10 minutes';
  if (select count(*) from public.username_lookups where user_id = auth.uid()) >= 60 then
    raise exception 'Too many tries. Wait a few minutes.' using errcode = 'P0001';
  end if;
  insert into public.username_lookups (user_id) values (auth.uid());
end $$;
create function public.username_free(name text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform private.count_lookup();
  return private.name_free(lower(trim(name)));
end $$;
-- null: the name is taken (answered rather than raised: an exception would undo the lookup count)
create function public.set_username(name text, display text default null) returns public.people
language plpgsql security definer set search_path = '' as $$
declare n text := lower(trim(name)); me uuid := auth.uid(); old text; row public.people;
begin
  if me is null then raise exception 'not signed in'; end if;
  if n !~ '^[a-z0-9_]{3,20}$' then raise exception 'Use 3 to 20 letters (a–z), digits or underscores.'; end if;
  perform private.count_lookup();
  if not private.name_free(n) then return null; end if;
  select username into old from public.people where user_id = me;
  if old is not null and old <> n then
    if (select count(*) from public.username_holds where user_id = me and until > now()) >= 5 then raise exception 'You changed your username several times recently. Try again later.'; end if;
    insert into public.username_holds (username, user_id, until) values (old, me, now() + interval '30 days')
      on conflict (username) do update set user_id = me, until = excluded.until;
  end if;
  delete from public.username_holds where username = n and (user_id = me or until <= now());
  insert into public.people (user_id, username, display_name, color) values (me, n, coalesce(left(trim(display), 40), ''), abs(hashtext(me::text)) % 12)
    on conflict (user_id) do update set username = n, display_name = coalesce(left(trim(display), 40), public.people.display_name)
    returning * into row;
  return row;
exception when unique_violation then return null;
end $$;

-- ---------- invites ----------
create function public.invite(p_username text, p_role text, p_board text default null, p_group text default null) returns text -- null, or why not
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); who uuid;
begin
  perform private.count_lookup();
  if p_role not in ('editor', 'viewer') then raise exception 'bad role'; end if;
  if (p_board is null) = (p_group is null) then raise exception 'board or group'; end if;
  if p_board is not null and private.board_role(p_board, me) is distinct from 'owner' then raise exception 'Only the owner can invite people.'; end if;
  if p_group is not null and private.group_role(p_group, me) is distinct from 'owner' then raise exception 'Only the owner can invite people.'; end if;
  if not exists (select 1 from public.people where user_id = me) then raise exception 'Choose a username first (Settings → Account).'; end if;
  select user_id into who from public.people where username = lower(trim(leading '@' from trim(p_username)));
  if who is null then return 'There is no one called @' || lower(trim(leading '@' from trim(p_username))) || '.'; end if;
  if who = me then return 'That is you.'; end if;
  if p_board is not null and exists (select 1 from public.board_members where board_id = p_board and user_id = who) then return 'They are already on this board.'; end if;
  if p_group is not null and exists (select 1 from public.group_members where group_id = p_group and user_id = who) then return 'They are already in this group.'; end if;
  if (select count(*) from public.invites where inviter = me) >= 100 then raise exception 'You have too many invites waiting for an answer.'; end if;
  insert into public.invites (board_id, group_id, inviter, invitee, role) values (p_board, p_group, me, who, p_role)
    on conflict (board_id, group_id, invitee) do update set role = excluded.role, inviter = me;
  return null;
end $$;
create function public.my_invites() returns table (id uuid, kind text, name text, role text, username text, display_name text, boards int, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select i.id, case when i.board_id is null then 'group' else 'board' end, coalesce(nullif(b.name, ''), g.name, 'Untitled'), i.role, p.username, p.display_name,
         (select count(*)::int from public.boards x where x.group_id = g.id), i.created_at
    from public.invites i
    left join public.boards b on b.id = i.board_id
    left join public.groups g on g.id = i.group_id
    left join public.people p on p.user_id = i.inviter
   where i.invitee = auth.uid() order by i.created_at desc
$$;
create function public.answer_invite(p_id uuid, accept boolean) returns text
language plpgsql security definer set search_path = '' as $$
declare i public.invites;
begin
  delete from public.invites where id = p_id and invitee = auth.uid() returning * into i;
  if i.id is null then raise exception 'This invite is no longer there.'; end if;
  if not accept then return null; end if;
  if i.board_id is not null then
    if (select user_id from public.boards where id = i.board_id) = i.invitee then return i.board_id; end if;
    insert into public.board_members (board_id, user_id, role) values (i.board_id, i.invitee, i.role) on conflict (board_id, user_id) do update set role = excluded.role;
    return i.board_id;
  end if;
  if (select owner from public.groups where id = i.group_id) = i.invitee then return null; end if;
  insert into public.group_members (group_id, user_id, role) values (i.group_id, i.invitee, i.role) on conflict (group_id, user_id) do update set role = excluded.role;
  return null;
end $$;
create function public.cancel_invite(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.invites i where i.id = p_id
     and (i.inviter = auth.uid() or private.board_role(i.board_id, auth.uid()) = 'owner' or private.group_role(i.group_id, auth.uid()) = 'owner');
end $$;

-- ---------- people on a board / in a group ----------
create function public.board_people(p_board text) returns table (user_id uuid, role text, via text, username text, display_name text, color int)
language sql stable security definer set search_path = '' as $$
  select x.user_id, x.role, x.via, p.username, p.display_name, p.color
    from private.board_people(p_board) x left join public.people p on p.user_id = x.user_id
   where private.board_role(p_board, auth.uid()) is not null
$$;
create function public.group_people(p_group text) returns table (user_id uuid, role text, username text, display_name text, color int)
language sql stable security definer set search_path = '' as $$
  select x.user_id, x.role, p.username, p.display_name, p.color
    from (select g.owner as user_id, 'owner' as role from public.groups g where g.id = p_group
          union all select m.user_id, m.role from public.group_members m where m.group_id = p_group) x
    left join public.people p on p.user_id = x.user_id
   where private.group_role(p_group, auth.uid()) is not null
$$;
create function public.waiting_invites(p_board text default null, p_group text default null) returns table (id uuid, role text, username text, display_name text)
language sql stable security definer set search_path = '' as $$
  select i.id, i.role, p.username, p.display_name from public.invites i left join public.people p on p.user_id = i.invitee
   where (i.board_id = p_board and private.board_role(p_board, auth.uid()) = 'owner')
      or (i.group_id = p_group and private.group_role(p_group, auth.uid()) = 'owner')
$$;
create function public.set_role(p_user uuid, p_role text, p_board text default null, p_group text default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_role not in ('editor', 'viewer') then raise exception 'bad role'; end if;
  if p_board is not null then
    if private.board_role(p_board, auth.uid()) is distinct from 'owner' then raise exception 'Only the owner can do that.'; end if;
    update public.board_members set role = p_role where board_id = p_board and user_id = p_user;
  else
    if private.group_role(p_group, auth.uid()) is distinct from 'owner' then raise exception 'Only the owner can do that.'; end if;
    update public.group_members set role = p_role where group_id = p_group and user_id = p_user;
  end if;
end $$;
-- remove someone, or leave. Returns the boards whose people changed (so the live server can be told)
create function public.remove_person(p_user uuid, p_board text default null, p_group text default null) returns setof text
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); bids text[];
begin
  if p_board is not null then
    if p_user <> me and private.board_role(p_board, me) is distinct from 'owner' then raise exception 'Only the owner can do that.'; end if;
    if private.board_role(p_board, me) is null then raise exception 'not found'; end if;
    delete from public.board_members where board_id = p_board and user_id = p_user;
    bids := array[p_board];
  else
    if private.group_role(p_group, me) is null then raise exception 'not found'; end if;
    if p_user <> me and private.group_role(p_group, me) <> 'owner' then raise exception 'Only the owner can do that.'; end if;
    if p_user = (select owner from public.groups where id = p_group) then raise exception 'Hand the group to someone else first, or delete it.'; end if;
    select coalesce(array_agg(id), '{}') into bids from public.boards where group_id = p_group;
    delete from public.group_members where group_id = p_group and user_id = p_user;
    update public.boards set group_id = null where group_id = p_group and user_id = p_user; -- their boards go with them
  end if;
  return query select unnest(bids);
end $$;
create function public.move_board(p_board text, p_group text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if private.board_role(p_board, auth.uid()) is distinct from 'owner' then raise exception 'Only the board''s owner can move it.'; end if;
  if p_group is not null and coalesce(private.group_role(p_group, auth.uid()), '') not in ('owner', 'editor') then raise exception 'You can''t add boards to that group.'; end if;
  update public.boards set group_id = p_group where id = p_board;
end $$;
create function public.hand_over_board(p_board text, p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if private.board_role(p_board, me) is distinct from 'owner' then raise exception 'Only the owner can do that.'; end if;
  if private.board_role(p_board, p_user) is null or p_user = me then raise exception 'They need to be on the board first.'; end if;
  update public.boards set user_id = p_user,
         group_id = case when private.group_role(group_id, p_user) in ('owner', 'editor') then group_id end where id = p_board;
  delete from public.board_members where board_id = p_board and user_id = p_user;
  insert into public.board_members (board_id, user_id, role) values (p_board, me, 'editor') on conflict (board_id, user_id) do update set role = 'editor';
end $$;
create function public.hand_over_group(p_group text, p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if private.group_role(p_group, me) is distinct from 'owner' then raise exception 'Only the owner can do that.'; end if;
  if private.group_role(p_group, p_user) is null or p_user = me then raise exception 'They need to be in the group first.'; end if;
  update public.groups set owner = p_user where id = p_group;
  delete from public.group_members where group_id = p_group and user_id = p_user;
  insert into public.group_members (group_id, user_id, role) values (p_group, me, 'editor') on conflict (group_id, user_id) do update set role = 'editor';
end $$;

-- ---------- lists ----------
create function public.my_boards() returns table (id text, name text, updated_at bigint, role text, group_id text, group_name text, owner_name text, mine boolean, shared boolean)
language sql stable security definer set search_path = '' as $$
  with me as (select auth.uid() as uid),
  ids as (select b.id from public.boards b, me where b.user_id = me.uid
          union select m.board_id from public.board_members m, me where m.user_id = me.uid
          union select b.id from public.boards b join public.groups g on g.id = b.group_id, me where g.owner = me.uid
          union select b.id from public.boards b join public.group_members m on m.group_id = b.group_id, me where m.user_id = me.uid)
  select b.id, b.name, b.updated_at, private.board_role(b.id, me.uid),
         case when gr.r is not null then b.group_id end, case when gr.r is not null then g.name end, p.username, b.user_id = me.uid,
         exists (select 1 from public.board_members m where m.board_id = b.id) or exists (select 1 from public.group_members m where m.group_id = b.group_id) or (g.owner is not null and g.owner <> b.user_id)
    from ids join public.boards b on b.id = ids.id cross join me
    left join public.groups g on g.id = b.group_id
    left join public.people p on p.user_id = b.user_id
    cross join lateral (select private.group_role(b.group_id, me.uid) as r) gr
   order by b.updated_at desc
$$;
create function public.my_groups() returns table (id text, name text, role text, people int)
language sql stable security definer set search_path = '' as $$
  select g.id, g.name, private.group_role(g.id, auth.uid()), 1 + (select count(*)::int from public.group_members m where m.group_id = g.id)
    from public.groups g where private.group_role(g.id, auth.uid()) is not null order by lower(g.name)
$$;

-- ---------- for the live sync server (called with the person's own token) ----------
create function public.board_access(p_board text) returns table (user_id uuid, role text, username text, display_name text, color int)
language sql stable security definer set search_path = '' as $$
  select auth.uid(), private.board_role(p_board, auth.uid()), p.username, p.display_name, p.color
    from (select 1) x left join public.people p on p.user_id = auth.uid()
   where auth.uid() is not null
$$;
create function public.save_snapshot(p_board text, p_name text, p_data jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(private.board_role(p_board, auth.uid()), '') not in ('owner', 'editor') then raise exception 'not allowed' using errcode = '42501'; end if;
  update public.boards set name = left(coalesce(p_name, ''), 500), data = p_data, version = version + 1,
         updated_at = (extract(epoch from clock_timestamp()) * 1000)::bigint
   where id = p_board;
end $$;

-- deleting an account: say first what others would lose
create function public.my_shared_boards() returns table (id text, name text)
language sql stable security definer set search_path = '' as $$
  select b.id, b.name from public.boards b where b.user_id = auth.uid() and (select count(*) from private.board_people(b.id)) > 1
$$;

-- ---------- privileges: signed-out visitors get nothing new; signed-in people get exactly this ----------
revoke all on public.people, public.username_holds, public.username_lookups, public.groups, public.group_members, public.board_members, public.invites from anon, authenticated;
revoke all on public.boards from authenticated;
grant select, delete on public.boards to authenticated;
grant insert (id, user_id, name, data, updated_at, group_id) on public.boards to authenticated;
grant select on public.people, public.group_members, public.board_members, public.invites, public.groups to authenticated;
grant insert (id, name, owner), delete, update (name) on public.groups to authenticated;
revoke all on all functions in schema private from public, anon;
do $$
declare f text;
begin
  foreach f in array array[
    'username_free(text)', 'set_username(text, text)', 'invite(text, text, text, text)', 'my_invites()', 'answer_invite(uuid, boolean)', 'cancel_invite(uuid)',
    'board_people(text)', 'group_people(text)', 'waiting_invites(text, text)', 'set_role(uuid, text, text, text)', 'remove_person(uuid, text, text)',
    'move_board(text, text)', 'hand_over_board(text, uuid)', 'hand_over_group(text, uuid)', 'my_boards()', 'my_groups()', 'board_access(text)', 'save_snapshot(text, text, jsonb)', 'my_shared_boards()'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
