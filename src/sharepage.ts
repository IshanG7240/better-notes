// share.html?s=<id>: shows a board someone shared from the web version.
// The page itself is untrusted (its owner could have put anything in it), so it runs in a sandboxed iframe with an
// opaque origin: its script works, but it can't reach this site's storage (sign-in session, API key) or cookies.
const msg = document.getElementById("msg")!;
const say = (html: string) => { msg.innerHTML = html; };
const id = new URLSearchParams(location.search).get("s") ?? "";
const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
const home = `<a href="./">Better Notes</a>`;

async function main() {
  if (!url || !key) return say(`<p>Sharing isn't set up on this site.</p><p>${home}</p>`);
  if (!/^[0-9a-f]{32}$/.test(id)) return say(`<p>This link looks incomplete. Ask for it again.</p><p>${home}</p>`);
  const r = await fetch(`${url}/rest/v1/rpc/get_share`, {
    method: "POST",
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ share_id: id }),
  });
  if (!r.ok) throw new Error(`server said ${r.status}`);
  const html = (await r.json()) as string | null;
  if (!html) return say(`<p>This board isn't shared any more.</p><p>${home}</p>`);
  const f = document.createElement("iframe");
  f.setAttribute("sandbox", "allow-scripts allow-popups allow-popups-to-escape-sandbox");
  f.title = "Shared board";
  f.srcdoc = html;
  msg.replaceWith(f);
}
main().catch((e) => {
  say(`<p>Couldn't load this board. Check your connection and reload.</p><p style="color:#6a7387;font-size:13px"></p><p>${home}</p>`);
  msg.querySelectorAll("p")[1].textContent = String(e?.message || e);
});
