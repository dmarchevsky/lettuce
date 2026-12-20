/**
 * A platform-optional dependency (`sharp`) can silently vanish from
 * node_modules — of BOTH a worktree and the main checkout at once — and a plain
 * `bun install` answers "no changes"; only `bun install --force` puts it back.
 * Discovered twice (r125) by `bun run verify` going red on typecheck in files a
 * flow never touched, and costing ~6 minutes of adjudication each time.
 *
 * This preflight runs before typecheck as a stage of `bun run verify`: every
 * declared dependency of each workspace resolves where its package would
 * resolve it. Anything missing is healed by one `bun install --force` and
 * re-probed; a dependency still missing after that is a real fault, and is
 * reported rather than healed forever.
 *
 * Usage: bun scripts/check-deps.ts
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;

/** Workspace packages whose runtime deps must resolve for typecheck to mean anything. */
const WORKSPACES = ["bff", "web"];

export interface MissingDep {
  pkg: string;
  dep: string;
}

/** Can `dep` be resolved (module or its types) from the workspace dir `pkg`? */
function resolvesFrom(pkgDir: string, root: string, dep: string): boolean {
  try {
    require.resolve(dep, { paths: [pkgDir] });
    return true;
  } catch {
    // Types-only packages live under @types/ as a separate install.
    const typed = `@types/${dep}`;
    try {
      require.resolve(typed, { paths: [pkgDir] });
      return true;
    } catch {
      // Scope-mapped names (@scope/x → types may ship inside): the bare package dir decides.
      return (
        existsSync(join(pkgDir, "node_modules", dep)) || existsSync(join(root, "node_modules", dep))
      );
    }
  }
}

/** Every declared runtime dependency that cannot be resolved from its workspace. */
export function findMissingDeps(root: string = ROOT): MissingDep[] {
  const missing: MissingDep[] = [];
  for (const pkg of WORKSPACES) {
    const pkgDir = join(root, pkg);
    let deps: Record<string, string>;
    try {
      deps = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")).dependencies ?? {};
    } catch {
      continue; // no such workspace (a trimmed checkout)
    }
    for (const dep of Object.keys(deps)) {
      if (!resolvesFrom(pkgDir, root, dep)) missing.push({ pkg, dep });
    }
  }
  return missing;
}

if (import.meta.main) {
  let missing = findMissingDeps();
  if (missing.length === 0) {
    console.log("✓ deps check green — every workspace dependency resolves");
  } else {
    const list = missing.map((m) => `${m.pkg}: ${m.dep}`).join(", ");
    console.log(`  workspace deps missing (${list}) — running bun install --force once…`);
    const heal = Bun.spawnSync(["bun", "install", "--force"], {
      cwd: ROOT,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (heal.exitCode !== 0) {
      console.error(new TextDecoder().decode(heal.stderr));
      console.error("✗ bun install --force failed — a real install fault, not a vanished dep");
      process.exit(1);
    }
    missing = findMissingDeps();
    if (missing.length > 0) {
      console.error(
        `✗ deps still missing after --force: ${missing.map((m) => `${m.pkg}: ${m.dep}`).join(", ")}\n` +
          "  This is not the vanished-platform-dep fault; look at the lockfile and the registry.",
      );
      process.exit(1);
    }
    console.log("✓ deps healed — bun install --force restored the missing packages");
  }
}
