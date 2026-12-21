import { afterEach, describe, expect, test } from "bun:test";
import { projectFlag } from "../scripts/seed-pi-runs.ts";

/**
 * The pi-run seed writes into a container through `docker compose`, and the
 * compose file pins `name: lettuce` — so a per-flow run that did not name its
 * own project wrote fixture rows into the OPERATOR's bff while checking its
 * own. The derivation must match `review-instance.sh`'s (`lettuce` + the flow
 * suffix) and stay out of the way when no flow env is present.
 */
const saved = {
  project: process.env.COMPOSE_PROJECT_NAME,
  suffix: process.env.DEV_FLOW_SUFFIX,
};

afterEach(() => {
  if (saved.project === undefined) delete process.env.COMPOSE_PROJECT_NAME;
  else process.env.COMPOSE_PROJECT_NAME = saved.project;
  if (saved.suffix === undefined) delete process.env.DEV_FLOW_SUFFIX;
  else process.env.DEV_FLOW_SUFFIX = saved.suffix;
});

describe("the pi-run seed's compose target", () => {
  test("no flow env: no -p, the compose file's own project stands", () => {
    delete process.env.COMPOSE_PROJECT_NAME;
    delete process.env.DEV_FLOW_SUFFIX;
    expect(projectFlag()).toEqual([]);
  });

  test("dev-flow's suffix names the flow's instance, same as review-instance.sh", () => {
    delete process.env.COMPOSE_PROJECT_NAME;
    process.env.DEV_FLOW_SUFFIX = "-my-flow-test";
    expect(projectFlag()).toEqual(["-p", "lettuce-my-flow-test"]);
  });

  test("an explicit COMPOSE_PROJECT_NAME wins over the derived one", () => {
    process.env.COMPOSE_PROJECT_NAME = "lettuce-other";
    process.env.DEV_FLOW_SUFFIX = "-mine";
    expect(projectFlag()).toEqual(["-p", "lettuce-other"]);
  });

  test("empty values fall through, so a shared-stack run stays shared", () => {
    process.env.COMPOSE_PROJECT_NAME = "";
    process.env.DEV_FLOW_SUFFIX = "";
    expect(projectFlag()).toEqual([]);
  });
});
