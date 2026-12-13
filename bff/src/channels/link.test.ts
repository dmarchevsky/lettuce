/**
 * The link read over a stand-in for the `whatsapp-auth` mount. The five shapes here
 * are the five shapes the real mount can have — never mounted, mounted and empty,
 * linked, half-written, and a record that names no one — and the claim under test is
 * that all five answer `{ linked: false, meId: null }` rather than an error: the pane
 * that shows this line has no other job, so a missing mount must not become a 500.
 */

import { describe, expect, test } from "bun:test";
import { NOT_LINKED, readWhatsAppLink, type WhatsAppLinkIo, whatsappLinkIo } from "./link.ts";
import { WHATSAPP_AUTH_DIR } from "./state.ts";

const ACCOUNT_ID = "9c36c9f9-0000-4000-8000-000000000001";
const CREDS_PATH = `${WHATSAPP_AUTH_DIR}/${ACCOUNT_ID}/creds.json`;

/** A mount as a map of path → text; a path not in it is simply not there. */
function mount(files: Record<string, string>): WhatsAppLinkIo & { reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    async read(path) {
      reads.push(path);
      return files[path] ?? null;
    },
  };
}

/** The missing-mount case: the real fs throws ENOENT/EACCES rather than answering null. */
function unmounted(code = "ENOENT"): WhatsAppLinkIo {
  return {
    async read() {
      throw Object.assign(new Error(`no such directory: ${WHATSAPP_AUTH_DIR}`), { code });
    },
  };
}

/** Probe 5's record, trimmed to what matters: the keys baileys writes plus `me`. */
const LINKED_CREDS = {
  registrationId: 42,
  noiseKey: { private: Buffer.alloc(32).toString("base64") },
  advSecretKey: "not-a-real-secret",
  processedHistoryMessages: [],
  me: { id: "15550100@s.whatsapp.net", name: "Ada", lid: "123456789@lid" },
  registered: true,
};

describe("the whatsapp link read", () => {
  test("reads linked, unlinked and broken records without throwing", async () => {
    // Linked: `me.id` is the whole signal, and the only thing read out of the file.
    const linked = mount({ [CREDS_PATH]: JSON.stringify(LINKED_CREDS) });
    expect(await readWhatsAppLink(linked, ACCOUNT_ID)).toEqual({
      linked: true,
      meId: "15550100@s.whatsapp.net",
    });
    expect(linked.reads).toEqual([CREDS_PATH]);

    // Not linked, in every shape "not linked" takes on disk:
    // a) the mount is not there at all, b) it is there but empty (probe 4: an
    // unlinked account writes nothing for minutes of connecting), c) the directory
    // exists with no creds.json, d) a record that names no one.
    for (const io of [
      unmounted(),
      unmounted("EACCES"),
      mount({}),
      mount({ [`${WHATSAPP_AUTH_DIR}/${ACCOUNT_ID}/app-state.yaml`]: "x" }),
      mount({ [CREDS_PATH]: JSON.stringify({ ...LINKED_CREDS, me: undefined }) }),
      mount({ [CREDS_PATH]: JSON.stringify({ me: { name: "no id" } }) }),
      mount({ [CREDS_PATH]: JSON.stringify({ me: { id: "  " } }) }),
      mount({ [CREDS_PATH]: "" }),
    ]) {
      expect(await readWhatsAppLink(io, ACCOUNT_ID)).toEqual(NOT_LINKED);
    }

    // Broken records: not JSON, not an object, JSON that is an array.
    for (const text of ['{ "me": ', "not json at all", "[]", "null", "42"]) {
      expect(await readWhatsAppLink(mount({ [CREDS_PATH]: text }), ACCOUNT_ID)).toEqual(NOT_LINKED);
    }
  });

  test("nothing is asked for when there is no account to look for", async () => {
    const io = mount({ [CREDS_PATH]: JSON.stringify(LINKED_CREDS) });
    expect(await readWhatsAppLink(io, null)).toEqual(NOT_LINKED);
    expect(await readWhatsAppLink(io, "")).toEqual(NOT_LINKED);
    expect(io.reads).toEqual([]);

    // An account id is our own uuid, so a separator here is not data but an
    // attempt to name a different file — the mount is read-only, and it is still
    // not this function's business to read outside one account's directory.
    for (const id of ["../telegram", "..", "a/b", "."]) {
      expect(await readWhatsAppLink(io, id)).toEqual(NOT_LINKED);
    }
    expect(io.reads).toEqual([]);
  });

  test("the real io reports a missing file as null, not as a throw", async () => {
    // Nothing is mounted at this path in a test run, which is exactly the shape of a
    // host that has never linked a device: the pane still gets its answer.
    expect(await readWhatsAppLink(whatsappLinkIo, ACCOUNT_ID)).toEqual(NOT_LINKED);
  });
});
