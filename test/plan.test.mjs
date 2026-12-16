import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { argumentsFor, selectJobs } from "../dist/cli/args.js";
import {
  checkHistory,
  names,
  nextVersion,
  parseSelection,
  planBuild,
} from "../dist/android/plan.js";
import { collectApks, saveBatch } from "../dist/android/artifacts.js";
import { gradleArgs, jobEnvironment } from "../dist/android/project.js";

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), "builder-plan-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
function put(file, data = "") {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
}
test("non-interactive flags have unambiguous outputs", () => {
  const flags = (...args) => argumentsFor(["android", ...args]);
  assert.deepEqual(flags("--store", "bazaar").selection, [2, 3]);
  assert.deepEqual(flags("--store=bazaar", "--bundle").selection, [2]);
  assert.deepEqual(flags("--store", "bazaar", "--apk").selection, [3]);
  assert.deepEqual(flags("--store", "myket").selection, [4]);
  const segments = flags(
    "--split",
    "--store",
    "myket",
    "--offline",
    "--version-code",
    "36",
  );
  assert.deepEqual(segments.selection, [5]);
  assert.equal(segments.offline, true);
  assert.equal(segments.version, "36");
  assert.equal(argumentsFor(["doctor", "--offline"]).offline, true);
  for (const args of [
    ["--dev", "--all"],
    ["--store", "wrong"],
    ["--store", "direct", "--split"],
    ["--store", "bazaar", "--apk", "--bundle"],
    ["--store", "direct", "--store", "myket"],
    ["--all", "--bundle"],
    ["--typo"],
    ["--store"],
  ]) {
    assert.throws(() => flags(...args));
  }
  assert.throws(() => argumentsFor(["setup", "--offline"]));
});
test("menu accepts multiple choices, all or a dev-only selection", () => {
  assert.deepEqual(parseSelection("2,5 6, 5"), [2, 5, 6]);
  assert.deepEqual(parseSelection("All"), [1, 2, 3, 4, 5, 6]);
  for (const answer of ["", "0", "7", "1.5", "dev", "1,2,-1"])
    assert.throws(() => parseSelection(answer));
  assert.equal(planBuild([1])[0].dev, true);
  assert.throws(() => planBuild([1], "12"));
});
test("actual CLI reads piped selections and prompts for release codes only", (t) => {
  const cwd = temp(t);
  put(
    join(cwd, "app.json"),
    JSON.stringify({ expo: { android: { package: "org.example" } } }),
  );
  put(
    join(cwd, "expo-builder.config.json"),
    JSON.stringify({ applicationId: "org.example" }),
  );
  put(join(cwd, "build/31/app-35-myket-x86_64.apk"));
  const select = (input) =>
    spawnSync(process.execPath, [resolve("dist/cli/index.js"), "android"], {
      cwd,
      input,
      encoding: "utf8",
    });
  const dev = select("1\n");
  assert.doesNotMatch(dev.stdout, /Base Android version/);
  assert.match(dev.stdout, /app-dev.apk/);
  assert.doesNotMatch(dev.stderr, /credentials/);
  const jobs = select("2,5,6\n\n");
  assert.match(jobs.stdout, /Base Android version code \[36\]/);
  for (const name of [
    "app-36-bazaar.aab",
    "app-36-bazaar.bin",
    "app-40-myket-x86_64.apk",
    "app-36-direct.apk",
  ])
    assert.ok(jobs.stdout.includes(name));
  assert.notEqual(jobs.status, 0); // No SDK or Expo dependency in this fixture.
  assert.match(select("").stderr, /cancelled/);
});
test("jobs preserve environment, build exactly once per store and keep all split offsets", () => {
  const jobs = planBuild(parseSelection("all"), "31");
  assert.deepEqual(
    jobs.map((j) => j.store),
    ["direct", "bazaar", "myket", "direct"],
  );
  assert.deepEqual(jobs.flatMap(names), [
    "app-dev.apk",
    "app-31-bazaar.apk",
    "app-31-bazaar.aab",
    "app-31-bazaar.bin",
    "app-31-myket.apk",
    "app-32-myket-armeabi-v7a.apk",
    "app-33-myket-arm64-v8a.apk",
    "app-34-myket-x86.apk",
    "app-35-myket-x86_64.apk",
    "app-31-direct.apk",
  ]);
  assert.deepEqual(gradleArgs(jobs[1]).slice(-2), [
    ":app:bundleRelease",
    ":app:assembleRelease",
  ]);
  assert.equal(
    gradleArgs(planBuild([2], "31")[0]).at(-1),
    ":app:bundleRelease",
  );
  assert.equal(gradleArgs(jobs[0]).at(-1), ":app:assembleDebug");
  for (const job of jobs) {
    const env = jobEnvironment(
      {
        APP_STORE: "other",
        EXPO_PUBLIC_API_URL: "https://example.org",
        EXPO_BUILDER_KEY_PASSWORD: "private",
      },
      job,
      true,
    );
    assert.equal(env.APP_STORE, job.store);
    assert.equal(env.EXPO_PUBLIC_API_URL, "https://example.org");
    assert.equal(env.APP_ENV, job.dev ? "local" : "production");
    assert.equal(env.EXPO_BUILDER_RELEASE, job.dev ? "0" : "1");
    assert.equal(env.EXPO_BUILDER_KEY_PASSWORD, undefined);
    assert.equal(env.EXPO_OFFLINE, "1");
    assert.equal(env.SENTRY_DISABLE_AUTO_UPLOAD, "true");
    assert.equal(env.npm_config_offline, "true");
  }
});
test("Android limits include the last ABI code", () => {
  for (const bad of [undefined, "0", "-1", "1.5", "01", "1e2", "2100000001"])
    assert.throws(() => planBuild([6], bad));
  assert.throws(() => planBuild([5], "2099999997"));
  assert.equal(planBuild([5], "2099999996")[0].apks.at(-1).code, 2100000000);
  assert.equal(planBuild([4], "2100000000")[0].base, 2100000000);
});
test("history is per output directory and protects all reserved codes, even for partial releases", async (t) => {
  const root = temp(t);
  const output = join(root, "build");
  put(join(output, "31/app-32-myket-armeabi-v7a.apk"));
  put(join(output, "android-host/app-200-other.apk"));
  assert.equal(nextVersion(output), 36);
  assert.equal(nextVersion(join(root, "other")), 1);
  assert.equal((await selectJobs([6], undefined, output, 1))[0].base, 36);
  for (const [selection, code] of [
    [[6], "34"],
    [[5], "29"],
  ]) {
    assert.throws(
      () => checkHistory(output, planBuild(selection, code), true),
      /overlap/,
    );
  }
  assert.throws(
    () => checkHistory(output, planBuild([3], "31"), false),
    /overwrite/,
  );
  checkHistory(output, planBuild([3], "31"), true);
});
test("APK outputs are matched by ABI with package, code and safe filenames validated", (t) => {
  const root = temp(t);
  const [job] = planBuild([4, 5], "31");
  const elements = job.apks
    .map(({ abi, code }) => ({
      outputFile: `test-${code}.apk`,
      versionCode: code,
      filters: abi ? [{ filterType: "ABI", value: abi }] : [],
    }))
    .reverse();
  const write = () =>
    put(
      join(root, "apk/release/output-metadata.json"),
      JSON.stringify({ applicationId: "org.example", elements }),
    );
  write();
  const collect = () => collectApks(root, job, "org.example");
  assert.deepEqual(
    collect().map((o) => o.from),
    job.apks.map(({ code }) => join(root, "apk/release", `test-${code}.apk`)),
  );
  assert.throws(() => collectApks(root, job, "org.other"));
  assert.throws(() =>
    collectApks(root, planBuild([5], "32")[0], "org.example"),
  );
  elements[0].outputFile = "../bad.apk";
  write();
  assert.throws(collect);
  elements.shift();
  write();
  assert.throws(collect);
});
test("publishing checks for concurrent releases and missing staged outputs before replacing existing data", (t) => {
  const root = temp(t);
  const out = join(root, "out");
  const source = join(root, "stage");
  const name = "31/app-31-bazaar.aab";
  const jobs = planBuild([2], "31");
  put(join(out, name), "old");
  put(join(source, name), "new");
  assert.throws(() => saveBatch(source, out, jobs, false), /overlap/);
  assert.throws(() => saveBatch(source, out, jobs, true), /ENOENT/);
  assert.equal(readFileSync(join(out, name), "utf8"), "old");
  assert.equal(existsSync(join(out, ".expo-builder.lock")), false);
  put(join(source, "31/app-31-bazaar.bin"), "bin");
  assert.equal(saveBatch(source, out, jobs, true).length, 2);
  assert.equal(readFileSync(join(out, name), "utf8"), "new");
});
test("an invalid BIN destination prevents replacing the corresponding AAB", (t) => {
  const root = temp(t);
  const stage = join(root, "stage");
  const output = join(root, "build");
  const bundle = "31/app-31-bazaar.aab";
  const bin = "31/app-31-bazaar.bin";
  put(join(stage, bundle), "replacement");
  put(join(stage, bin), "replacement");
  put(join(output, bundle), "original");
  mkdirSync(join(output, bin));
  assert.throws(
    () => saveBatch(stage, output, planBuild([2], "31"), true),
    /overwrite/,
  );
  assert.equal(readFileSync(join(output, bundle), "utf8"), "original");
});
