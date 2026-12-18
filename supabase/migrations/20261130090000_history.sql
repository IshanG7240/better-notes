-- Version history: older versions reach further back (the newest 48, then one a day for 30 days), and whoever restores
-- an old version first keeps what is there.

create function private.prune_history(p_board text) returns void language sql security definer set search_path = '' as $$
  delete from public.board_history h
   where h.board_id = p_board
     and h.saved_at not in (select saved_at from public.board_history where board_id = p_board order by saved_at desc limit 48)
     and h.saved_at not in (
       select max(saved_at) from public.board_history
        where board_id = p_board and saved_at >= (extract(epoch from clock_timestamp()) * 1000)::bigint - 30 * 86400000::bigint
        group by saved_at / 86400000)
$$;
revoke all on function private.prune_history(text) from public, anon, authenticated;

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
      perform private.prune_history(old.id);
    end if;
  end if;
  return new;
end $$;

-- one more version, given by the app (the database's own copy of a board can be some seconds behind the live one)
create function public.keep_version(p_board text, p_name text, p_data jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  now_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  if coalesce(private.board_role(p_board, auth.uid()), '') not in ('owner', 'editor') then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_data is null or jsonb_typeof(p_data) <> 'object' or pg_column_size(p_data) > 5000000 then raise exception 'not a board'; end if;
  -- at most one in 10 seconds, so the list can't be flooded quickly
  if exists (select 1 from public.board_history where board_id = p_board and saved_at > now_ms - 10000
              and data ->> 'kept' = 'true') then return; end if;
  insert into public.board_history (board_id, saved_at, data)
  values (p_board, now_ms, p_data || jsonb_build_object('id', p_board, 'name', left(coalesce(p_name, ''), 500), 'kept', true))
  on conflict do nothing;
  perform private.prune_history(p_board);
end $$;
revoke all on function public.keep_version(text, text, jsonb) from public, anon;
grant execute on function public.keep_version(text, text, jsonb) to authenticated;
