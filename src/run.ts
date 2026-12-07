// One run: a folder, a prompt, an agent, then the label changes that the loop declares.
import { appendFileSync, mkdirSync } from "node:fs";
import { join, relative } from "node:path";
import { LocalProcess } from "@usine/agents/child-host";
import type { AgentFile } from "@usine/config/agent";
import type { ManagedRepo } from "@usine/config/factory";
import type { LoopFile } from "@usine/config/loop";
import { ConfigParser } from "@usine/config/parser";
import { repositoryContext } from "@usine/config/payload-slices";
import { ChildSessionBudget } from "@usine/core/agent/session";
import { AttemptId } from "@usine/core/attempt";
import * as AttemptChannel from "@usine/core/attempt/channel";
import { ItemNumber } from "@usine/core/item";
import { markedOutcome } from "@usine/core/loop";
import { CommitSha, RepositoryRevision } from "@usine/core/repository";
import { WorkerName } from "@usine/core/worker";
import { AttemptRequest, AttemptRuntime } from "@usine/durable/attempt-runtime";
import { GitHubItemWriter, ItemLabelMutation } from "@usine/github/item-writer";
import { withGeneratedInstructions } from "@usine/orchestrator/loop-trigger";
import { Effect, Option, Result } from "effect";
import { GH_CREDENTIAL, type LocalCopy, prepare } from "./checkout.ts";
import { clock, say } from "./log.ts";

/** One loop to run on one issue or pull request. */
export interface Job {
  /** The name of the run's folder and transcript file, such as `implement-issue-12-101502`. */
  readonly id: string;
  readonly loop: LoopFile;
  readonly agent: AgentFile;
  readonly repository: ManagedRepo;
  readonly stream: "issue" | "pr";
  /** The issue or pull request as GitHub returned it; `{{ item.title }}` in a prompt reads it. */
  readonly item: { readonly number: number; readonly title: string; readonly headRefName?: string };
}

interface LabelChange {
  readonly add: ReadonlyArray<string>;
  readonly remove: ReadonlyArray<string>;
}

/** Applies `change` to issue or pull request `number`, and says so. */
export const changeLabels = Effect.fn("changeLabels")(function* (
  repository: ManagedRepo,
  number: number,
  change: LabelChange,
  moment: string,
) {
  if (change.add.length === 0 && change.remove.length === 0) return;
  const writer = yield* GitHubItemWriter;
  const labels = yield* writer.updateLabels(
    repository.name,
    ItemNumber.make(number),
    ItemLabelMutation.make({ add: [...change.add], remove: [...change.remove] }),
  );
  say(`  #${number} ${moment}: labels are now [${labels.join(", ")}]`);
});

// The agent gets these variables of your shell and nothing else.
const PASSED_ON = ["HOME", "PATH", "SHELL", "USER", "LANG", "LC_ALL", "TMPDIR", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "SSH_AUTH_SOCK"];

const agentEnvironment = (): Record<string, string> => ({
  ...Object.fromEntries(
    PASSED_ON.flatMap((name) => {
      const value = process.env[name];
      return value === undefined ? [] : [[name, value]];
    }),
  ),
  // `git push` over HTTPS asks `gh` for the credential.
  GIT_CONFIG_COUNT: "2",
  GIT_CONFIG_KEY_0: GH_CREDENTIAL.key,
  GIT_CONFIG_VALUE_0: "",
  GIT_CONFIG_KEY_1: GH_CREDENTIAL.key,
  GIT_CONFIG_VALUE_1: GH_CREDENTIAL.value,
});

/** Writes the agent's text and tool calls to `file`, and to the terminal when `echo` is set. */
const transcript = (file: string, echo: string | undefined): AttemptChannel.Sink => {
  const envelopes: Array<AttemptChannel.Envelope> = [];
  const line = (text: string) => {
    appendFileSync(file, `${clock()} ${text}\n`);
    if (echo !== undefined) console.log(`${clock()}   ${echo} | ${text.slice(0, 200)}`);
  };
  return {
    append: (_direction, envelope) =>
      Effect.sync(() => {
        envelopes.push(envelope);
        const payload = (envelope as { payload?: { _tag: string; event?: Record<string, unknown> } }).payload;
        const event = payload?.event;
        if (event?._tag === "TextOutput") line(`text  ${String(event.text).trim()}`);
        if (event?._tag === "ToolStarted") line(`tool  ${String(event.tool)} ${JSON.stringify(event.input).slice(0, 300)}`);
        if (event?._tag === "ToolFinished" && event.isError === true) line(`tool  ${String(event.tool)} failed`);
      }),
    // The full product records these; mini-factory keeps the transcript only.
    salvage: () => Effect.void,
    comments: () => Effect.void,
    outOfMemory: () => Effect.void,
    windows: Effect.die(new Error("mini-factory doesn't read attempt windows")),
    transcript: Effect.sync(() => envelopes),
  };
};

/** Applies the labels of a successful run: those of the outcome that the report names. */
const afterSuccess = Effect.fn("afterSuccess")(function* (job: Job, report: string) {
  const { loop, repository, item } = job;
  const outcomes = Option.flatMap(loop.labels, (labels) => labels.outcomes);
  if (Option.isSome(outcomes)) {
    const names = Object.keys(outcomes.value);
    // The agent starts its report with `[usine:outcome <name>]`. A loop with one outcome needs no marker.
    const name = Option.getOrElse(markedOutcome(report), () => (names.length === 1 ? names[0] : undefined));
    const outcome = name === undefined ? undefined : outcomes.value[name];
    if (outcome === undefined) say(`  #${item.number} no outcome applied: the report names none of [${names.join(", ")}]`);
    else yield* changeLabels(repository, item.number, outcome, `outcome ${name}`);
  }
});

/** The first line of a report that isn't blank or the outcome marker. */
const firstLine = (report: string): string =>
  report.split("\n").find((line) => line.trim() !== "" && !line.startsWith("[usine:outcome")) ?? "";

/** Runs `job`: creates its folder, renders the prompt, runs the agent, applies the end labels. */
export const runStep = Effect.fn("runStep")(function* (job: Job, copy: LocalCopy, echo: boolean) {
  const parser = yield* ConfigParser;
  const runtime = yield* AttemptRuntime;
  const { loop, repository, item } = job;
  const tag = `#${item.number} ${loop.name}`;
  const began = Date.now();

  // 1. A folder of its own.
  const pullRequest = job.stream === "pr" && item.headRefName !== undefined ? { number: item.number, branch: item.headRefName } : undefined;
  const { worktree, base } = yield* Effect.promise(() => prepare(copy, job.id, pullRequest));

  // 2. The prompt: the loop's template filled with the item, plus usine's instructions about labels.
  const prompt = yield* parser.renderPrompt(loop, { repo: repositoryContext(repository), item });
  const { task } = withGeneratedInstructions(prompt, loop);

  // 3. The agent, through usine's attempt runtime.
  mkdirSync(join(copy.runs, "logs"), { recursive: true });
  const log = join(copy.runs, "logs", `${job.id}.log`);
  say(`${tag} started   ${job.agent.harness} ${job.agent.model}`);
  say(`  folder ${relative(copy.folder, worktree)}`);
  say(`  log    ${relative(copy.folder, log)}`);
  const result = yield* Effect.result(
    runtime.execute(
      AttemptRequest.make({
        spec: AttemptChannel.RunSpec.make({
          attemptId: AttemptId.make(`mini-factory/${job.id}`),
          repository: repository.name,
          revision: RepositoryRevision.make("HEAD"),
          baseCommit: CommitSha.make(base),
          payload: item,
          task,
          agent: job.agent.agent,
          maxChildren: ChildSessionBudget.make(1),
          resume: Option.none(),
          preparedAt: Option.none(),
          botLogin: Option.none(),
        }),
        worker: WorkerName.make("local"),
        cwd: worktree,
        host: LocalProcess.make(),
        machine: Option.none(),
        environment: agentEnvironment(),
        gatewayCredential: Effect.succeedNone,
      }),
      transcript(log, echo ? tag : undefined),
    ),
  );
  const seconds = Math.round((Date.now() - began) / 1000);

  // 4. The labels that the loop declares for the end of a run.
  if (Result.isFailure(result)) {
    const failure = result.failure;
    say(`${tag} failed    ${seconds} s   ${failure._tag}: ${"question" in failure ? failure.question : failure.message}`);
    const moment = failure._tag === "QuestionFailure" ? "onQuestion" : failure._tag === "BlockedFailure" ? "onBlocked" : undefined;
    const change = moment === undefined ? Option.none() : Option.flatMap(loop.labels, (labels) => labels[moment]);
    if (Option.isSome(change)) yield* changeLabels(repository, item.number, change.value, moment ?? "");
    return;
  }
  const report = result.success.message;
  say(`${tag} finished  ${seconds} s   ${firstLine(report).slice(0, 140)}`);
  say(`  resume cd ${relative(copy.folder, worktree)} && claude --continue`);
  yield* afterSuccess(job, report);
});
