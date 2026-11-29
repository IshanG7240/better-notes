import { api, setApi } from "./api";

/**
 * Gets the app its bridge (src/api.ts) before the store loads.
 * Desktop: electron/preload.cjs, plus online boards when the app was built with a cloud. A plain web page: a Supabase
 * account when there is a cloud, else this browser's localStorage. "A cloud" = VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY
 * and VITE_SYNC_URL set at build time; without them the desktop app works entirely on this computer.
 */
export async function ensureApi(root: HTMLElement): Promise<void> {
  const cloud = await import("./web/cloud").then((m) => m.cloudConfig());
  if (api) {
    if (cloud && api.auth) {
      try {
        const { desktopApi } = await import("./web/hybrid");
        setApi(await desktopApi(api, cloud));
      } catch (e) { console.error("online boards are unavailable:", e); } // never in the way of the boards on this computer
    }
    return;
  }
  const env = import.meta.env as Record<string, string | undefined>;
  if (!cloud && env.VITE_SUPABASE_URL && env.VITE_SUPABASE_ANON_KEY) throw new Error("This site isn't set up completely: VITE_SYNC_URL is missing (see docs/web-setup.md).");
  const { makeApi } = await import("./web/backend");
  if (cloud) {
    const { connectCloud } = await import("./web/webcloud");
    setApi(makeApi(await connectCloud(cloud, root)));
  } else {
    const { localBackend } = await import("./web/local");
    setApi(makeApi(localBackend()));
  }
}
