// GitHub access without a GitHub App.
//
// usine's polling and label services act on GitHub through a `GitHubIdentity`. The full product
// can use its own GitHub App, or your own GitHub account (a "personal identity"). mini-factory
// always uses your account: the token comes from `USINE_GITHUB_TOKEN` when it's set, otherwise
// from your `gh` login, so every read and write on GitHub is made as you.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { NodeCrypto, NodeServices } from "@effect/platform-node";
import { personalIdentityLayer, personalTokenLayer } from "@usine/github/identity/personal";
import { GitHubItemWriter } from "@usine/github/item-writer";
import { GitHubPolling } from "@usine/github/polling";
import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";

/** Runs a command and returns its output; fails if the command exits with an error. */
export const exec = promisify(execFile);

/** usine's change detection (`GitHubPolling`) and label writes (`GitHubItemWriter`), as you. */
export const githubLayer = Layer.mergeAll(GitHubPolling.layer, GitHubItemWriter.layer).pipe(
  Layer.provide(personalIdentityLayer({ formerApps: [] })),
  Layer.provide(personalTokenLayer),
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(NodeCrypto.layer),
  Layer.provide(NodeServices.layer),
);
