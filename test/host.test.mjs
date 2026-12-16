import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { gradleCommand, resolveSdk } from "../dist/android/host.js";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "expo-builder-host-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function put(file, content = "") {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

for (const [expo, gradle, cacheId] of [
  [57, "9.3.1", "2uzn6d13jfarawjt55bk8wxrq"],
  [58, "9.4.1", "8awibv7ofeorb85wbyqauw090"],
]) {
  test(`Expo ${expo} uses the installed SDK target and refuses project-local SDKs`, (t) => {
    const dir = fixture(t);
    const root = join(dir, "project");
    const sdk = join(dir, "sdk");
    const modules = join(root, "node_modules");
    put(
      join(modules, "expo/package.json"),
      JSON.stringify({ version: expo + ".0.1" }),
    );
    put(join(modules, "expo/bin/cli"));
    put(join(modules, "expo/template.tgz"));
    put(join(modules, "react-native/gradle/libs.versions.toml"));
    assert.throws(
      () => resolveSdk(root, { ANDROID_HOME: "./build/sdk" }),
      /outside/,
    );
    const env = { ANDROID_HOME: sdk };
    const platform =
      expo === 57 ? "platforms/android-36" : "platforms/android-37.0";
    assert.throws(
      () => resolveSdk(root, env),
      (error) => error.message.includes(platform),
    );
    const packages = JSON.parse(
      readFileSync(
        new URL("../tools/sdk-packages.json", import.meta.url),
        "utf8",
      ),
    );
    for (const entry of packages.filter((item) => item.sdk.includes(expo))) {
      for (const file of ["source.properties", ...entry.required]) {
        put(join(sdk, entry.path, file));
      }
    }
    assert.equal(resolveSdk(root, env), sdk);
    rmSync(join(sdk, platform, "android.jar"));
    assert.throws(() => resolveSdk(root, env), /expo-builder setup/);
  });

  test(`Gradle ${gradle} offline only launches a completed matching distribution, never the wrapper`, (t) => {
    const dir = fixture(t);
    const android = join(dir, "android");
    const home = join(dir, "gradle user home");
    const env = { GRADLE_USER_HOME: home };
    const name = "gradle-" + gradle + "-bin";
    const file = join(android, "gradle/wrapper/gradle-wrapper.properties");
    const original =
      "distributionUrl=https\\://services.gradle.org/distributions/" +
      name +
      ".zip\n";
    put(file, original);
    put(join(android, "gradle.properties"));
    const dist = join(home, "wrapper/dists", name, cacheId);
    const exe = join(dist, "gradle-" + gradle, "bin/gradle");
    put(exe);
    assert.throws(() => gradleCommand(android, env, true), /without --offline/);
    put(join(dist, name + ".zip.ok"));
    const [command, ...args] = gradleCommand(android, env, true);
    assert.equal(command, exe);
    assert.ok(args.includes("--offline"));
    assert.ok(args.includes("-Pandroid.builder.sdkDownload=false"));
    assert.ok(existsSync(args[args.indexOf("--init-script") + 1]));
    assert.equal(readFileSync(file, "utf8"), original);
    assert.throws(
      () =>
        gradleCommand(android, { ...env, EXPO_BUILDER_MIRROR: "off" }, true),
      /not cached/,
    );
  });
}

test("online mirror uses the generated wrapper and never changes user Gradle settings", (t) => {
  const dir = fixture(t);
  const android = join(dir, "android");
  const home = join(dir, "home");
  const file = join(android, "gradle/wrapper/gradle-wrapper.properties");
  put(
    file,
    "distributionUrl=https\\://services.gradle.org/distributions/gradle-9.4.1-bin.zip\n",
  );
  put(join(android, "gradle.properties"));
  put(join(home, "gradle.properties"), "org.gradle.workers.max=2");
  const env = { GRADLE_USER_HOME: home };
  const [command, ...args] = gradleCommand(android, env, false);
  assert.equal(command, join(android, "gradlew"));
  assert.ok(!args.includes("--offline"));
  assert.match(
    readFileSync(file, "utf8"),
    /maven\.myket\.ir\/gradle\/distributions/,
  );
  assert.match(
    readFileSync(file, "utf8"),
    /^distributionSha256Sum=[a-f0-9]{64}$/m,
  );
  const vanilla = gradleCommand(
    android,
    { ...env, EXPO_BUILDER_MIRROR: "off" },
    false,
  );
  assert.ok(!vanilla.includes("--init-script"));
  assert.match(readFileSync(file, "utf8"), /services\.gradle\.org/);
  assert.equal(
    readFileSync(join(home, "gradle.properties"), "utf8"),
    "org.gradle.workers.max=2",
  );
  assert.equal(
    readFileSync(join(android, "gradle.properties"), "utf8").match(
      /org.gradle.caching=true/g,
    )?.length,
    1,
  );
});
