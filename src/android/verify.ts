import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SigningKey } from "./credentials.js";
import { abis } from "./plan.js";

type Expected = {
  packageId: string;
  code: number;
  abi?: string;
  fingerprint: string;
};

// Capture diagnostics, especially for keystore operations. Do not echo tool output or passwords.
function run(tool: string, args: string[], failure: string, input?: string) {
  const result = spawnSync(tool, args, { input, maxBuffer: 8 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    throw new Error(
      `${failure} (${basename(tool)}: ${result.error?.message ?? result.signal ?? result.status})`,
    );
  }
  return result.stdout;
}

function exportCertificate(key: SigningKey) {
  return run(
    "keytool",
    ["-exportcert", "-keystore", key.keystorePath, "-alias", key.keyAlias],
    "Cannot read signing certificate. Check the keystore, alias and password",
    key.keystorePassword + "\n",
  );
}

export function certificate(key: SigningKey, pin?: string): string {
  const hash = createHash("sha256")
    .update(exportCertificate(key))
    .digest("hex");
  if (pin && hash !== pin.toLowerCase()) {
    throw new Error(
      "Release signing certificate does not match certificateSha256.",
    );
  }
  return hash;
}

function inspectApk(file: string, sdk: string) {
  const tools = ["37.0.0", "36.0.0"]
    .map((version) => join(sdk, "build-tools", version))
    .find(
      (dir) =>
        existsSync(join(dir, "aapt2")) && existsSync(join(dir, "apksigner")),
    );
  if (!tools)
    throw new Error(
      "Android Build Tools 37 or 36 are missing. Run expo-builder setup.",
    );
  const name = basename(file);
  const badging = run(
    join(tools, "aapt2"),
    ["dump", "badging", file],
    `Cannot read ${name} manifest`,
  ).toString();
  const identity = /^package: name='([^']+)' versionCode='(\d+)'/m.exec(
    badging,
  );
  const nativeCode = /^native-code: (.*)$/m.exec(badging)?.[1] ?? "";
  const signature = run(
    join(tools, "apksigner"),
    ["verify", "--print-certs", file],
    `Invalid signature on ${name}`,
  ).toString();
  // SDK 36 prints "Signer #1", SDK 37 prints the signature scheme, e.g. "V2 Signer:".
  const hashes = [
    ...signature.matchAll(/certificate SHA-256 digest: ([0-9a-f]{64})/gi),
  ].map((match) => match[1].toLowerCase());
  return {
    packageId: identity?.[1],
    code: Number(identity?.[2]),
    architectures: [...nativeCode.matchAll(/'([^']+)'/g)].map(
      (match) => match[1],
    ),
    fingerprint: new Set(hashes).size === 1 ? hashes[0] : undefined,
  };
}

function inspectBundle(file: string, jar?: string) {
  if (!jar)
    throw new Error("Bazaar Bundle Signer is required to verify the AAB.");
  const helper = fileURLToPath(
    new URL("../../tools/VerifyBundle.java", import.meta.url),
  );
  const result = run(
    "java",
    ["-cp", jar, helper, file],
    `Failed to verify signed entries in ${basename(file)}. Check the bundle, JDK and Bazaar Bundle Signer`,
  );
  const [packageId, code, architectures, fingerprint] = result
    .toString()
    .trim()
    .split(/\r?\n/);
  return {
    packageId,
    code: Number(code),
    architectures: architectures?.split(" ") ?? [],
    fingerprint,
  };
}

export function verifyArtifact(
  file: string,
  expected: Expected,
  sdk: string,
  jar?: string,
): void {
  const name = basename(file);
  const info = statSync(file, { throwIfNoEntry: false });
  if (!info?.isFile() || !info.size)
    throw new Error(`Missing or empty Android artifact: ${name}.`);
  const actual = file.endsWith(".aab")
    ? inspectBundle(file, jar)
    : inspectApk(file, sdk);
  if (
    actual.packageId !== expected.packageId ||
    actual.code !== expected.code
  ) {
    throw new Error(
      `${name} must have package ${expected.packageId} and version code ${expected.code}.`,
    );
  }
  const required = expected.abi ? [expected.abi] : [...abis];
  if (required.sort().join() !== actual.architectures.sort().join()) {
    throw new Error(
      `${name} must include exactly these ABIs: ${required.join(", ")}.`,
    );
  }
  if (!actual.fingerprint || actual.fingerprint !== expected.fingerprint) {
    throw new Error(
      `${name} signing certificate does not match the selected keystore.`,
    );
  }
}

export function generateBin(
  bundle: string,
  jar: string,
  key: SigningKey,
): string {
  const bin = bundle.replace(/\.aab$/, ".bin");
  if (existsSync(bin))
    throw new Error(
      `Refusing to reuse a pre-existing BIN for ${basename(bundle)}.`,
    );
  run(
    "java",
    [
      "-jar",
      jar,
      "genbin",
      "--v2-signing-enabled",
      "true",
      "--v3-signing-enabled",
      "false",
      "--bundle",
      bundle,
      "--bin",
      dirname(bundle),
      "--ks",
      key.keystorePath,
      "--ks-key-alias",
      key.keyAlias,
      "--ks-pass",
      "stdin",
      "--key-pass",
      "stdin",
    ],
    "Bazaar Bundle Signer failed. Check the bundle and signing credentials",
    `${key.keystorePassword}\n${key.keyPassword}\n`,
  );
  if (!statSync(bin, { throwIfNoEntry: false })?.size) {
    throw new Error(`Missing or empty Bazaar BIN for ${basename(bundle)}.`);
  }
  // Signer 0.1.14 emits an APK name and two serialized signing records per variant.
  // Check each signing record for the DER certificate without deserializing Java objects.
  const [, schemes, ...records] = readFileSync(bin, "utf8")
    .trimEnd()
    .split(/\r?\n/);
  const der = exportCertificate(key);
  if (
    schemes !== "v2:true,v3:false" ||
    !records.includes("universal.apk") ||
    records.length % 3 ||
    records.some((value, i) =>
      i % 3 === 0
        ? !value.endsWith(".apk")
        : !Buffer.from(value, "base64").includes(der),
    )
  ) {
    throw new Error(
      `Incorrect or incomplete Bazaar BIN for ${basename(bundle)}.`,
    );
  }
  return bin;
}
