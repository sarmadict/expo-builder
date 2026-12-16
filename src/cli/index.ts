#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadConfig, loadEnvironment } from "../core/config.js";
import { credentialsPath, readCredentials } from "../android/credentials.js";
import { certificate } from "../android/verify.js";
import { build } from "../android/build.js";
import { doctor, setup } from "../android/host.js";
import { argumentsFor, help, selectJobs } from "./args.js";

async function main() {
  const opts = argumentsFor(process.argv.slice(2));
  if (opts.command === "help") return console.log(help);
  if (opts.command === "version")
    return console.log(
      JSON.parse(
        readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
      ).version,
    );
  const root = realpathSync(process.cwd());
  if (opts.command === "setup") {
    if (process.env.EXPO_BUILDER_OFFLINE === "1")
      throw new Error(
        "Run doctor --offline to check an already prepared host.",
      );
    return setup(root, process.env);
  }
  const offline = opts.offline || process.env.EXPO_BUILDER_OFFLINE === "1";
  if (opts.command === "doctor") doctor(root, process.env, offline);
  const config = loadConfig(root);
  const path = join(root, "app.json");
  if (!existsSync(path))
    throw new Error("Expected app.json at the project root.");
  const json = JSON.parse(readFileSync(path, "utf8"));
  const android = (json.expo ?? json).android;
  if (android?.package !== config.applicationId)
    throw new Error("applicationId must match app.json android.package.");
  if (opts.command === "doctor") {
    const env = loadEnvironment(root, false, process.env);
    const file = credentialsPath(root, config.credentialsFile, env);
    if (!existsSync(file)) {
      console.warn(
        "Development builds can use the debug key. For releases, configure EXPO_BUILDER_CREDENTIALS or restore credentials.json.",
      );
      return;
    }
    const hash = certificate(
      readCredentials(file, env),
      config.certificateSha256,
    );
    console.log(`Release certificate SHA-256: ${hash}`);
    return;
  }
  const output = resolve(root, opts.output ?? "build");
  const jobs = await selectJobs(
    opts.selection,
    opts.version,
    output,
    android.versionCode ?? 1,
  );
  build(root, config, jobs, { output, offline, overwrite: opts.overwrite });
}

try {
  await main();
} catch (error) {
  console.error(
    "expo-builder:",
    error instanceof Error ? error.message : "Unexpected failure",
  );
  process.exitCode = 1;
}
