/**
 * The app's bridge to wherever things are kept. On the desktop window.api (electron/preload.cjs) is frozen, so it can't
 * be extended with online boards: everything goes through this instead, set once by ensureApi() before the app loads.
 */
export type Api = Window["api"];
export let api: Api = (globalThis as { window?: { api?: Api } }).window?.api as Api;
export const setApi = (a: Api) => { api = a; };
