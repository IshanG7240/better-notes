-- Hosted Supabase projects give new tables and functions wide default privileges (TRUNCATE included, which row level
-- security doesn't cover). Leave exactly what the app uses.
revoke all on public.chats, public.shares, public.profiles, public.board_history from authenticated;
grant select, insert, update, delete on public.chats, public.shares to authenticated;
grant select, insert, update on public.profiles to authenticated;
grant select on public.board_history to authenticated;
revoke all on function public.delete_my_account() from anon;
