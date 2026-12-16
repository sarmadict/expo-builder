import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  certificate,
  generateBin,
  verifyArtifact,
} from "../dist/android/verify.js";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "artifact verification-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  return root;
}

function executable(file, script) {
  writeFileSync(file, "#!/bin/sh\nset -eu\n" + script + "\n", { mode: 0o700 });
}

const fingerprint = "ab".repeat(32);
const expected = {
  packageId: "org.example.app",
  code: 33,
  abi: "arm64-v8a",
  fingerprint,
};

for (const [version, signer] of [
  ["36.0.0", "Signer #1"],
  ["37.0.0", "V2 Signer:"],
]) {
  test(`APK verification checks identity, ABIs and signature with Build Tools ${version}`, (t) => {
    const sdk = fixture(t);
    const tools = join(sdk, "build-tools", version);
    mkdirSync(tools, { recursive: true });
    executable(
      join(tools, "aapt2"),
      `test "$1 $2" = "dump badging"
    echo "package: name='org.example.app' versionCode='33' versionName='1.0'"
    echo "native-code: 'arm64-v8a'"`,
    );
    executable(
      join(tools, "apksigner"),
      `test "$1 $2" = "verify --print-certs"
    echo "${signer} certificate SHA-256 digest: ${fingerprint}"`,
    );
    const file = join(sdk, "release.apk");
    assert.throws(() => verifyArtifact(file, expected, sdk), /Missing/);
    writeFileSync(file, "test");
    verifyArtifact(file, expected, sdk);
    for (const [changes, reason] of [
      [{ packageId: "org.example.other" }, /package/],
      [{ code: 32 }, /version/],
      [{ abi: "x86" }, /ABIs/],
      [{ abi: undefined }, /ABIs/],
      [{ fingerprint: "cd".repeat(32) }, /certificate/],
    ])
      assert.throws(
        () => verifyArtifact(file, { ...expected, ...changes }, sdk),
        reason,
      );
    executable(join(tools, "apksigner"), "exit 1");
    assert.throws(
      () => verifyArtifact(file, expected, sdk),
      /Invalid signature/,
    );
  });
}

test("Bazaar requires a fresh BIN whose signing records match the keystore and passes passwords on stdin", (t) => {
  const root = fixture(t);
  const original = process.env.PATH;
  t.after(() => {
    process.env.PATH = original;
  });
  process.env.PATH = root + ":" + original;
  const key = {
    keystorePath: "test.jks",
    keyAlias: "alias",
    keystorePassword: "test-store",
    keyPassword: "test-key",
  };
  const bundle = join(root, "release.aab");
  const bin = join(root, "release.bin");
  const jar = join(root, "signer.jar");
  writeFileSync(bundle, "test");
  const stdinCheck = `case "$*" in *test-store*|*test-key*) exit 1 ;; esac
  read -r password
  test "$password" = test-store`;
  executable(join(root, "keytool"), stdinCheck + "\nprintf der");
  const signer = `${stdinCheck}
  read -r key
  test "$key" = test-key
  while test "$1" != "--bin"; do shift; done
  printf "version: 0.1.14\\nv2:true,v3:false\\nuniversal.apk\\nZGVy\\nZGVy\\n" > "$2/release.bin"`;
  executable(join(root, "java"), signer);
  assert.equal(generateBin(bundle, jar, key), bin);
  assert.throws(() => generateBin(bundle, jar, key), /pre-existing/);
  rmSync(bin);
  executable(join(root, "java"), signer.replaceAll("ZGVy", "b3RoZXI="));
  assert.throws(() => generateBin(bundle, jar, key), /Incorrect or incomplete/);
  executable(join(root, "keytool"), "cat >&2; exit 1");
  assert.throws(
    () => certificate(key),
    (error) =>
      /certificate/.test(error.message) &&
      !error.message.includes(key.keystorePassword),
  );
});
