import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

/**
 * Security headers for the web version (Cloudflare Pages reads dist/_headers; the desktop app ignores the file).
 * Built from the configured Supabase URL and sync server, so the app may only talk to those and to Anthropic.
 */
function webHeaders(supabaseUrl: string | undefined, syncUrl: string | undefined): Plugin {
  const sb = supabaseUrl ? new URL(supabaseUrl) : null;
  const sync = syncUrl ? new URL(syncUrl) : null;
  const both = (u: URL) => [u.origin, `${u.protocol === "https:" ? "wss" : "ws"}://${u.host}`];
  const connect = ["'self'", "https://api.anthropic.com", ...(sb ? both(sb) : []), ...(sync ? both(sync) : [])].join(" ");
  const common = "default-src 'self'; img-src 'self' data: blob: https:; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
  const app = `${common}; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src ${connect}`;
  // the shared-board page shows an untrusted, self-contained page in a sandboxed iframe (srcdoc inherits this policy),
  // so inline script/style must be allowed here; the sandbox keeps that script away from this site's storage
  const share = `${common}; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'${sb ? " " + sb.origin : ""}`;
  const base = ["  X-Content-Type-Options: nosniff", "  Referrer-Policy: strict-origin-when-cross-origin", "  Permissions-Policy: camera=(), microphone=(), geolocation=()"];
  const text = [
    "/*", ...base, `  Content-Security-Policy: ${app}`,
    ...["/share", "/share.html"].flatMap((p) => [p, "  ! Content-Security-Policy", `  Content-Security-Policy: ${share}`, "  X-Robots-Tag: noindex"]),
    "/assets/*", "  Cache-Control: public, max-age=31536000, immutable",
    "",
  ].join("\n");
  return { name: "web-headers", apply: "build", generateBundle() { this.emitFile({ type: "asset", fileName: "_headers", source: text }); } };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd());
  return {
    base: "./",
    plugins: [react(), webHeaders(env.VITE_SUPABASE_URL, env.VITE_SYNC_URL)],
    server: { port: 5173, strictPort: true },
    build: {
      rollupOptions: {
        // index.html: the app; share.html: the web version's read-only shared-board page
        input: { main: fileURLToPath(new URL("index.html", import.meta.url)), share: fileURLToPath(new URL("share.html", import.meta.url)) },
      },
    },
  };
});
