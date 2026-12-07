// GitHub access without a GitHub App.
//
// usine's polling and label services ask a `GitHubApp` service for a token. The full product
// answers with the token of its own GitHub App. mini-factory answers with the token of your `gh`
// login, so every read and write on GitHub is made as you.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { NodeCrypto } from "@effect/platform-node";
import { GitHubApp, InstallationToken, InstallationWide } from "@usine/github/github-app";
import { GitHubItemWriter } from "@usine/github/item-writer";
import { GitHubPolling } from "@usine/github/polling";
import { DateTime, Effect, Layer, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";

/** Runs a command and returns its output; fails if the command exits with an error. */
export const exec = promisify(execFile);

const notAvailable = Effect.die(new Error("mini-factory has no GitHub App, only your gh login"));

const ghLoginAsApp = Layer.succeed(GitHubApp, {
  installationToken: Effect.promise(async () => {
    const { stdout } = await exec("gh", ["auth", "token"]);
    return InstallationToken.make({
      value: Redacted.make(stdout.trim()),
      expiresAt: DateTime.add(DateTime.nowUnsafe(), { hours: 1 }),
      scope: InstallationWide.make({}),
    });
  }),
  // Polling and label writes use nothing else of the App.
  installation: notAvailable,
  installationUrl: notAvailable,
  botAccount: notAvailable,
  repositories: notAvailable,
} as never);

/** usine's change detection (`GitHubPolling`) and label writes (`GitHubItemWriter`), as you. */
export const githubLayer = Layer.mergeAll(GitHubPolling.layer, GitHubItemWriter.layer).pipe(
  Layer.provide(ghLoginAsApp),
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(NodeCrypto.layer),
);
