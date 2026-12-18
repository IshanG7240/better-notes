import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * Who may do what, against a real local database (docs/web-setup.md → Testing):
 *   BN_TEST_URL / BN_TEST_ANON / BN_TEST_SERVICE = a throwaway `supabase start` project. Skipped without them.
 */
const { BN_TEST_URL: url, BN_TEST_ANON: anon, BN_TEST_SERVICE: service } = process.env;
type P = { sb: SupabaseClient; id: string; name: string };
const run = Math.random().toString(36).slice(2, 8);

describe.skipIf(!url)("permissions", () => {
  let admin: SupabaseClient, owner: P, ed: P, view: P, out: P, outsider: SupabaseClient;
  const board = `b${run}`;
  async function person(name: string): Promise<P> {
    const email = `${name}-${run}@example.com`, password = "correct horse " + run;
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error) throw error;
    const sb = createClient(url!, anon!, { auth: { persistSession: false, storageKey: email } });
    const s = await sb.auth.signInWithPassword({ email, password });
    if (s.error) throw s.error;
    return { sb, id: data.user.id, name: `${name}_${run}` };
  }
  const rpc = async (p: P, fn: string, args: Record<string, unknown> = {}) => { const r = await p.sb.rpc(fn, args); if (r.error) throw new Error(r.error.message); return r.data; };
  const role = async (p: P, b = board) => (await rpc(p, "board_access", { p_board: b }))[0].role;
  const join = async (p: P, r: string, args: Record<string, unknown>) => {
    expect(await rpc(owner, "invite", { p_username: p.name, p_role: r, ...args })).toBeNull();
    const [i] = await rpc(p, "my_invites");
    return rpc(p, "answer_invite", { p_id: i.id, accept: true });
  };

  beforeAll(async () => {
    admin = createClient(url!, service!, { auth: { persistSession: false } });
    [owner, ed, view, out] = [await person("owner"), await person("ed"), await person("view"), await person("out")];
    outsider = createClient(url!, anon!, { auth: { persistSession: false, storageKey: "none" } });
    for (const p of [owner, ed, view, out]) expect((await rpc(p, "set_username", { name: p.name, display: "X" })).username).toBe(p.name);
    const { error } = await owner.sb.from("boards").insert({ id: board, name: "B", data: { id: board, nodes: [], edges: [] }, updated_at: 1 });
    expect(error).toBeNull();
  });
  afterAll(async () => { for (const p of [owner, ed, view, out]) await admin.auth.admin.deleteUser(p.id); });

  test("usernames: unique, checked, old one held", async () => {
    expect(await rpc(out, "username_free", { name: owner.name })).toBe(false);
    expect(await rpc(out, "set_username", { name: owner.name.toUpperCase() }).catch(() => "err")).toMatchObject({ username: null });
    await expect(rpc(out, "set_username", { name: "a b" })).rejects.toThrow(/3 to 20/);
    expect((await rpc(out, "set_username", { name: "admin" })).username).toBeNull();
    expect((await rpc(out, "set_username", { name: `x${out.name}`.slice(0, 20) })).username).toBeTruthy();
    expect((await rpc(ed, "set_username", { name: out.name })).username).toBeNull(); // held
    expect((await rpc(out, "set_username", { name: out.name })).username).toBe(out.name); // but its old owner may take it back
  });

  test("a stranger and a signed-out visitor see nothing", async () => {
    expect(await role(out)).toBeNull();
    for (const t of ["boards", "people", "groups", "group_members", "board_members", "invites", "board_history", "shares", "profiles", "chats"]) {
      const a = await outsider.from(t).select("*");
      expect(a.data ?? []).toEqual([]);
      const s = await out.sb.from(t).select("*");
      const rows = (s.data ?? []) as { user_id?: string }[];
      expect(rows.every((r) => r.user_id === out.id)).toBe(true);
    }
    for (const t of ["username_holds", "username_lookups"]) expect((await out.sb.from(t).select("*")).error).toBeTruthy();
    for (const fn of ["my_boards", "my_groups", "my_invites"]) expect((await outsider.rpc(fn)).error).toBeTruthy();
    expect(await rpc(out, "board_people", { p_board: board })).toEqual([]);
    await expect(rpc(out, "save_snapshot", { p_board: board, p_name: "x", p_data: {} })).rejects.toThrow();
    await expect(rpc(out, "invite", { p_username: ed.name, p_role: "editor", p_board: board })).rejects.toThrow(/owner/);
    await expect(rpc(out, "move_board", { p_board: board, p_group: null })).rejects.toThrow();
    await expect(rpc(out, "hand_over_board", { p_board: board, p_user: out.id })).rejects.toThrow();
    await expect(rpc(out, "remove_person", { p_user: owner.id, p_board: board })).rejects.toThrow();
    expect((await out.sb.from("boards").delete().eq("id", board).select()).data).toEqual([]);
    expect((await out.sb.from("board_members").insert({ board_id: board, user_id: out.id, role: "editor" })).error).toBeTruthy();
    expect((await out.sb.from("invites").insert({ board_id: board, inviter: out.id, invitee: out.id, role: "editor" })).error).toBeTruthy();
    expect((await out.sb.from("shares").insert({ board_id: board, html: "x" })).error).toBeTruthy();
    expect((await out.sb.from("boards").insert({ id: board, name: "steal", data: {}, updated_at: 1 })).error).toBeTruthy();
    expect((await out.sb.from("boards").insert({ id: "z" + run, user_id: owner.id, data: {}, updated_at: 1 })).error).toBeTruthy();
  });

  test("invite, accept, roles", async () => {
    expect(await rpc(owner, "invite", { p_username: "nobody_" + run, p_role: "editor", p_board: board })).toMatch(/no one called/);
    expect(await rpc(owner, "invite", { p_username: owner.name, p_role: "editor", p_board: board })).toBe("That is you.");
    expect(await rpc(owner, "invite", { p_username: "@" + ed.name, p_role: "editor", p_board: board })).toBeNull();
    expect(await role(ed)).toBeNull(); // not until accepted
    const [i] = await rpc(ed, "my_invites");
    expect(i).toMatchObject({ kind: "board", name: "B", role: "editor", username: owner.name });
    await expect(rpc(out, "answer_invite", { p_id: i.id, accept: true })).rejects.toThrow();
    await rpc(ed, "answer_invite", { p_id: i.id, accept: true });
    await join(view, "viewer", { p_board: board });
    expect([await role(owner), await role(ed), await role(view)]).toEqual(["owner", "editor", "viewer"]);
    expect((await rpc(ed, "my_boards"))[0]).toMatchObject({ id: board, role: "editor", mine: false, owner_name: owner.name });
    expect((await rpc(view, "board_people", { p_board: board })).length).toBe(3);
  });

  test("editors write, viewers don't, nobody writes around the functions", async () => {
    await rpc(ed, "save_snapshot", { p_board: board, p_name: "B2", p_data: { nodes: [1] } });
    expect((await view.sb.from("boards").select("name").eq("id", board).single()).data).toEqual({ name: "B2" });
    await expect(rpc(view, "save_snapshot", { p_board: board, p_name: "no", p_data: {} })).rejects.toThrow();
    for (const p of [owner, ed, view]) expect((await p.sb.from("boards").update({ name: "x" }).eq("id", board)).error).toBeTruthy();
    expect((await ed.sb.from("boards").delete().eq("id", board).select()).data).toEqual([]);
    expect((await ed.sb.from("board_history").select("*").eq("board_id", board)).data!.length).toBe(1);
    expect((await view.sb.from("board_history").select("*").eq("board_id", board)).data!.length).toBe(0);
    expect((await view.sb.from("shares").insert({ board_id: board, html: "x" })).error).toBeTruthy();
    await expect(rpc(ed, "set_role", { p_user: view.id, p_role: "editor", p_board: board })).rejects.toThrow();
    await expect(rpc(ed, "remove_person", { p_user: view.id, p_board: board })).rejects.toThrow();
    await expect(rpc(view, "invite", { p_username: out.name, p_role: "viewer", p_board: board })).rejects.toThrow();
  });

  test("versions: editors keep and read them, viewers and strangers don't", async () => {
    const list = async (p: P) => (await p.sb.from("board_history").select("saved_at,at:data->updatedAt").eq("board_id", board).order("saved_at", { ascending: false })).data!;
    const before = (await list(ed)).length;
    const keep = (p: P, data: unknown) => rpc(p, "keep_version", { p_board: board, p_name: "Kept", p_data: data });
    await keep(ed, { id: "other", updatedAt: 123, nodes: [2] });
    const after = await list(ed);
    expect(after.length).toBe(before + 1);
    expect(after[0]).toMatchObject({ at: 123 });
    const got = await ed.sb.from("board_history").select("data").eq("board_id", board).eq("saved_at", (after[0] as { saved_at: number }).saved_at).single();
    expect(got.data!.data).toMatchObject({ id: board, name: "Kept", nodes: [2] });
    await keep(owner, { nodes: [3] }); // too soon after the last one: skipped
    expect((await list(owner)).length).toBe(before + 1);
    expect((await list(view)).length).toBe(0);
    expect((await list(out)).length).toBe(0);
    await expect(keep(view, {})).rejects.toThrow(/not allowed/);
    await expect(keep(out, {})).rejects.toThrow(/not allowed/);
    await expect(keep(ed, [1])).rejects.toThrow();
    expect((await outsider.rpc("keep_version", { p_board: board, p_name: "x", p_data: {} })).error).toBeTruthy();
    expect((await ed.sb.from("board_history").insert({ board_id: board, saved_at: 1, data: {} })).error).toBeTruthy();
    expect((await owner.sb.from("board_history").delete().eq("board_id", board)).error).toBeTruthy();
  });

  test("removing someone ends their access and their public link", async () => {
    const s = await ed.sb.from("shares").insert({ board_id: board, html: "<p>hi</p>" }).select("id").single();
    expect((await outsider.rpc("get_share", { share_id: s.data!.id })).data).toBe("<p>hi</p>");
    expect(await rpc(owner, "remove_person", { p_user: ed.id, p_board: board })).toEqual([board]);
    expect(await role(ed)).toBeNull();
    expect((await outsider.rpc("get_share", { share_id: s.data!.id })).data).toBeNull();
    await expect(rpc(ed, "save_snapshot", { p_board: board, p_name: "x", p_data: {} })).rejects.toThrow();
    await rpc(view, "remove_person", { p_user: view.id, p_board: board }); // leaving
    expect(await role(view)).toBeNull();
    await expect(rpc(owner, "remove_person", { p_user: owner.id, p_board: "nope" })).rejects.toThrow();
  });

  test("groups: everyone in it reaches every board in it", async () => {
    const g = await owner.sb.from("groups").insert({ name: "Team" }).select("id").single();
    const gid = g.data!.id;
    await expect(rpc(out, "move_board", { p_board: board, p_group: gid })).rejects.toThrow();
    await join(ed, "editor", { p_group: gid });
    await join(view, "viewer", { p_group: gid });
    expect(await role(ed)).toBeNull();
    await rpc(owner, "move_board", { p_board: board, p_group: gid });
    expect([await role(ed), await role(view), await role(out)]).toEqual(["editor", "viewer", null]);
    // an editor brings a board of theirs; the group's owner can edit it, only they can move it
    const mine = "e" + run;
    expect((await ed.sb.from("boards").insert({ id: mine, name: "mine", data: {}, updated_at: 1, group_id: gid })).error).toBeNull();
    expect((await view.sb.from("boards").insert({ id: "v" + run, name: "v", data: {}, updated_at: 1, group_id: gid })).error).toBeTruthy();
    expect((await out.sb.from("boards").insert({ id: "o" + run, name: "o", data: {}, updated_at: 1, group_id: gid })).error).toBeTruthy();
    expect(await role(owner, mine)).toBe("editor");
    await expect(rpc(owner, "move_board", { p_board: mine, p_group: null })).rejects.toThrow();
    expect((await rpc(view, "group_people", { p_group: gid })).length).toBe(3);
    expect(await rpc(out, "group_people", { p_group: gid })).toEqual([]);
    expect((await ed.sb.from("groups").update({ name: "hax" }).eq("id", gid).select()).data).toEqual([]);
    expect((await owner.sb.from("groups").update({ owner: ed.id }).eq("id", gid)).error).toBeTruthy();
    // a direct viewer role plus a group editor role: the stronger one counts
    await join(view, "editor", { p_board: board });
    expect(await role(view)).toBe("editor");
    // leaving takes their boards along
    await rpc(ed, "remove_person", { p_user: ed.id, p_group: gid });
    expect(await role(ed)).toBeNull();
    expect(await role(owner, mine)).toBeNull();
    expect(await role(view, mine)).toBeNull();
    await expect(rpc(owner, "remove_person", { p_user: owner.id, p_group: gid })).rejects.toThrow(/Hand/);
    // handing over
    await rpc(owner, "hand_over_group", { p_group: gid, p_user: view.id });
    expect((await rpc(view, "my_groups"))[0].role).toBe("owner");
    expect((await rpc(owner, "my_groups"))[0].role).toBe("editor");
    await rpc(owner, "hand_over_board", { p_board: board, p_user: view.id });
    expect([await role(owner), await role(view)]).toEqual(["editor", "owner"]);
    // deleting the group leaves the boards with their owners
    expect((await view.sb.from("groups").delete().eq("id", gid).select()).data!.length).toBe(1);
    expect(await role(view)).toBe("owner");
  });

  test("invite links: only the owner makes them, joining is opt-in, removing someone ends the link", async () => {
    const b = "l" + run, made = await owner.sb.from("boards").insert({ id: b, name: "Linked", data: {}, updated_at: 1 });
    expect(made.error).toBeNull();
    for (const p of [ed, out]) await expect(rpc(p, "set_link", { p_role: "editor", p_board: b })).rejects.toThrow(/owner/);
    expect(await rpc(owner, "get_link", { p_board: b })).toEqual([]);
    await expect(rpc(owner, "set_link", { p_role: "owner", p_board: b })).rejects.toThrow();
    await expect(rpc(owner, "set_link", { p_role: "viewer" })).rejects.toThrow();
    const t = await rpc(owner, "set_link", { p_role: "viewer", p_board: b });
    expect(t).toMatch(/^[0-9a-f]{32}$/);
    expect(await rpc(owner, "get_link", { p_board: b })).toEqual([{ token: t, role: "viewer" }]);
    for (const p of [ed, out]) expect(await rpc(p, "get_link", { p_board: b })).toEqual([]);
    for (const sb of [out.sb, outsider]) expect((await sb.from("links").select("*")).error).toBeTruthy();
    for (const f of ["peek_link", "join_link"]) expect((await outsider.rpc(f, { p_token: t })).error).toBeTruthy();
    // looking changes nothing
    expect((await rpc(out, "peek_link", { p_token: t }))[0]).toMatchObject({ kind: "board", id: b, name: "Linked", role: "viewer", username: owner.name, mine: null });
    expect(await role(out, b)).toBeNull();
    expect(await rpc(out, "peek_link", { p_token: "0".repeat(32) })).toEqual([]);
    expect(await rpc(out, "join_link", { p_token: "0".repeat(32) })).toBeNull();
    expect(await rpc(out, "join_link", { p_token: t })).toBe(b);
    expect(await role(out, b)).toBe("viewer");
    // the same link may give more later; who is there already keeps their role
    expect(await rpc(owner, "set_link", { p_role: "editor", p_board: b })).toBe(t);
    await rpc(out, "join_link", { p_token: t });
    expect(await role(out, b)).toBe("viewer");
    await rpc(ed, "join_link", { p_token: t });
    expect(await role(ed, b)).toBe("editor");
    expect(await rpc(owner, "join_link", { p_token: t })).toBe(b);
    expect((await rpc(owner, "board_people", { p_board: b })).length).toBe(3);
    // leaving keeps the link, being removed ends it
    await rpc(ed, "remove_person", { p_user: ed.id, p_board: b });
    expect((await rpc(owner, "get_link", { p_board: b })).length).toBe(1);
    await rpc(owner, "remove_person", { p_user: out.id, p_board: b });
    expect(await rpc(owner, "get_link", { p_board: b })).toEqual([]);
    expect(await rpc(out, "join_link", { p_token: t })).toBeNull();
    expect(await role(out, b)).toBeNull();
    const t2 = await rpc(owner, "set_link", { p_role: "viewer", p_board: b });
    expect(t2).not.toBe(t);
    expect(await rpc(owner, "set_link", { p_role: null, p_board: b })).toBeNull();
    expect(await rpc(out, "peek_link", { p_token: t2 })).toEqual([]);
    // groups the same way
    const gid = (await owner.sb.from("groups").insert({ name: "Linked group" }).select("id").single()).data!.id;
    const g = await rpc(owner, "set_link", { p_role: "editor", p_group: gid });
    expect(await rpc(out, "join_link", { p_token: g })).toBe(gid);
    await rpc(owner, "move_board", { p_board: b, p_group: gid });
    expect(await role(out, b)).toBe("editor");
    await expect(rpc(out, "set_link", { p_role: "editor", p_group: gid })).rejects.toThrow(/owner/);
    await rpc(owner, "remove_person", { p_user: out.id, p_group: gid });
    expect(await rpc(out, "join_link", { p_token: g })).toBeNull();
    expect(await role(out, b)).toBeNull();
  });

  test("lookups are limited, failed invites included", async () => {
    let stopped = false;
    for (let i = 0; i < 70 && !stopped; i++) {
      const r = await out.sb.rpc("invite", { p_username: `guess_${i}`, p_role: "viewer", p_board: board });
      if (/Too many/.test(r.error?.message ?? "")) stopped = true;
    }
    expect(stopped).toBe(false); // (refused as not the owner before any lookup)
    for (let i = 0; i < 70 && !stopped; i++) {
      const r = await out.sb.rpc("set_username", { name: owner.name });
      if (/Too many/.test(r.error?.message ?? "")) stopped = true;
    }
    expect(stopped).toBe(true);
  });
});
