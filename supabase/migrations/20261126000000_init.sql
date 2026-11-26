-- Better Notes web version: everything a signed-in user owns.
-- Security model: row level security on every table; a user can only ever see or change rows with their own user_id.
-- The browser talks to these tables directly (no server code), so these policies ARE the access control.

-- ---------- boards ----------
create table public.boards (
  user_id    uuid   not null default auth.uid() references auth.users on delete cascade,
  id         text   not null check (id ~ '^[A-Za-z0-9_-]{1,64}$'),
  name       text   not null default '' check (length(name) <= 500),
  grp        text   check (length(grp) <= 40),           -- board group (the assistant may look across boards of one group)
  data       jsonb  not null check (pg_column_size(data) <= 5000000),
  version    int    not null default 1,                   -- bumped on every save; a save from a stale copy is refused
  updated_at bigint not null,                             -- ms since epoch, as the app uses it
  primary key (user_id, id)
);
alter table public.boards enable row level security;
create policy "own boards: read"   on public.boards for select to authenticated using (user_id = (select auth.uid()));
create policy "own boards: add"    on public.boards for insert to authenticated with check (user_id = (select auth.uid()));
create policy "own boards: change" on public.boards for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own boards: delete" on public.boards for delete to authenticated using (user_id = (select auth.uid()));

-- ---------- board history: older versions, at most one per 10 minutes, newest 48 kept (same as the desktop app) ----------
create table public.board_history (
  user_id  uuid   not null references auth.users on delete cascade,
  board_id text   not null,
  saved_at bigint not null,
  data     jsonb  not null,
  primary key (user_id, board_id, saved_at),
  foreign key (user_id, board_id) references public.boards (user_id, id) on delete cascade
);
alter table public.board_history enable row level security;
create policy "own history: read" on public.board_history for select to authenticated using (user_id = (select auth.uid()));

create function public.boards_keep_history() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  now_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  last_ms bigint;
begin
  if old.data is distinct from new.data then
    select max(saved_at) into last_ms from public.board_history where user_id = old.user_id and board_id = old.id;
    if last_ms is null or now_ms - last_ms >= 600000 then
      insert into public.board_history (user_id, board_id, saved_at, data) values (old.user_id, old.id, now_ms, old.data);
      delete from public.board_history h
       where h.user_id = old.user_id and h.board_id = old.id
         and h.saved_at not in (select saved_at from public.board_history
                                 where user_id = old.user_id and board_id = old.id
                                 order by saved_at desc limit 48);
    end if;
  end if;
  return new;
end $$;
create trigger boards_keep_history before update on public.boards for each row execute function public.boards_keep_history();

-- ---------- per-board chat logs (the assistant panel's history) ----------
create table public.chats (
  user_id  uuid  not null default auth.uid() references auth.users on delete cascade,
  board_id text  not null check (board_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  data     jsonb not null default '{}' check (pg_column_size(data) <= 2000000),
  primary key (user_id, board_id)
);
alter table public.chats enable row level security;
create policy "own chats: read"   on public.chats for select to authenticated using (user_id = (select auth.uid()));
create policy "own chats: add"    on public.chats for insert to authenticated with check (user_id = (select auth.uid()));
create policy "own chats: change" on public.chats for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own chats: delete" on public.chats for delete to authenticated using (user_id = (select auth.uid()));

-- ---------- per-user settings, preferences and AI usage totals (never the API key: that stays in the browser) ----------
create table public.profiles (
  user_id  uuid  primary key default auth.uid() references auth.users on delete cascade,
  settings jsonb not null default '{}' check (pg_column_size(settings) <= 100000),
  prefs    jsonb not null default '{}' check (pg_column_size(prefs) <= 100000),
  usage    jsonb not null default '{}' check (pg_column_size(usage) <= 500000)
);
alter table public.profiles enable row level security;
create policy "own profile: read"   on public.profiles for select to authenticated using (user_id = (select auth.uid()));
create policy "own profile: add"    on public.profiles for insert to authenticated with check (user_id = (select auth.uid()));
create policy "own profile: change" on public.profiles for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- ---------- shared read-only pages ----------
-- One link per board; sharing again updates the same link. Anyone with the link can view, nobody can list them:
-- the table itself is owner-only, and visitors go through get_share(id), which returns one page by its unguessable id.
create table public.shares (
  id         text   primary key default replace(gen_random_uuid()::text, '-', ''),  -- 122 random bits
  user_id    uuid   not null default auth.uid() references auth.users on delete cascade,
  board_id   text   not null,
  html       text   not null check (length(html) <= 5000000),
  updated_at timestamptz not null default now(),
  unique (user_id, board_id),
  foreign key (user_id, board_id) references public.boards (user_id, id) on delete cascade
);
alter table public.shares enable row level security;
create policy "own shares: read"   on public.shares for select to authenticated using (user_id = (select auth.uid()));
create policy "own shares: add"    on public.shares for insert to authenticated with check (user_id = (select auth.uid()));
create policy "own shares: change" on public.shares for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own shares: delete" on public.shares for delete to authenticated using (user_id = (select auth.uid()));

create function public.get_share(share_id text) returns text
language sql stable security definer set search_path = '' as $$
  select html from public.shares where id = share_id
$$;
revoke all on function public.get_share(text) from public;
grant execute on function public.get_share(text) to anon, authenticated;

-- ---------- delete my account (and, through the cascades, everything above) ----------
create function public.delete_my_account() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  delete from auth.users where id = auth.uid();
end $$;
revoke all on function public.delete_my_account() from public;
grant execute on function public.delete_my_account() to authenticated;

-- trigger function is not meant to be called directly
revoke all on function public.boards_keep_history() from public, anon, authenticated;

-- ---------- table privileges ----------
-- Newer Supabase projects don't expose tables to the API by default, so grant exactly what the app uses.
-- Signed-out visitors (anon) get no table access at all; they can only call get_share().
grant select, insert, update, delete on public.boards, public.chats, public.shares to authenticated;
grant select, insert, update on public.profiles to authenticated;
grant select on public.board_history to authenticated;
-- (older projects grant everything to anon by default; row level security already blocks it, this makes it explicit)
revoke all on public.boards, public.chats, public.shares, public.profiles, public.board_history from anon;
