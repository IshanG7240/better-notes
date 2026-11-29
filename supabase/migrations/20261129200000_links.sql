-- Invite links: whoever is signed in and has the link can join the board or group with the role its owner chose.
-- The table is out of reach of the API; only the functions below read and write it.
create table public.links (
  token      text primary key default replace(gen_random_uuid()::text, '-', ''),
  board_id   text unique references public.boards on delete cascade,
  group_id   text unique references public.groups on delete cascade,
  role       text not null check (role in ('editor', 'viewer')),
  created_at timestamptz not null default now(),
  check ((board_id is null) <> (group_id is null))
);
alter table public.links enable row level security;
revoke all on public.links from anon, authenticated;

create function private.owns(p_board text, p_group text) returns boolean
language sql stable security definer set search_path = '' as $$
  select (p_board is null) <> (p_group is null)
     and coalesce(case when p_board is not null then private.board_role(p_board, auth.uid()) else private.group_role(p_group, auth.uid()) end, '') = 'owner'
$$;
create function public.get_link(p_board text default null, p_group text default null) returns table (token text, role text)
language sql stable security definer set search_path = '' as $$
  select l.token, l.role from public.links l where private.owns(p_board, p_group) and (l.board_id = p_board or l.group_id = p_group)
$$;
-- a role: make the link, or change what it gives; null: turn it off (the next one is a different link)
create function public.set_link(p_role text, p_board text default null, p_group text default null) returns text
language plpgsql security definer set search_path = '' as $$
declare t text;
begin
  if not private.owns(p_board, p_group) then raise exception 'Only the owner can do that.'; end if;
  if p_role is null then delete from public.links l where l.board_id = p_board or l.group_id = p_group; return null; end if;
  if p_role not in ('editor', 'viewer') then raise exception 'bad role'; end if;
  if not exists (select 1 from public.people where user_id = auth.uid()) then raise exception 'Choose a username first (Settings → Account).'; end if;
  update public.links l set role = p_role where l.board_id = p_board or l.group_id = p_group returning l.token into t;
  if t is null then insert into public.links (board_id, group_id, role) values (p_board, p_group, p_role) returning links.token into t; end if;
  return t;
end $$;
-- what a link leads to, before joining (no rows: it doesn't work any more)
create function public.peek_link(p_token text) returns table (kind text, id text, name text, role text, username text, display_name text, boards int, mine text)
language plpgsql security definer set search_path = '' as $$
begin
  perform private.count_lookup();
  return query
    select case when l.board_id is null then 'group' else 'board' end, coalesce(l.board_id, l.group_id), coalesce(nullif(b.name, ''), g.name, 'Untitled'), l.role, p.username, p.display_name,
           (select count(*)::int from public.boards x where x.group_id = g.id),
           case when l.board_id is not null then private.board_role(l.board_id, auth.uid()) else private.group_role(l.group_id, auth.uid()) end
      from public.links l
      left join public.boards b on b.id = l.board_id
      left join public.groups g on g.id = l.group_id
      left join public.people p on p.user_id = coalesce(b.user_id, g.owner)
     where l.token = p_token;
end $$;
-- null: the link doesn't work any more (answered rather than raised: an exception would undo the lookup count)
create function public.join_link(p_token text) returns text
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); l public.links;
begin
  perform private.count_lookup();
  select * into l from public.links where token = p_token;
  if l.token is null then return null; end if;
  if not exists (select 1 from public.people where user_id = me) then raise exception 'Choose a username first (Settings → Account).'; end if;
  -- someone already there keeps the role the owner gave them
  if l.board_id is not null then
    if coalesce(private.board_role(l.board_id, me), '') in ('owner', 'editor') then return l.board_id; end if;
    if (select count(*) from public.board_members where board_id = l.board_id) >= 200 then raise exception 'This board is full.'; end if;
    insert into public.board_members (board_id, user_id, role) values (l.board_id, me, l.role) on conflict (board_id, user_id) do nothing;
    delete from public.invites where board_id = l.board_id and invitee = me;
    return l.board_id;
  end if;
  if private.group_role(l.group_id, me) is not null then return l.group_id; end if;
  if (select count(*) from public.group_members where group_id = l.group_id) >= 200 then raise exception 'This group is full.'; end if;
  insert into public.group_members (group_id, user_id, role) values (l.group_id, me, l.role) on conflict (group_id, user_id) do nothing;
  delete from public.invites where group_id = l.group_id and invitee = me;
  return l.group_id;
end $$;

-- someone who was removed must not come back through the link: it stops working
create or replace function public.remove_person(p_user uuid, p_board text default null, p_group text default null) returns setof text
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); bids text[];
begin
  if p_board is not null then
    if p_user <> me and private.board_role(p_board, me) is distinct from 'owner' then raise exception 'Only the owner can do that.'; end if;
    if private.board_role(p_board, me) is null then raise exception 'not found'; end if;
    delete from public.board_members where board_id = p_board and user_id = p_user;
    if p_user <> me then delete from public.links where board_id = p_board; end if;
    bids := array[p_board];
  else
    if private.group_role(p_group, me) is null then raise exception 'not found'; end if;
    if p_user <> me and private.group_role(p_group, me) <> 'owner' then raise exception 'Only the owner can do that.'; end if;
    if p_user = (select owner from public.groups where id = p_group) then raise exception 'Hand the group to someone else first, or delete it.'; end if;
    select coalesce(array_agg(id), '{}') into bids from public.boards where group_id = p_group;
    delete from public.group_members where group_id = p_group and user_id = p_user;
    if p_user <> me then delete from public.links where group_id = p_group; end if;
    update public.boards set group_id = null where group_id = p_group and user_id = p_user; -- their boards go with them
  end if;
  return query select unnest(bids);
end $$;

revoke all on function private.owns(text, text) from public, anon, authenticated;
do $$
declare f text;
begin
  foreach f in array array['get_link(text, text)', 'set_link(text, text, text)', 'peek_link(text)', 'join_link(text)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
