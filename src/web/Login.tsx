import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { waitingJoin } from "../collab/joinlink";

/** Which sign-in options to offer: VITE_AUTH_PROVIDERS, e.g. "google,github,email" (the default). */
const PROVIDERS = String(import.meta.env.VITE_AUTH_PROVIDERS || "google,github,email").split(",").map((s) => s.trim()).filter(Boolean);
const NAMES: Record<string, string> = { google: "Google", github: "GitHub", gitlab: "GitLab", azure: "Microsoft", apple: "Apple", discord: "Discord" };
const back = () => location.origin + location.pathname;

/** Shows the sign-in screen until there is a session. OAuth and email links come back as a fresh page load. */
export function showLogin(sb: SupabaseClient, root: HTMLElement, initialError: string | null): Promise<Session> {
  return new Promise((resolve) => {
    const r = createRoot(root);
    const { data: sub } = sb.auth.onAuthStateChange((_ev, s) => {
      if (!s) return;
      sub.subscription.unsubscribe();
      r.unmount();
      resolve(s);
    });
    r.render(<Login sb={sb} initialError={initialError} />);
  });
}

/** The desktop app's sign-in, over the board: the browser does the signing in and comes back to the app. */
export function overlayLogin(sb: SupabaseClient, auth: NonNullable<Window["api"]["auth"]>, done: () => void) {
  if (document.querySelector(".login-over")) return;
  const el = document.createElement("div");
  el.className = "overlay login-over";
  document.body.append(el);
  const r = createRoot(el);
  const close = () => { off(); sub.subscription.unsubscribe(); r.unmount(); el.remove(); };
  const off = auth.onCode(async ({ code, error }) => {
    if (!code) return render(error || "Sign-in didn't work.");
    const res = await sb.auth.exchangeCodeForSession(code);
    if (res.error) render(res.error.message);
  });
  const { data: sub } = sb.auth.onAuthStateChange((ev, s) => { if (ev === "SIGNED_IN" && s) { close(); done(); } });
  const render = (error: string | null) => r.render(<Login key={error ?? ""} sb={sb} initialError={error} auth={auth} onClose={close} />);
  render(null);
}

function Login({ sb, initialError, auth, onClose }: { sb: SupabaseClient; initialError: string | null; auth?: NonNullable<Window["api"]["auth"]>; onClose?: () => void }) {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState(initialError);
  const oauth = PROVIDERS.filter((p) => p !== "email");
  const run = async (fn: () => Promise<string | null | undefined>) => {
    setBusy(true);
    setError(null);
    try { const e = await fn(); if (e) setError(e); } catch (e) { setError((e as Error).message || String(e)); } finally { setBusy(false); }
  };

  const go = (provider: string) => run(async () => {
    const redirectTo = auth ? await auth.listen() : back();
    const { data, error } = await sb.auth.signInWithOAuth({ provider: provider as "google", options: { redirectTo, skipBrowserRedirect: !!auth } });
    if (error) return error.message;
    if (auth && data.url) { await auth.open(data.url); setWaiting(true); }
  });
  const mail = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;
    void run(async () => {
      const { error } = await sb.auth.signInWithOtp({ email: email.trim(), options: { emailRedirectTo: auth ? await auth.listen() : back() } });
      if (error) return error.message;
      setSent(true);
    });
  };
  const check = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => (await sb.auth.verifyOtp({ email: email.trim(), token: code.trim(), type: "email" })).error?.message);
  };

  return (
    <div className="login">
      <div className="login-card glass">
        <h1>{auth ? "Work together" : "Better Notes"}</h1>
        <p className="login-sub">{auth ? "Sign in to copy boards to the cloud and work on them with others. The boards on this computer stay here unless you copy one yourself." : waitingJoin() ? "Someone shared a board with you. Sign in to open it." : "A freeform thinking canvas. Sign in to keep your boards in your account and open them anywhere."}</p>
        {waiting ? <p className="login-sent">Finish signing in in your browser, then come back here.</p> : oauth.map((p) => (
          <button key={p} className="login-btn" disabled={busy} onClick={() => go(p)}>Continue with {NAMES[p] ?? p}</button>
        ))}
        {PROVIDERS.includes("email") && !waiting && (sent ? (
          <form onSubmit={check}>
            <p className="login-sent">Check <b>{email}</b> and open the sign-in link {auth ? "on this computer" : "in this browser"}, or type the code from the email:</p>
            <input inputMode="numeric" autoComplete="one-time-code" placeholder="Code" value={code} onChange={(e) => setCode(e.target.value)} disabled={busy} />
            <button className="login-btn primary" disabled={busy || code.trim().length < 6}>Sign in</button>
          </form>
        ) : (
          <form onSubmit={mail}>
            {oauth.length > 0 && <div className="login-or">or</div>}
            <input type="email" required placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} disabled={busy} />
            <button className="login-btn primary" disabled={busy || !email.trim()}>Email me a sign-in link</button>
          </form>
        ))}
        {error && <p className="login-error">{error}</p>}
        {onClose ? <button className="quiet" onClick={onClose}>Not now</button> : (
          <p className="login-foot">
            <a href="privacy.html" target="_blank" rel="noreferrer">Privacy</a> · <a href="https://github.com/IshanG7240/better-notes" target="_blank" rel="noreferrer">Source</a> · <a href="https://github.com/IshanG7240/better-notes/releases/latest" target="_blank" rel="noreferrer">Desktop app</a>
          </p>
        )}
      </div>
    </div>
  );
}
