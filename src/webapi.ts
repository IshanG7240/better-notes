/**
 * Makes sure `window.api` exists before the app loads. In the desktop app electron/preload.cjs provides it; as a plain
 * web page it is built here, on top of a Supabase account (when VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY are set
 * at build time) or, without them, this browser's localStorage.
 */
export async function ensureApi(root: HTMLElement): Promise<void> {
  if (window.api) return;
  const { makeApi } = await import("./web/backend");
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  if (url && key) {
    const { connectCloud } = await import("./web/cloud");
    window.api = makeApi(await connectCloud(url, key, root));
  } else {
    const { localBackend } = await import("./web/local");
    window.api = makeApi(localBackend());
  }
}
