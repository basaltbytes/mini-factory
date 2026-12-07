// mini-factory: watch GitHub, and run a loop's agent on every issue or pull request that matches.
//
//   poll    ask GitHub what changed                      (usine's GitHubPolling, as your gh login)
//   match   check each loop's trigger on each change     (usine's trigger evaluation)
//   claim   apply the loop's `labels.on_start`           (so the next poll doesn't start it again)
//   run     folder, prompt, agent, end labels            (src/run.ts)
//
// It is installed in a `.mini-factory` folder of your local copy of the repository, and started from
// that copy. There is no server, no database and no GitHub App: everything that mini-factory knows
// is in the labels on GitHub and in its own `runs` folder.
import { appendFileSync, cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { harnessesLive } from "@usine/agents/harness/node";
import { ConfigurationFolder } from "@usine/config/folder-codec";
import { labelChangeAt } from "@usine/config/loop";
import { ConfigParser } from "@usine/config/parser";
import { matchesLoop } from "@usine/config/project";
import { triggerLabels } from "@usine/config/trigger";
import { InstanceDirectory } from "@usine/core/instance";
import { memoryLayer } from "@usine/durable/live";
import { hostLoginLockLayer } from "@usine/executor/host-login-lock";
import { MarcbachmannCelLayer } from "@usine/expression/marcbachmann-cel";
import { GitHubPolling, PollCursor } from "@usine/github/polling";
import { evaluateTriggerOnEach } from "@usine/orchestrator/loop-trigger";
import { Cause, Effect, Fiber, Layer, Option, Result, Semaphore } from "effect";
import { exec, githubLayer } from "./github.ts";
import { say } from "./log.ts";
import { changeLabels, type Job, runStep } from "./run.ts";

const args = process.argv.slice(2);
const option = (name: string, fallback: string): string => {
  const index = args.indexOf(name);
  return index === -1 ? fallback : (args[index + 1] ?? fallback);
};
const parallel = Number(option("--parallel", "1"));
const every = Number(option("--every", "15"));
const once = args.includes("--once");
const confirmed = args.includes("--yes");

/** mini-factory's own folder, which has the starter `factory` folder. */
const home = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Finds the repository of the current folder: where it is on disk and what it is on GitHub. */
const locate = async () => {
  try {
    const folder = (await exec("git", ["rev-parse", "--show-toplevel"])).stdout.trim();
    const { stdout } = await exec("gh", ["repo", "view", "--json", "nameWithOwner,defaultBranchRef", "--jq", '.nameWithOwner + " " + .defaultBranchRef.name']);
    const [name = "", defaultBranch = ""] = stdout.trim().split(" ");
    if (folder === home || name === "" || defaultBranch === "") throw new Error("not a repository to watch");
    return { folder, name, defaultBranch, runs: join(home, "runs") };
  } catch {
    console.log("Start mini-factory from the local copy of the GitHub repository to watch:");
    console.log("  cd ~/my-test-repo && node --no-warnings .mini-factory/src/main.ts");
    console.log("The folder must be a git repository whose remote is on GitHub, and `gh auth status` must succeed.");
    return process.exit(1);
  }
};
const copy = await locate();

// The loops and agents are in `factory/`, in your copy. The first start creates it from the starter.
const factory = resolve(option("--factory", join(copy.folder, "factory")));
if (!existsSync(factory)) {
  cpSync(join(home, "factory"), factory, { recursive: true });
  const config = join(factory, "usine.yaml");
  writeFileSync(config, readFileSync(config, "utf8").replaceAll("YOUR_ORG/YOUR_REPO", copy.name));
  console.log(`Created ${factory} with two agents and two loops for ${copy.name}.`);
}
// mini-factory's folder, with its run folders and logs, is ignored by git in this copy only.
const installed = relative(copy.folder, home);
if (!installed.startsWith("..")) {
  const { stdout: gitFolder } = await exec("git", ["-C", copy.folder, "rev-parse", "--git-common-dir"]);
  const exclude = join(resolve(copy.folder, gitFolder.trim()), "info", "exclude");
  if (!existsSync(exclude) || !readFileSync(exclude, "utf8").includes(`${installed}/`)) appendFileSync(exclude, `\n${installed}/\n`);
}

// A loop that keeps matching the same item stops after this many runs.
const MAX_RUNS_PER_ITEM = 3;

const program = Effect.gen(function* () {
  const folder = yield* ConfigurationFolder;
  const github = yield* GitHubPolling;
  const instance = yield* folder.load(InstanceDirectory.make(factory));
  const repositories = instance.config.repos.filter(({ name }) => name.toLowerCase() === copy.name.toLowerCase());
  if (repositories.length === 0) return console.log(`${join(factory, "usine.yaml")} doesn't list ${copy.name}: replace the repository name in it.`);
  const loops = instance.loops.filter(({ trigger }) => trigger.on !== "schedule");

  // What is about to happen, and one question before it does.
  const { stdout: login } = yield* Effect.promise(() => exec("gh", ["api", "user", "--jq", ".login"]));
  console.log(`mini-factory watches ${repositories.map(({ name }) => name).join(", ")} as ${login.trim()}`);
  for (const loop of loops) {
    const { label, without } = triggerLabels(loop.trigger);
    const wanted = label.length === 0 ? "" : ` with ${label.join(", ")}`;
    const unwanted = without.length === 0 ? "" : ` without ${without.join(", ")}`;
    console.log(`  ${loop.name}: ${loop.trigger.on}${wanted}${unwanted} -> agent ${loop.agent}`);
  }
  for (const warning of instance.warnings) console.log(`  warning: ${warning.message}`);
  console.log("Not supported, and ignored if a loop declares them: approval, ci, schedule triggers.");
  console.log("Agents run without permission prompts and with your GitHub login:");
  console.log("they can run any command on this machine and push to any repository you can push to.");
  if (!confirmed) {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    const answer = yield* Effect.promise(() => terminal.question("Start? [y/N] "));
    terminal.close();
    if (!/^(y|yes|o|oui)$/i.test(answer.trim())) return console.log("Not started.");
  }
  say(`polling every ${every} s, ${parallel} run(s) at once. Ctrl-C stops.`);

  const slots = yield* Semaphore.make(parallel);
  const cursors = new Map<string, PollCursor>();
  const running = new Set<string>();
  const startedAt = new Set<string>();
  const runs = new Map<string, number>();
  const fibers: Array<Fiber.Fiber<void>> = [];

  /** Polls one repository and starts a run for every loop that matches a changed item. */
  const poll = Effect.fn("poll")(function* (repository: (typeof repositories)[number]) {
    const detection = yield* github.changes(repository.name, cursors.get(repository.name) ?? PollCursor.empty);
    cursors.set(repository.name, detection.cursor);
    if (detection._tag === "RepositoryNotModified") return;
    for (const changed of detection.items) {
      const stream = changed._tag === "ChangedIssue" ? "issue" : "pr";
      const candidates = loops.filter((loop) => loop.trigger.on === stream && matchesLoop(instance.config, loop, repository));
      if (candidates.length === 0) continue;
      const snapshot = yield* github.snapshot(repository.name, changed);
      const item = snapshot.payload;
      for (const loop of candidates) {
        const [verdict] = yield* evaluateTriggerOnEach(loop, repository, [item]);
        if (verdict === undefined || Result.isFailure(verdict) || !verdict.success) continue;
        const key = `${loop.name} ${repository.name}#${item.number}`;
        const version = `${key} ${snapshot.contentHash}`;
        const count = runs.get(key) ?? 0;
        if (running.has(key) || startedAt.has(version)) continue;
        if (count >= MAX_RUNS_PER_ITEM) {
          say(`#${item.number} ${loop.name} skipped: ${MAX_RUNS_PER_ITEM} runs already, restart mini-factory to run it again`);
          startedAt.add(version);
          continue;
        }
        const agent = instance.agents.find(({ name }) => name === loop.agent);
        if (agent === undefined) {
          say(`#${item.number} ${loop.name} skipped: no agent file named ${loop.agent}`);
          continue;
        }
        say(`#${item.number} ${loop.name} matches "${item.title}"`);
        running.add(key);
        startedAt.add(version);
        runs.set(key, count + 1);
        // Claim before starting, in this fiber: the next poll must see the new labels.
        const start = labelChangeAt(loop.labels, "start");
        if (Option.isSome(start)) yield* changeLabels(repository, item.number, start.value, "on_start");
        const job: Job = {
          id: `${loop.name.split("/").at(-1)}-${item.number}-${new Date().toTimeString().slice(0, 8).replaceAll(":", "")}`,
          loop,
          agent,
          repository,
          stream,
          item,
        };
        const run = runStep(job, copy, parallel === 1).pipe(
          Effect.catchCause((cause) => Effect.sync(() => say(`#${item.number} ${loop.name} crashed   ${Cause.pretty(cause).slice(0, 600)}`))),
          Effect.ensuring(Effect.sync(() => running.delete(key))),
        );
        fibers.push(yield* Effect.forkChild(Semaphore.withPermit(slots)(run)));
      }
    }
  });

  while (true) {
    for (const repository of repositories) {
      yield* poll(repository).pipe(
        Effect.catchCause((cause) => Effect.sync(() => say(`poll of ${repository.name} failed: ${Cause.pretty(cause).slice(0, 400)}`))),
      );
    }
    if (once) break;
    yield* Effect.sleep(`${every} seconds`);
  }
  yield* Fiber.awaitAll(fibers);
});

// The usine parts that mini-factory is made of.
const expressions = MarcbachmannCelLayer;
const configuration = ConfigurationFolder.layer.pipe(
  Layer.provideMerge(ConfigParser.layer.pipe(Layer.provide(expressions))),
  Layer.provideMerge(expressions),
);
const attempts = memoryLayer.pipe(Layer.provide(harnessesLive), Layer.provide(hostLoginLockLayer));
const layers = Layer.mergeAll(configuration, attempts, githubLayer).pipe(Layer.provideMerge(NodeServices.layer));

NodeRuntime.runMain(program.pipe(Effect.scoped, Effect.provide(layers)));
