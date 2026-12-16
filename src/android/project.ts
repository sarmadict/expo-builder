import { spawnSync } from "node:child_process";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { abis, type Job } from "./plan.js";
import type { SigningKey } from "./credentials.js";

export function jobEnvironment(
  env: NodeJS.ProcessEnv,
  job: Job,
  offline: boolean,
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {
    ...env,
    APP_ENV: job.dev ? "local" : "production",
    APP_STORE: job.store,
    EXPO_BUILDER_RELEASE: job.dev ? "0" : "1",
    EXPO_OFFLINE: "1",
  };
  if (offline)
    Object.assign(result, {
      npm_config_offline: "true",
      SENTRY_DISABLE_AUTO_UPLOAD: "true",
      SENTRY_DISABLE_NATIVE_DEBUG_UPLOAD: "true",
    });
  for (const name of Object.keys(result)) {
    if (/^EXPO_BUILDER_(CREDENTIALS|KEY)/.test(name)) delete result[name];
  }
  return result;
}

export function signingEnvironment(
  env: NodeJS.ProcessEnv,
  file: string,
  key: SigningKey,
): NodeJS.ProcessEnv {
  return {
    EXPO_BUILDER_CREDENTIALS: file,
    EXPO_BUILDER_KEYSTORE_PATH: key.keystorePath,
    EXPO_BUILDER_KEY_ALIAS: key.keyAlias,
    EXPO_BUILDER_KEYSTORE_PASSWORD: env.EXPO_BUILDER_KEYSTORE_PASSWORD,
    EXPO_BUILDER_KEY_PASSWORD: env.EXPO_BUILDER_KEY_PASSWORD,
  };
}

export function run(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  secrets: string[] = [],
) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    let diagnostic = (result.stdout || "") + "\n" + (result.stderr || "");
    for (const [name, value] of Object.entries(env))
      if (value && /password|token|secret|private|auth|api_key/i.test(name))
        secrets.push(value);
    for (const value of secrets)
      diagnostic = diagnostic.replaceAll(value, "[redacted]");
    throw new Error(
      `${result.error?.message ?? "Build command failed (" + (result.signal ?? result.status) + ")"}\n${diagnostic.slice(-4800)}`,
    );
  }
}

export function prebuild(
  project: string,
  source: string,
  job: Job,
  applicationId: string,
  env: NodeJS.ProcessEnv,
) {
  const config = JSON.parse(source);
  const app = config.expo ?? config;
  if (!job.dev) {
    app.android = { ...app.android, versionCode: job.base };
    const plugin = "expo-builder-plugin.cjs";
    copyFileSync(
      new URL("./plugin.cjs", import.meta.url),
      join(project, plugin),
    );
    (app.plugins ??= []).push([`./${plugin}`, { splits: job.splits, abis }]);
  }
  writeFileSync(join(project, "app.json"), JSON.stringify(config));
  run(
    process.execPath,
    [
      "node_modules/expo/bin/cli",
      "prebuild",
      "--clean",
      "--platform",
      "android",
      "--no-install",
    ],
    project,
    env,
  );
  const android = join(project, "android");
  const gradle = readFileSync(join(android, "app/build.gradle"), "utf8");
  if (
    /\bapplicationId\s*=?\s*['"]([^'"]+)['"]/.exec(gradle)?.[1] !==
      applicationId ||
    !new RegExp(`\\bversionCode\\s+${job.base}\\b`).test(gradle)
  )
    throw new Error(
      "Generated applicationId or versionCode differs from the plan. Check app.json and the dynamic Expo config.",
    );
  if (!job.dev && !gradle.includes("signingConfig signingConfigs.release"))
    throw new Error(
      "Release plugin missing. Dynamic Expo config must preserve config.plugins.",
    );
  return android;
}

export function gradleArgs(job: Job) {
  const args = [`-PreactNativeArchitectures=${abis.join(",")}`];
  if (!job.dev)
    args.push(
      "-Pexpo.useLegacyPackaging=true",
      "-Pandroid.enableBundleCompression=true",
      "-Pandroid.enableMinifyInReleaseBuilds=true",
      "-Pandroid.enableShrinkResourcesInReleaseBuilds=true",
    );
  if (job.bundle) args.push(":app:bundleRelease");
  if (job.apks.length)
    args.push(job.dev ? ":app:assembleDebug" : ":app:assembleRelease");
  return args;
}
