// Removes every run folder and transcript. The clones in `.factory/repos` stay.
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { exec } from "./github.ts";

const root = resolve(".factory");
rmSync(join(root, "worktrees"), { recursive: true, force: true });
rmSync(join(root, "logs"), { recursive: true, force: true });
const repos = join(root, "repos");
for (const name of existsSync(repos) ? readdirSync(repos) : []) {
  await exec("git", ["-C", join(repos, name), "worktree", "prune"]);
}
console.log("Removed .factory/worktrees and .factory/logs.");
