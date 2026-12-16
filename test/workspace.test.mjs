import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  existsSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { loadConfig, loadEnvironment } from "../dist/core/config.js";
import { snapshot, withWorkspace } from "../dist/core/workspace.js";
import {
  credentialsPath,
  readCredentials,
} from "../dist/android/credentials.js";
import { run } from "../dist/android/project.js";

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), "expo-build-test-"));
  const root = join(base, "project");
  mkdirSync(root);
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return { root, base };
}
function write(file, data = "") {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
}
test("config rejects invalid IDs, unknown settings and attempted source escapes", (t) => {
  const { root } = fixture(t);
  const file = join(root, "expo-builder.config.json");
  assert.throws(() => loadConfig(root));
  const config = {
    applicationId: "com.example.app",
    include: ["common"],
    credentialsFile: "../vault/credentials.json",
  };
  for (const invalid of [
    { applicationId: "bad" },
    { extra: true },
    { credentialsFile: "" },
    { certificateSha256: "no" },
    { include: ["../sibling"] },
    { include: ["build"] },
    { include: ["."] },
  ]) {
    write(file, JSON.stringify({ ...config, ...invalid }));
    assert.throws(() => loadConfig(root));
  }
  write(file, JSON.stringify(config));
  assert.deepEqual(loadConfig(root), config);
});
test("dotenv mode selection, process precedence and CI flags are stable", (t) => {
  const { root } = fixture(t);
  write(join(root, ".env"), "DEFAULT=base\nMODE=base");
  write(join(root, ".env.production.local"), "MODE=release\nAPI=default");
  write(join(root, ".env.development.local"), "MODE=dev");
  const prod = loadEnvironment(root, false, {
    API: "override",
    NODE_ENV: "development",
  });
  assert.equal(prod.MODE, "release");
  assert.equal(prod.API, "override");
  assert.equal(prod.DEFAULT, "base");
  assert.equal(prod.NODE_ENV, "production");
  assert.equal(prod.EXPO_NO_DOTENV, "1");
  const dev = loadEnvironment(root, true, {});
  assert.equal(dev.MODE, "dev");
  assert.equal(dev.API, undefined);
});
test("credentials are resolved relative to their file and never printed on errors", (t) => {
  const { root, base } = fixture(t);
  const file = join(base, "vault", "credentials.json");
  assert.equal(
    credentialsPath(root, undefined, {}),
    join(root, "credentials.json"),
  );
  assert.equal(credentialsPath(root, "../vault/credentials.json", {}), file);
  assert.equal(
    credentialsPath(root, "unused", { EXPO_BUILDER_CREDENTIALS: file }),
    file,
  );
  assert.throws(() => readCredentials(file, {}), /credentials.json/);
  write(file, '{"password":"do-not-print"');
  assert.throws(
    () => readCredentials(file, {}),
    (error) => !error.message.includes("do-not-print"),
  );
  const keystore = {
    keystorePath: "android/upload.jks",
    keyAlias: "alias",
    keyPassword: "sample",
    keystorePassword: "sample",
  };
  write(file, JSON.stringify({ android: { keystore } }));
  assert.throws(() => readCredentials(file, {}), /keystore/);
  const path = join(base, "vault", keystore.keystorePath);
  write(path);
  assert.equal(readCredentials(file, {}).keystorePath, path);
  const env = {
    EXPO_BUILDER_KEYSTORE_PATH: path,
    EXPO_BUILDER_KEY_ALIAS: "other",
    EXPO_BUILDER_KEY_PASSWORD: "override",
    EXPO_BUILDER_KEYSTORE_PASSWORD: "override2",
  };
  assert.deepEqual(readCredentials(file, env), {
    keystorePath: path,
    keyAlias: "other",
    keyPassword: "override",
    keystorePassword: "override2",
  });
  assert.throws(
    () => readCredentials(file, { ...env, EXPO_BUILDER_KEY_PASSWORD: "" }),
    /Incomplete/,
  );
});
test("failed commands redact signing secrets and environment tokens", (t) => {
  const { root } = fixture(t);
  assert.throws(
    () =>
      run(
        process.execPath,
        [
          "-e",
          'console.error("failure",process.env.AUTH_TOKEN,process.env.EXAMPLE);process.exit(1)',
        ],
        root,
        { AUTH_TOKEN: "token-value", EXAMPLE: "password-value" },
        ["password-value"],
      ),
    (error) =>
      error.message.includes("failure") && !error.message.includes("-value"),
  );
});
test("workspaces reject symlinks into checkout, isolate dependencies and clean up on failure", (t) => {
  const { root, base } = fixture(t);
  const work = join(base, "work");
  const env = { EXPO_BUILDER_WORK_ROOT: work };
  const link = join(base, "linked");
  symlinkSync(root, link);
  assert.throws(
    () =>
      withWorkspace(
        root,
        { EXPO_BUILDER_WORK_ROOT: join(link, "temp") },
        () => {},
      ),
    /outside/,
  );
  assert.equal(existsSync(join(root, "temp")), false);
  for (const path of [
    "build/host/file",
    "android/app/build.gradle",
    "credentials.json",
    "src/credentials.json",
    "assets/key.jks",
    "src/.env.local",
    "common/private.txt",
    "node_modules/native/android/build/cache",
    "node_modules/native/android/.cxx/cache",
    "node_modules/dep/build/main.js",
    "node_modules/expo/bin/cli",
    "src/index.ts",
  ])
    write(join(root, path), "original");
  symlinkSync(base, join(root, "src", "outside"));
  let workspace;
  assert.throws(
    () =>
      withWorkspace(root, env, (dir) => {
        workspace = dir;
        const copy = snapshot(
          root,
          dir,
          ["common"],
          [join(root, "common/private.txt")],
        );
        for (const path of [
          "build",
          "android",
          "credentials.json",
          "src/credentials.json",
          "assets/key.jks",
          "src/.env.local",
          "common/private.txt",
          "src/outside",
          "node_modules/native/android/build",
          "node_modules/native/android/.cxx",
        ])
          assert.equal(existsSync(join(copy, path)), false, path);
        for (const file of ["node_modules/dep/build/main.js", "src/index.ts"]) {
          assert.equal(readFileSync(join(copy, file), "utf8"), "original");
          write(join(copy, file), "new");
          assert.equal(readFileSync(join(root, file), "utf8"), "original");
        }
        throw new Error("test failure");
      }),
    /test failure/,
  );
  assert.equal(existsSync(workspace), false);
});
