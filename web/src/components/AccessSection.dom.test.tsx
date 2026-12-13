/**
 * Settings → Access is nothing but facts about how this instance is reached, so the
 * whole claim is what shape they are in: read-only fact rows of one titled group,
 * the same row Providers reads its default model out of, and Sign-in its method.
 *
 * The section takes its facts as props — `docker/.env` read once by the BFF — so the
 * mount needs no fetch at all.
 */
import { expect, test } from "bun:test";
import { mount, settle } from "../test/harness.tsx";
import { AccessSection } from "./AccessSection.tsx";

const groupTitle = (el: HTMLElement) =>
  el.closest(".pane-section")?.querySelector(".pane-section-title")?.textContent?.trim() ?? "";

test("the deployment facts are rows of a titled group", async () => {
  const handle = await mount(
    <AccessSection
      access="cloudflared"
      signin="password"
      hostBind="127.0.0.1"
      publicOrigin="https://tunnel.example"
      components={[{ name: "Cloudflare Tunnel", version: "2026.1.0" }]}
    />,
  );
  await settle();

  expect(handle.all(".pane-section-title").map((el) => el.textContent?.trim())).toEqual([
    "This deployment",
    "What that means",
  ]);

  // Label … value rows, each inside the group it belongs to — not paragraphs, and
  // not the object-row shape a list with verbs uses.
  const rows = handle.all("ul.list > li.row-between.pad");
  expect(rows.length).toBe(4);
  for (const row of rows) {
    expect(groupTitle(row)).toBe("This deployment");
    expect(row.querySelector(".row.static")).toBeNull();
  }
  const pairs = rows.map((row) => {
    const [label, value] = Array.from(row.children) as HTMLElement[];
    return `${label?.textContent?.trim() ?? "?"} = ${value?.textContent?.trim() ?? "?"}`;
  });
  expect(pairs).toEqual([
    "Reached through = Cloudflare Tunnel",
    "Public origin = https://tunnel.example",
    "Port listens on = 127.0.0.1 — this machine only",
    "Cloudflare Tunnel = 2026.1.0",
  ]);

  // And there is no other row shape anywhere in the section.
  expect(handle.all(".row.static").length).toBe(0);
  expect(handle.all(".section-note").length).toBe(0);
  handle.unmount();
});
