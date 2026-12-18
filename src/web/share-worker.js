// Cloudflare Pages worker, built into dist/_worker.js and run only for /share: a snapshot's text goes into the page
// itself, so readers that run no script (ChatGPT, Claude and other assistants) can read it. ?format=md: only the text.
const SUPABASE_URL = "__SB_URL__", SUPABASE_KEY = "__SB_KEY__";

const str = (v) => (typeof v === "string" ? v : "");
const line = (v) => str(v).replace(/\s+/g, " ").trim();

/** Markdown from the board data inside a snapshot page; null if there is none. */
export function boardText(html) {
  const m = /^const D=(\{.*\});?\s*$/m.exec(html);
  if (!m) return null;
  let D;
  try { D = JSON.parse(m[1]); } catch { return null; }
  const nodes = (Array.isArray(D.nodes) ? D.nodes : []).filter(Boolean).sort((a, b) => a.y - b.y || a.x - b.x);
  const frames = nodes.filter((n) => n.type === "frame"), cards = nodes.filter((n) => n.type === "card");
  const area = (f) => f.w * f.h;
  // a frame belongs to the smallest larger frame around its middle; a card says which frame holds it
  const around = (f) => frames.filter((o) => area(o) > area(f) && f.x + f.w / 2 >= o.x && f.x + f.w / 2 <= o.x + o.w && f.y + f.h / 2 >= o.y && f.y + f.h / 2 <= o.y + o.h)
    .sort((a, b) => area(a) - area(b))[0]?.id ?? "";
  const ids = new Set(frames.map((f) => f.id));
  const out = [`# ${line(D.name) || "Board"}`];
  const hashes = (n) => "#".repeat(Math.min(6, n));
  const card = (c, depth) => {
    out.push("", `${hashes(depth)} ${line(c.title) || "Untitled"}${c.kind && c.kind !== "idea" ? ` (${line(c.kind)})` : ""}`);
    if (str(c.bullets).trim()) out.push(str(c.bullets).trimEnd());
  };
  const frame = (f, depth) => {
    out.push("", `${hashes(depth)} Frame: ${line(f.title) || "Untitled"}`);
    cards.filter((c) => c.parent === f.id).forEach((c) => card(c, depth + 1));
    frames.filter((o) => around(o) === f.id).forEach((o) => frame(o, depth + 1));
  };
  cards.filter((c) => !ids.has(c.parent)).forEach((c) => card(c, 2));
  frames.filter((f) => !around(f)).forEach((f) => frame(f, 2));
  const names = new Map(nodes.map((n) => [n.id, n.type === "frame" ? `frame "${line(n.title) || "Untitled"}"` : line(n.title) || "Untitled"]));
  const links = (Array.isArray(D.edges) ? D.edges : []).filter((e) => e && names.has(e.s) && names.has(e.t));
  if (links.length) out.push("", "## Connections", ...links.map((e) => `- ${names.get(e.s)} -> ${names.get(e.t)}${line(e.label) ? `: ${line(e.label)}` : ""}`));
  return out.join("\n") + "\n";
}

async function snapshot(id) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/get_share`, {
    method: "POST",
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ share_id: id }),
  });
  if (!r.ok) return null;
  const html = await r.json();
  return typeof html === "string" ? boardText(html) : null;
}

// the board's words are someone else's: always escaped before they go into a page of this site
const esc = (t) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/share" && url.pathname !== "/share.html") return env.ASSETS.fetch(request);
    const id = url.searchParams.get("s") ?? "";
    const text = /^[0-9a-f]{32}$/.test(id) ? await snapshot(id).catch(() => null) : null;
    if (url.searchParams.get("format") === "md") {
      return new Response(text ?? "This board isn't shared any more, or the link is incomplete.\n", {
        status: text ? 200 : 404,
        headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff", "x-robots-tag": "noindex", "cache-control": "no-store" },
      });
    }
    const page = await env.ASSETS.fetch(request);
    if (!text || !page.ok || !page.headers.get("content-type")?.includes("text/html")) return page;
    const body = (await page.text()).replace("<body>", () => `<body>\n<article class="as-text"><pre>${esc(text)}</pre></article>`);
    const headers = new Headers(page.headers); // (the site's security headers stay)
    headers.delete("content-length");
    headers.delete("etag");
    headers.set("cache-control", "no-store");
    return new Response(body, { status: page.status, headers });
  },
};
