// Removes every run folder and transcript. Branches stay.
import { existsSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { exec } from "./github.ts";

const runs = resolve(dirname(fileURLToPath(import.meta.url)), "..", "runs");
const folder = (await exec("git", ["rev-parse", "--show-toplevel"])).stdout.trim();
const worktrees = join(runs, "worktrees");
for (const name of existsSync(worktrees) ? readdirSync(worktrees) : []) {
  await exec("git", ["-C", folder, "worktree", "remove", "--force", join(worktrees, name)]).catch(() => undefined);
}
rmSync(runs, { recursive: true, force: true });
await exec("git", ["-C", folder, "worktree", "prune"]);
console.log(`Removed ${runs}.`);
