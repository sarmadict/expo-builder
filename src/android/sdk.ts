import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { externalPath } from "../core/paths.js";

export const tools = fileURLToPath(new URL("../../tools/", import.meta.url));

type Archive = { archive: string; checksum: string; size?: number };
type Package = Archive & { sdk: number[]; path: string; required: string[] };

// Sizes and SHA-1 hashes from Myket's sdk-archives.csv. Platform 37.0 is a separate SHA-256 pin.
const packages: Package[] = JSON.parse(
  readFileSync(join(tools, "sdk-packages.json"), "utf8"),
);
const signer: Archive = {
  archive: "bundlesigner-0.1.14.jar",
  checksum: "aef2c387f678558e3a4baddab9730fbdca64ef28a0e2e0245491e1088b4968f5",
};

function valid(file: string, archive: Archive): boolean {
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || (archive.size && stat.size !== archive.size))
    return false;
  const hash = createHash(archive.checksum.length === 64 ? "sha256" : "sha1");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const fd = openSync(file, "r");
  try {
    let count;
    while ((count = readSync(fd, buffer)) > 0)
      hash.update(buffer.subarray(0, count));
    return hash.digest("hex") === archive.checksum;
  } finally {
    closeSync(fd);
  }
}

function cache(root: string, archive: Archive): string {
  return externalPath(
    root,
    join(homedir(), ".cache", "expo-builder", archive.archive),
    "Build tool cache",
  );
}

function download(
  root: string,
  archive: Archive,
  source: string,
  legacy?: string,
): string {
  const file = cache(root, archive);
  if (valid(file, archive)) return file;
  mkdirSync(dirname(file), { recursive: true });
  const tmp = mkdtempSync(join(dirname(file), ".download-"));
  try {
    const part = join(tmp, archive.archive);
    if (legacy && valid(legacy, archive)) {
      copyFileSync(legacy, part);
    } else {
      console.log(`Downloading ${archive.archive}`);
      const result = spawnSync(
        "curl",
        [
          "--disable",
          "--proto",
          "=https",
          "--fail",
          "--location",
          "--show-error",
          "--silent",
          "--retry",
          "3",
          "--connect-timeout",
          "15",
          "--output",
          part,
          source,
        ],
        { stdio: "inherit" },
      );
      if (result.status !== 0)
        throw new Error(
          `Could not download ${archive.archive}. Check curl and connectivity to ${new URL(source).hostname}.`,
        );
    }
    if (!valid(part, archive))
      throw new Error(`Size or checksum mismatch for ${archive.archive}.`);
    renameSync(part, file);
    return file;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export function requireSigner(root: string): string {
  const file = cache(root, signer);
  if (!valid(file, signer))
    throw new Error(
      "Missing or invalid Bazaar Bundle Signer. Run expo-builder setup.",
    );
  return file;
}

export function expoVersion(root: string): string {
  const expo = join(root, "node_modules/expo");
  const files = [
    "expo/package.json",
    "expo/bin/cli",
    "expo/template.tgz",
    "react-native/gradle/libs.versions.toml",
  ];
  if (!files.every((file) => existsSync(join(root, "node_modules", file))))
    throw new Error(
      "Install the app's Expo and React Native dependencies with npm ci.",
    );
  const version: string = JSON.parse(
    readFileSync(join(expo, "package.json"), "utf8"),
  ).version;
  if (!packages.some((item) => item.sdk.includes(parseInt(version, 10))))
    throw new Error(`Unsupported Expo SDK ${version}. Expected SDK 57 or 58.`);
  return version;
}

function sdkPath(root: string, env: NodeJS.ProcessEnv): string {
  const fallback =
    process.platform === "darwin" ? "Library/Android/sdk" : "Android/Sdk";
  return externalPath(
    root,
    env.ANDROID_HOME || env.ANDROID_SDK_ROOT || join(homedir(), fallback),
    "Android SDK",
  );
}

function installed(path: string, item: Package): boolean {
  return ["source.properties", ...item.required].every((file) =>
    statSync(join(path, file), { throwIfNoEntry: false })?.isFile(),
  );
}

function missing(root: string, sdk: string): Package[] {
  const version = parseInt(expoVersion(root), 10);
  return packages.filter(
    (item) =>
      item.sdk.includes(version) && !installed(join(sdk, item.path), item),
  );
}

export function resolveSdk(root: string, env: NodeJS.ProcessEnv): string {
  const sdk = sdkPath(root, env);
  const pending = missing(root, sdk);
  if (pending.length)
    throw new Error(
      `Android SDK at ${sdk} needs ${pending.map((item) => item.path).join(", ")}. Run expo-builder setup or set ANDROID_HOME.`,
    );
  return sdk;
}

function install(root: string, sdk: string, item: Package): void {
  if (process.platform !== "linux" || process.arch !== "x64")
    throw new Error(
      "Automatic Android SDK provisioning requires Linux x86_64. Install the SDK with Android Studio and set ANDROID_HOME.",
    );
  const target = externalPath(root, join(sdk, item.path), "SDK package");
  if (existsSync(target))
    throw new Error(
      `Incomplete SDK package at ${target}. Repair it with your SDK manager or use another ANDROID_HOME.`,
    );
  const file = download(
    root,
    item,
    `https://maven.myket.ir/android-sdk/${item.archive}`,
  );
  mkdirSync(dirname(target), { recursive: true });
  const tmp = mkdtempSync(join(dirname(target), ".install-"));
  try {
    const unpacked = join(tmp, "unpacked");
    const result = spawnSync("unzip", ["-q", file, "-d", unpacked], {
      stdio: "inherit",
    });
    if (result.status !== 0)
      throw new Error(
        `Cannot unpack ${item.archive}. Check unzip and available disk space.`,
      );
    const paths = [
      unpacked,
      ...readdirSync(unpacked).map((name) => join(unpacked, name)),
    ];
    const location = paths.find((dir) =>
      existsSync(join(dir, "source.properties")),
    );
    if (!location)
      throw new Error(`Missing source.properties in ${item.archive}.`);
    const metadata = join(location, "package.xml");
    if (item.path === "platforms/android-37.0" && !existsSync(metadata))
      copyFileSync(join(tools, "platform-37.0-package.xml"), metadata);
    if (!installed(location, item))
      throw new Error(`Incomplete SDK package in ${item.archive}.`);
    renameSync(location, target);
    console.log(`Installed ${item.path}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export function provision(root: string, env: NodeJS.ProcessEnv): void {
  const sdk = sdkPath(root, env);
  for (const item of missing(root, sdk)) install(root, sdk, item);
  download(
    root,
    signer,
    `https://github.com/cafebazaar/bundle-signer/releases/download/v0.1.14/${signer.archive}`,
    join(root, "build", signer.archive),
  );
}
