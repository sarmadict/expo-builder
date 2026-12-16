import { homedir } from "node:os";
import { join } from "node:path";
import { readFileSync, statSync } from "node:fs";
import { loadEnvironment, type Config } from "../core/config.js";
import { externalPath } from "../core/paths.js";
import { snapshot, withWorkspace } from "../core/workspace.js";
import { saveBatch, stageArtifacts } from "./artifacts.js";
import { credentialsPath, readCredentials } from "./credentials.js";
import { gradleCommand, requireSigner, resolveSdk } from "./host.js";
import { checkHistory, names, type Job } from "./plan.js";
import {
  gradleArgs,
  jobEnvironment,
  prebuild,
  run,
  signingEnvironment,
} from "./project.js";
import { certificate } from "./verify.js";

type BuildOptions = { output: string; offline: boolean; overwrite: boolean };

export function build(
  root: string,
  config: Config,
  jobs: Job[],
  options: BuildOptions,
) {
  const start = Date.now();
  const { output, offline, overwrite } = options;
  console.log(
    `Android plan for ${config.applicationId} → ${output}${offline ? " (offline)" : ""}`,
  );
  for (const job of jobs)
    console.log(
      `  ${job.dev ? "Development" : job.store}: ${names(job).join(", ")}`,
    );
  checkHistory(output, jobs, overwrite);
  const sdk = resolveSdk(root, process.env);
  const release = jobs.some((job) => !job.dev);
  const prod = release
    ? loadEnvironment(root, false, process.env)
    : process.env;
  const file = credentialsPath(root, config.credentialsFile, prod);
  const key = release ? readCredentials(file, prod) : undefined;
  const releaseHash = key && certificate(key, config.certificateSha256);
  const jar = jobs.some((job) => job.bundle) ? requireSigner(root) : undefined;
  const files: string[] = [];
  for (const dev of [true, false]) {
    const batch = jobs.filter((job) => job.dev === dev);
    if (!batch.length) continue;
    const env = dev ? loadEnvironment(root, true, process.env) : prod;
    env.ANDROID_HOME = env.ANDROID_SDK_ROOT = sdk;
    env.GRADLE_USER_HOME = externalPath(
      root,
      env.GRADLE_USER_HOME || join(homedir(), ".gradle"),
      "GRADLE_USER_HOME",
    );
    withWorkspace(root, env, (dir) => {
      const project = snapshot(root, dir, config.include, [
        file,
        ...(key ? [key.keystorePath] : []),
      ]);
      const source = readFileSync(join(project, "app.json"), "utf8");
      for (const job of batch) {
        const label = dev ? "development" : job.store;
        console.log(`Prebuilding ${label}…`);
        const jobEnv = jobEnvironment(env, job, offline);
        const android = prebuild(
          project,
          source,
          job,
          config.applicationId,
          jobEnv,
        );
        const fingerprint =
          releaseHash && !dev
            ? releaseHash
            : certificate({
                keystorePath: join(android, "app/debug.keystore"),
                keyAlias: "androiddebugkey",
                keystorePassword: "android",
                keyPassword: "android",
              });
        const [gradle, ...args] = gradleCommand(android, jobEnv, offline);
        if (!dev && key)
          Object.assign(jobEnv, signingEnvironment(env, file, key));
        console.log(`Running Gradle for ${label}…`);
        run(
          gradle,
          [...args, ...gradleArgs(job)],
          android,
          jobEnv,
          key ? [key.keystorePassword, key.keyPassword] : [],
        );
        console.log(`Verifying ${label}…`);
        stageArtifacts(
          join(android, "app/build/outputs"),
          dir,
          job,
          config.applicationId,
          sdk,
          fingerprint,
          key,
          jar,
        );
      }
      files.push(...saveBatch(dir, output, batch, overwrite));
    });
  }
  console.log(
    `Built ${files.length} files in ${((Date.now() - start) / 1000).toFixed(1)} s`,
  );
  for (const path of files)
    console.log(
      `  ${path} (${(statSync(path).size / 1048576).toFixed(1)} MiB)`,
    );
}
