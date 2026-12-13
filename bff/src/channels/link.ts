/**
 * The one question Settings → WhatsApp can answer honestly: is a device linked?
 *
 * There is no socket to read. The gateway's own liveness lives in its process
 * memory, and the pairing QR it prints while unlinked goes to stdout — the BFF
 * neither reads the log nor copies the QR into a file (design D1: a rotating,
 * scannable credential on disk would need a mount, a TTL and a poll for an act
 * that happens once). What *is* on disk is the credential record the client
 * library writes the moment a scan succeeds: Baileys puts
 * `<auth>/<accountId>/creds.json` under the directory compose mounts into this
 * container read-only, and it holds `me` from the first successful pairing on
 * (`session.ts:352-354` saves on exactly `creds.update`, and baileys'
 * `configureSuccessfulPairing` returns creds carrying `me`). An unlinked account
 * leaves the directory empty — probed: two minutes of connecting with nobody
 * scanning wrote nothing.
 *
 * So this is a file read, and the claim it supports is "a device is linked on
 * this machine", never "the gateway is connected": a phone that unlinks the device
 * leaves the record behind until the next connect attempt, which is why the
 * wording in the screen is about the machine (design D2).
 *
 * The record itself is the operator's key material — the identity of a personal
 * messenger account. Only `me.id` is read out of it, nothing is echoed back beyond
 * that one string, and nothing about it is ever logged.
 */

import { readFile } from "node:fs/promises";
import { WHATSAPP_AUTH_DIR } from "./state.ts";

export interface WhatsAppLinkState {
  linked: boolean;
  /** `me.id`, a JID like `15550100@s.whatsapp.net`; null when nothing is linked. */
  meId: string | null;
}

/** Just the one read — this file is local to the BFF, not an app-server file. */
export interface WhatsAppLinkIo {
  read(path: string): Promise<string | null>;
}

/** The answer for every "not linked" shape, so callers cannot branch on the reason. */
export const NOT_LINKED: WhatsAppLinkState = { linked: false, meId: null };

/** Our account ids are uuids; a separator here would be an attempt to name another file. */
const SAFE_ACCOUNT_ID = /^[A-Za-z0-9._-]+$/;

function looksLikeAnAccountId(value: string): boolean {
  // `.` and `..` pass the character class above and are exactly the two values that
  // would walk out of the account's own directory, so they are named.
  return SAFE_ACCOUNT_ID.test(value) && value !== "." && value !== "..";
}

function credsPathFor(accountId: string): string {
  return `${WHATSAPP_AUTH_DIR}/${accountId}/creds.json`;
}

/**
 * Read the link state of one account. Never throws, whatever the mount looks like:
 * no directory (never created, or unmounted), an empty one, a record with no `me`,
 * a half-written file, even a directory that is not readable all read as
 * not-linked. A pane whose only job is to report a state must not turn a missing
 * mount into a 500, and an error here would say nothing the operator could act on.
 */
export async function readWhatsAppLink(
  io: WhatsAppLinkIo,
  accountId: string | null,
): Promise<WhatsAppLinkState> {
  if (!accountId || !looksLikeAnAccountId(accountId)) return NOT_LINKED;
  let text: string | null;
  try {
    text = await io.read(credsPathFor(accountId));
  } catch {
    // A missing mount throws here (ENOENT, or EACCES on a directory the BFF's uid
    // cannot traverse). Deliberately not logged: the path is all we know, and the
    // file behind it is not something to describe in a log line.
    return NOT_LINKED;
  }
  if (!text) return NOT_LINKED;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // A torn write is not a link. The gateway rewrites the record on the next
    // successful connect; until then the honest answer is the one upstream's own
    // login path gives when `creds.me` is missing: not logged in.
    return NOT_LINKED;
  }
  const me = (parsed as { me?: unknown } | null)?.me;
  const meId = (me as { id?: unknown } | null)?.id;
  if (typeof meId !== "string" || !meId.trim()) return NOT_LINKED;
  return { linked: true, meId: meId.trim() };
}

/**
 * The BFF's own filesystem: `whatsapp-auth` is mounted into this container
 * (docker/compose.yml), so this is a local read and NOT the app-server file
 * channel — the whole point of the mount is that the record never enters the tree
 * agent shells run in, so it is never asked for over the upstream connection.
 */
export const whatsappLinkIo: WhatsAppLinkIo = {
  async read(path) {
    try {
      return await readFile(path, "utf8");
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return null;
      throw error;
    }
  },
};
