import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { Session, SupabaseClient } from "@supabase/supabase-js";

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

function Login({ sb, initialError }: { sb: SupabaseClient; initialError: string | null }) {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError);
  const oauth = PROVIDERS.filter((p) => p !== "email");

  const go = async (provider: string) => {
    setBusy(true);
    setError(null);
    const { error } = await sb.auth.signInWithOAuth({ provider: provider as "google", options: { redirectTo: back() } });
    if (error) { setError(error.message); setBusy(false); }
  };
  const mail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;
    setBusy(true);
    setError(null);
    const { error } = await sb.auth.signInWithOtp({ email: email.trim(), options: { emailRedirectTo: back() } });
    setBusy(false);
    if (error) setError(error.message); else setSent(true);
  };

  return (
    <div className="login">
      <div className="login-card glass">
        <h1>Better Notes</h1>
        <p className="login-sub">A freeform thinking canvas. Sign in to keep your boards in your account and open them anywhere.</p>
        {oauth.map((p) => (
          <button key={p} className="login-btn" disabled={busy} onClick={() => go(p)}>Continue with {NAMES[p] ?? p}</button>
        ))}
        {PROVIDERS.includes("email") && (sent ? (
          <p className="login-sent">Check <b>{email}</b> for a sign-in link. Open it in this browser.</p>
        ) : (
          <form onSubmit={mail}>
            {oauth.length > 0 && <div className="login-or">or</div>}
            <input type="email" required placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} disabled={busy} />
            <button className="login-btn primary" disabled={busy || !email.trim()}>Email me a sign-in link</button>
          </form>
        ))}
        {error && <p className="login-error">{error}</p>}
        <p className="login-foot">
          <a href="privacy.html" target="_blank" rel="noreferrer">Privacy</a> · <a href="https://github.com/IshanG7240/better-notes" target="_blank" rel="noreferrer">Source</a> · <a href="https://github.com/IshanG7240/better-notes/releases/latest" target="_blank" rel="noreferrer">Desktop app</a>
        </p>
      </div>
    </div>
  );
}
