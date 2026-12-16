import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { externalPath } from "../core/paths.js";
import {
  expoVersion,
  provision,
  requireSigner,
  resolveSdk,
  tools,
} from "./sdk.js";

export { resolveSdk, requireSigner };

const wrapperFile = "gradle/wrapper/gradle-wrapper.properties";
const upstream = "https://services.gradle.org/distributions/";
const mirror = "https://maven.myket.ir/gradle/distributions/";
// Pinned from https://services.gradle.org/distributions/gradle-<version>-bin.zip.sha256
const distributionHashes: Record<string, string> = {
  "9.3.1": "b266d5ff6b90eada6dc3b20cb090e3731302e553a27c5d3e4df1f0d76beaff06",
  "9.4.1": "2ab2958f2a1e51120c326cad6f385153bb11ee93b3c216c5fccebfdfbb7ec6cb",
};

function distribution(properties: string, env: NodeJS.ProcessEnv) {
  const current = /^distributionUrl=(.*)$/m
    .exec(properties)?.[1]
    ?.trim()
    .replace("https\\:", "https:");
  const version = current?.match(/\/gradle-(\d+(?:\.\d+)+)-bin\.zip$/)?.[1];
  if (
    !version ||
    (!current?.startsWith(upstream) && !current?.startsWith(mirror))
  )
    throw new Error(
      "Cannot identify the Gradle distribution in the generated Android wrapper.",
    );
  const myket = env.EXPO_BUILDER_MIRROR !== "off";
  const name = `gradle-${version}-bin`;
  const url = (myket ? mirror : upstream) + name + ".zip";
  return { version, name, url, myket };
}

// --offline only takes effect *after* gradlew downloads Gradle. Invoke the
// template's matching cached distribution directly. PathAssembler hashes the URL
// (MD5, unsigned base 36) to separate wrapper installations by source.
function offlineGradle(
  home: string,
  dist: ReturnType<typeof distribution>,
): string {
  for (const url of new Set([dist.url, upstream + dist.name + ".zip"])) {
    const id = BigInt(
      "0x" + createHash("md5").update(url).digest("hex"),
    ).toString(36);
    const dir = join(home, "wrapper/dists", dist.name, id);
    const bin = join(dir, `gradle-${dist.version}`, "bin/gradle");
    if (existsSync(join(dir, dist.name + ".zip.ok")) && existsSync(bin))
      return bin;
  }
  throw new Error(
    `Gradle ${dist.version} is not cached in ${home}. Build once without --offline or point GRADLE_USER_HOME at a populated cache.`,
  );
}

export function gradleCommand(
  android: string,
  env: NodeJS.ProcessEnv,
  offline: boolean,
): string[] {
  const file = join(android, wrapperFile);
  const props = readFileSync(file, "utf8");
  const dist = distribution(props, env);
  const args = ["-Pandroid.builder.sdkDownload=false"];
  let exe = join(android, "gradlew");
  if (offline) {
    exe = offlineGradle(
      env.GRADLE_USER_HOME || join(homedir(), ".gradle"),
      dist,
    );
    args.push(
      "--offline",
      "-Porg.gradle.java.installations.auto-download=false",
    );
  } else {
    let updated = props.replace(
      /^distributionUrl=.*$/m,
      "distributionUrl=" + dist.url.replace("https:", "https\\:"),
    );
    if (
      distributionHashes[dist.version] &&
      !/^distributionSha256Sum=/m.test(updated)
    ) {
      updated +=
        "\ndistributionSha256Sum=" + distributionHashes[dist.version] + "\n";
    }
    writeFileSync(file, updated);
  }
  if (dist.myket)
    args.push("--init-script", join(tools, "myket-maven.init.gradle"));
  const defaults = readFileSync(join(tools, "gradle.properties"), "utf8");
  const path = join(android, "gradle.properties");
  if (!readFileSync(path, "utf8").includes(defaults))
    appendFileSync(path, "\n" + defaults);
  return [exe, ...args];
}

function checkJdk(env: NodeJS.ProcessEnv): void {
  const commands = ["java", "javac", "keytool"];
  if (env.JAVA_HOME) commands.push(join(env.JAVA_HOME, "bin", "java"));
  for (const cmd of commands) {
    const result = spawnSync(cmd, [cmd === "keytool" ? "-help" : "-version"], {
      encoding: "utf8",
      env,
    });
    const version = /\b(?:version |javac )"?(\d+)/.exec(
      result.stdout + result.stderr,
    );
    if (
      result.status !== 0 ||
      (cmd !== "keytool" && Number(version?.[1] ?? 0) < 17)
    ) {
      throw new Error(
        `Install JDK 17+ and check JAVA_HOME and PATH. Failed to run a compatible ${cmd}.`,
      );
    }
  }
}

export function setup(root: string, env: NodeJS.ProcessEnv): void {
  checkJdk(env);
  provision(root, env);
  doctor(root, env, false);
}

export function doctor(
  root: string,
  env: NodeJS.ProcessEnv,
  offline: boolean,
): void {
  checkJdk(env);
  console.log(
    `Node ${process.version}, Java tools available, Expo ${expoVersion(root)}`,
  );
  console.log(`Android SDK: ${resolveSdk(root, env)}`);
  const home = externalPath(
    root,
    env.GRADLE_USER_HOME || join(homedir(), ".gradle"),
    "Gradle user home",
  );
  const template = join(root, "node_modules/expo/template.tgz");
  const result = spawnSync(
    "tar",
    ["-xOzf", template, "package/android/" + wrapperFile],
    { encoding: "utf8", env },
  );
  if (result.status !== 0)
    throw new Error(
      "Cannot inspect the local Expo Android template. Check tar and reinstall app dependencies with npm ci.",
    );
  const dist = distribution(result.stdout, env);
  console.log(
    `Gradle ${dist.version} (${dist.myket ? "Myket mirror" : "upstream"}), cache: ${home}`,
  );
  if (offline) {
    console.log(`Offline Gradle: ${offlineGradle(home, dist)}`);
    if (
      !existsSync(join(home, "caches/modules-2/files-2.1")) &&
      !env.GRADLE_RO_DEP_CACHE
    )
      throw new Error(
        "Gradle dependency cache is missing. Build once without --offline.",
      );
    console.log(
      "The build itself checks availability of all offline Maven dependencies.",
    );
  }
  try {
    console.log(`Bazaar Bundle Signer: ${requireSigner(root)}`);
  } catch {
    console.warn(
      "Bazaar Bundle Signer unavailable. Run expo-builder setup before building an AAB.",
    );
  }
}
