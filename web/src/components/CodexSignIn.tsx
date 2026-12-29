import { useCallback, useEffect, useRef, useState } from "react";
import { copyText } from "../lib/clipboard.ts";
import {
  type CodexLogin,
  cancelCodexLogin,
  fetchCodexLogin,
  LOGIN_POLL_MS,
  signOutCodex,
  startCodexLogin,
} from "../lib/codex.ts";
import { toast } from "./Toast.tsx";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** "you@example.com · Plus plan", or whatever half of it ChatGPT told us. */
function accountLabel(login: { email: string | null; plan: string | null }): string {
  const plan = login.plan ? `${login.plan[0]?.toUpperCase()}${login.plan.slice(1)} plan` : null;
  return [login.email, plan].filter(Boolean).join(" · ") || "your ChatGPT account";
}

/**
 * The ChatGPT sign-in Codex workers run on (bff/src/codex/chatgpt/login.ts).
 *
 * Not part of the section's draft: signing in happens at ChatGPT and signing out
 * ends a login there, so neither can wait for Save. While a code is waiting this
 * asks the server every few seconds, because the approval arrives on whatever
 * device the user opened the page on.
 */
export function CodexSignIn() {
  const [login, setLogin] = useState<CodexLogin | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Answers can cross: only the newest request may set what is on the screen. */
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const next = await fetchCodexLogin();
      if (mine !== latest.current) return;
      setLogin(next);
      setLoadError(null);
    } catch (error) {
      if (mine === latest.current) setLoadError(message(error));
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => {
      latest.current++;
    };
  }, [refresh]);

  const waiting = login?.state === "waiting";
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void refresh(), LOGIN_POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, refresh]);

  const act = async (action: () => Promise<CodexLogin>, failed: string) => {
    const mine = ++latest.current;
    setBusy(true);
    try {
      const next = await action();
      if (mine === latest.current) setLogin(next);
    } catch (error) {
      toast(`${failed}: ${message(error)}`, "bad");
      // The server may have gone through with it: show what is true, not what was asked.
      if (mine === latest.current) void refresh();
    } finally {
      setBusy(false);
    }
  };
  const signIn = () => void act(startCodexLogin, "Could not start the sign-in");
  const signOut = (
    <button
      type="button"
      className="button danger ghost"
      disabled={busy}
      onClick={() => void act(signOutCodex, "Could not sign out")}
    >
      Sign out
    </button>
  );

  if (!login) {
    return loadError ? (
      <>
        <p className="pane-status" role="alert">
          Could not check the ChatGPT sign-in: {loadError}
        </p>
        <div className="button-row">
          <button type="button" className="button ghost" onClick={() => void refresh()}>
            Refresh
          </button>
        </div>
      </>
    ) : (
      <p className="pane-status" role="status">
        Checking the ChatGPT sign-in…
      </p>
    );
  }

  if (login.state === "waiting") {
    const until = new Date(login.expiresAt).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
    return (
      <>
        <p className="pane-status" role="status">
          Waiting for you to approve the sign-in · the code works until {until}
        </p>
        <label className="field">
          One-time code
          <input
            className="mono-input"
            readOnly
            value={login.code}
            onFocus={(event) => event.target.select()}
          />
          <span className="field-help">
            Open the ChatGPT page on any device, sign in, and enter this code. If ChatGPT refuses
            it, turn on device code login in its security settings.
          </span>
        </label>
        <div className="button-row">
          <button
            type="button"
            className="button"
            onClick={() => window.open(login.url, "_blank", "noopener,noreferrer")}
          >
            Open ChatGPT
          </button>
          <button
            type="button"
            className="button ghost"
            onClick={() =>
              void copyText(login.code).then((ok) =>
                ok ? toast("Code copied") : toast("Could not copy the code", "bad"),
              )
            }
          >
            Copy code
          </button>
          <button
            type="button"
            className="button ghost"
            disabled={busy}
            onClick={() => void act(cancelCodexLogin, "Could not cancel the sign-in")}
          >
            Cancel
          </button>
        </div>
      </>
    );
  }

  if (login.state === "expired") {
    return (
      <>
        <p className="warning small" role="alert">
          <span>
            The ChatGPT sign-in for {login.email ?? "your account"} is no longer valid, so Codex
            workers cannot run. Sign in again to give them access.
            {login.error ? ` The last attempt failed: ${login.error}` : null}
          </span>
        </p>
        <div className="button-row">
          <button type="button" className="button" disabled={busy} onClick={signIn}>
            Sign in again
          </button>
          {signOut}
        </div>
      </>
    );
  }

  if (login.state === "signed_in") {
    return (
      <>
        <p className="pane-status" role="status">
          Signed in as {accountLabel(login)}
        </p>
        <div className="button-row">{signOut}</div>
      </>
    );
  }

  return (
    <>
      <p className="pane-status" role="status">
        Not signed in to ChatGPT
        {login.error ? ` · the last sign-in failed: ${login.error}` : null}
      </p>
      <div className="button-row">
        <button type="button" className="button" disabled={busy} onClick={signIn}>
          Sign in to ChatGPT
        </button>
      </div>
    </>
  );
}
