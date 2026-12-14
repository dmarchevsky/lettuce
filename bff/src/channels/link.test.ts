/**
 * The link read over a stand-in for the `whatsapp-auth` mount. The shapes here are
 * the shapes the real mount can take — never mounted, mounted and empty, linked,
 * half-written, and a record that names no one — and the claim under test is that
 * none of them is an error: the pane that shows this line has no other job, so a
 * missing mount must not become a 500. It answers one of two reasons instead,
 * because only one of them is fixed by scanning the QR.
 */

import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  NOT_LINKED,
  NOT_MOUNTED,
  readWhatsAppLink,
  type WhatsAppLinkIo,
  whatsappLinkIo,
} from "./link.ts";
import { whatsappAuthDir } from "./state.ts";

const ACCOUNT_ID = "9c36c9f9-0000-4000-8000-000000000001";
const CREDS_PATH = `${whatsappAuthDir()}/${ACCOUNT_ID}/creds.json`;

/** A mount as a map of path → text; a path not in it is simply not there. */
function mount(files: Record<string, string>): WhatsAppLinkIo & { reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    async read(path) {
      reads.push(path);
      return files[path] ?? null;
    },
    async mounted() {
      return true;
    },
  };
}

/** The missing-mount case: the real fs throws ENOENT/EACCES rather than answering null. */
function unmounted(code = "ENOENT"): WhatsAppLinkIo {
  return {
    async read() {
      throw Object.assign(new Error(`no such directory: ${whatsappAuthDir()}`), { code });
    },
    async mounted() {
      return false;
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

    // Not linked, in every shape "not linked" takes on disk, and the two reasons
    // the pane has to tell apart. "no-mount" means the record cannot be read from
    // here: the mount absent (a), unreadable (b), or the file itself unreadable (c)
    // — none of which a QR scan fixes:
    for (const io of [
      unmounted(),
      unmounted("EACCES"),
      {
        mounted: async () => true,
        read: async () => {
          throw new Error("EACCES");
        },
      },
    ]) {
      expect(await readWhatsAppLink(io, ACCOUNT_ID)).toEqual(NOT_MOUNTED);
    }
    // A mount that is there and holds nothing for this account: the mount exists and
    // is traversable, so this is the shape a QR scan does fix (probe 4: an unlinked
    // account writes nothing for minutes of connecting).
    for (const io of [
      mount({}),
      mount({ [`${whatsappAuthDir()}/${ACCOUNT_ID}/app-state.yaml`]: "x" }),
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

  test("the real io over a real directory reads all three answers", async () => {
    // The whole point of `whatsappAuthDir()` being one name in compose: a test can
    // stand a mount anywhere, so this file proves the io's behaviour rather than the
    // shape of the machine that happens to run the suite.
    const root = await mkdtemp(join(tmpdir(), "wa-auth-"));
    const prior = process.env.WHATSAPP_AUTH_DIR;
    process.env.WHATSAPP_AUTH_DIR = root;
    try {
      // Mounted and empty — probe 4's unlinked account, the shape a QR scan fixes.
      expect(await readWhatsAppLink(whatsappLinkIo, ACCOUNT_ID)).toEqual(NOT_LINKED);

      await mkdir(join(root, ACCOUNT_ID), { recursive: true });
      expect(await readWhatsAppLink(whatsappLinkIo, ACCOUNT_ID)).toEqual(NOT_LINKED);

      await writeFile(join(root, ACCOUNT_ID, "creds.json"), JSON.stringify(LINKED_CREDS));
      expect(await readWhatsAppLink(whatsappLinkIo, ACCOUNT_ID)).toEqual({
        linked: true,
        meId: "15550100@s.whatsapp.net",
      });

      // And a path that is no directory at all: the host that was never given the bind.
      process.env.WHATSAPP_AUTH_DIR = join(root, "not-mounted");
      expect(await readWhatsAppLink(whatsappLinkIo, ACCOUNT_ID)).toEqual(NOT_MOUNTED);
    } finally {
      // Restored, not deleted: the suite runs in one process, and a host that sets
      // the variable would otherwise lose it to every later test.
      if (prior === undefined) delete process.env.WHATSAPP_AUTH_DIR;
      else process.env.WHATSAPP_AUTH_DIR = prior;
      await rm(root, { recursive: true, force: true });
    }
  });
});
