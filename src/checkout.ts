// One folder per run.
//
// mini-factory is started from your local copy of the repository. Every run gets its own git
// worktree of that copy, in `.mini-factory/runs/worktrees`. Two agents never edit the same folder,
// and the files you have open in your copy are never touched.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { exec } from "./github.ts";

/** Makes git ask `gh` for the GitHub credential, without changing the repository's configuration. */
export const GH_CREDENTIAL = {
  key: "credential.https://github.com.helper",
  value: "!gh auth git-credential",
};

const git = async (cwd: string, ...args: ReadonlyArray<string>): Promise<string> =>
  (
    await exec("git", ["-C", cwd, "-c", `${GH_CREDENTIAL.key}=`, "-c", `${GH_CREDENTIAL.key}=${GH_CREDENTIAL.value}`, ...args])
  ).stdout.trim();

/** Your local copy of the repository. */
export interface LocalCopy {
  /** The top folder of the copy. */
  readonly folder: string;
  /** The default branch on GitHub; an issue run starts from it. */
  readonly defaultBranch: string;
  /** Where run folders and transcripts go: `runs` in mini-factory's own folder. */
  readonly runs: string;
}

/** The folder of a run and the commit it started from. */
export interface Checkout {
  readonly worktree: string;
  readonly base: string;
}

/** The pull request that a run works on. */
export interface PullRequestHead {
  readonly number: number;
  readonly branch: string;
}

const create = async (
  copy: LocalCopy,
  id: string,
  pullRequest: PullRequestHead | undefined,
): Promise<Checkout> => {
  const worktree = join(copy.runs, "worktrees", id);
  await mkdir(join(copy.runs, "worktrees"), { recursive: true });
  await git(copy.folder, "fetch", "origin");
  if (pullRequest === undefined) {
    // An issue run starts from the default branch as it is on GitHub; the agent creates its own branch.
    await git(copy.folder, "worktree", "add", "--detach", worktree, `origin/${copy.defaultBranch}`);
  } else {
    const branchExists = (await git(copy.folder, "branch", "--list", pullRequest.branch)) !== "";
    try {
      // The head branch, ready to push. If your copy already has that branch, mini-factory leaves it
      // alone and gives the run the same commit without a branch.
      if (branchExists) await git(copy.folder, "worktree", "add", "--detach", worktree, `origin/${pullRequest.branch}`);
      else await git(copy.folder, "worktree", "add", "-b", pullRequest.branch, worktree, `origin/${pullRequest.branch}`);
    } catch {
      // A pull request from a fork has no branch on `origin`.
      await git(copy.folder, "fetch", "origin", `pull/${pullRequest.number}/head`);
      await git(copy.folder, "worktree", "add", "--detach", worktree, "FETCH_HEAD");
    }
  }
  return { worktree, base: await git(worktree, "rev-parse", "HEAD") };
};

let queue: Promise<unknown> = Promise.resolve();

/** Creates the folder of run `id`. Calls wait for each other, because they share one repository. */
export const prepare = (
  copy: LocalCopy,
  id: string,
  pullRequest: PullRequestHead | undefined,
): Promise<Checkout> => {
  const next = queue.then(() => create(copy, id, pullRequest));
  queue = next.catch(() => undefined);
  return next;
};
