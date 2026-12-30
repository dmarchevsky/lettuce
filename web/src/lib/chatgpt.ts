/**
 * The one ChatGPT sign-in, as `bff/src/chatgpt/` reports it: Codex workers and the
 * ChatGPT plan provider both run on it. Never a token.
 */

export type ChatGptLogin = {
  /** False where nobody signs in (`SIGNIN=none`): an agent could be the one asking. */
  writable: boolean;
  /** What runs on the sign-in right now. */
  usedBy: { mainModel: boolean; codexWorkers: boolean };
  /**
   * While the plan is a provider nobody is signed in to: how many agents are still set
   * to one of its models. Null when the server cannot say.
   */
  agentsLeft?: number | null;
} & (
  | { state: "signed_out"; error: string | null }
  | { state: "waiting"; url: string; code: string; expiresAt: string }
  | { state: "signed_in"; email: string | null; plan: string | null }
  | { state: "expired"; email: string | null; plan: string | null; error: string | null }
);

/** How often a waiting sign-in asks whether it was approved. */
export const LOGIN_POLL_MS = 3000;

async function login(path = "", method = "GET"): Promise<ChatGptLogin> {
  const response = await fetch(`/api/chatgpt${path}`, { method });
  if (!response.ok) throw new Error((await response.text()) || `HTTP ${response.status}`);
  return response.json();
}

/** One limit of the plan, as `chatgpt_usage_read` reports it. `resetsAt` is in seconds. */
export interface UsageWindow {
  label: string;
  usedPercent: number | null;
  windowDurationMins: number | null;
  resetsAt: number | null;
}

/** The plan's limits. Two of them today: 5 hours and 7 days. */
export async function fetchChatGptUsage(): Promise<UsageWindow[]> {
  const response = await fetch("/api/chatgpt/usage");
  if (!response.ok) throw new Error((await response.text()) || `HTTP ${response.status}`);
  const { usage } = (await response.json()) as {
    usage: { primary: UsageWindow | null; secondary: UsageWindow | null };
  };
  return [usage.primary, usage.secondary].filter((window) => window !== null);
}

/** "5-hour limit: 12% used, resets 14:32"; the weekday joins the time on another day. */
export function usageLine(window: UsageWindow, now = new Date()): string {
  const minutes = window.windowDurationMins;
  const name = !minutes
    ? window.label
    : minutes % 1440 === 0
      ? `${minutes / 1440}-day limit`
      : `${Math.round(minutes / 60)}-hour limit`;
  const used =
    window.usedPercent === null ? "usage unknown" : `${Math.round(window.usedPercent)}% used`;
  if (window.resetsAt === null) return `${name}: ${used}`;
  const at = new Date(window.resetsAt * 1000);
  const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const day =
    at.toDateString() === now.toDateString()
      ? ""
      : `${at.toLocaleDateString([], { weekday: "short" })} `;
  return `${name}: ${used}, resets ${day}${time}`;
}

/** "Plus plan", or null when ChatGPT did not say. */
export function planLabel(plan: string | null): string | null {
  return plan ? `${plan[0]?.toUpperCase()}${plan.slice(1)}` : null;
}

export const fetchChatGptLogin = () => login();
export const startChatGptLogin = () => login("/login", "POST");
export const cancelChatGptLogin = () => login("/login", "DELETE");
export const signOutChatGpt = () => login("", "DELETE");
