// One folder per run.
//
// mini-factory keeps one clone of each repository in `.factory/repos` and gives every run its own
// git worktree in `.factory/worktrees`. Two agents never edit the same folder, and your own clone
// of the repository is never touched.
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { exec } from "./github.ts";

const git = async (cwd: string, ...args: ReadonlyArray<string>): Promise<string> =>
  (await exec("git", ["-C", cwd, ...args])).stdout.trim();

/** The folder of a run and the commit it started from. */
export interface Checkout {
  readonly worktree: string;
  readonly base: string;
}

/** The pull request that a run works on: the agent gets its head branch, ready to push. */
export interface PullRequestHead {
  readonly number: number;
  readonly branch: string;
}

const cloneOf = async (root: string, repository: string): Promise<string> => {
  const clone = join(root, "repos", repository.replace("/", "__"));
  if (!existsSync(clone)) {
    await mkdir(join(root, "repos"), { recursive: true });
    await exec("gh", ["repo", "clone", repository, clone]);
    // `git push` over HTTPS in this clone asks `gh` for the credential.
    await git(clone, "config", "--replace-all", "credential.https://github.com.helper", "");
    await git(clone, "config", "--add", "credential.https://github.com.helper", "!gh auth git-credential");
  }
  await git(clone, "fetch", "--prune", "origin");
  return clone;
};

const create = async (
  root: string,
  repository: string,
  id: string,
  pullRequest: PullRequestHead | undefined,
): Promise<Checkout> => {
  const clone = await cloneOf(root, repository);
  const worktree = join(root, "worktrees", id);
  await mkdir(join(root, "worktrees"), { recursive: true });
  if (pullRequest === undefined) {
    // An issue run starts from the default branch; the agent creates its own branch.
    await git(clone, "worktree", "add", "--detach", worktree, "origin/HEAD");
  } else {
    try {
      // The head branch, ready to push. Git allows a branch in one worktree at a time.
      await git(clone, "worktree", "add", "-B", pullRequest.branch, worktree, `origin/${pullRequest.branch}`);
    } catch {
      // An earlier run still has the branch, or it is a fork's branch: use the same commit, detached.
      await git(clone, "fetch", "origin", `pull/${pullRequest.number}/head`);
      await git(clone, "worktree", "add", "--detach", worktree, "FETCH_HEAD");
    }
  }
  return { worktree, base: await git(worktree, "rev-parse", "HEAD") };
};

let queue: Promise<unknown> = Promise.resolve();

/** Creates the folder of run `id`. Calls wait for each other, because they share one clone. */
export const prepare = (
  root: string,
  repository: string,
  id: string,
  pullRequest: PullRequestHead | undefined,
): Promise<Checkout> => {
  const next = queue.then(() => create(root, repository, id, pullRequest));
  queue = next.catch(() => undefined);
  return next;
};
