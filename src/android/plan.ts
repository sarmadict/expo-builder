import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const abis = ["armeabi-v7a", "arm64-v8a", "x86", "x86_64"] as const;
export type Store = "bazaar" | "myket" | "direct";
export type Apk = { name: string; code: number; abi?: string };
export type Job = {
  store: Store;
  dev: boolean;
  base: number;
  apks: Apk[];
  bundle: boolean;
  splits: boolean;
};

export const menu = [
  "Development APK",
  "Bazaar AAB + BIN",
  "Bazaar full APK",
  "Myket full APK",
  "Myket APK segments (one per architecture)",
  "Direct full APK",
];

export function parseSelection(answer: string): number[] {
  const input = answer.trim().toLowerCase();
  if (input === "all") return menu.map((_, i) => i + 1);
  const items = input.split(/[,\s]+/);
  if (!items.every((item) => /^[1-6]$/.test(item)))
    throw new Error("Choose numbers from 1 to 6, or all.");
  return [...new Set(items.map(Number))];
}

export function history(dir: string) {
  const ranges: { base: number; last: number }[] = [];
  if (existsSync(dir)) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^\d+$/.test(entry.name)) continue;
      const base = Number(entry.name);
      let last = 0;
      for (const file of readdirSync(join(dir, entry.name))) {
        const match = /^app-(\d+)-.*\.(apk|aab|bin)$/.exec(file);
        if (match)
          last = Math.max(
            last,
            Number(match[1]),
            abis.some((abi) => file.endsWith(`-myket-${abi}.apk`))
              ? base + abis.length
              : base,
          );
      }
      if (last) ranges.push({ base, last });
    }
  }
  return ranges;
}

export function nextVersion(dir: string) {
  return Math.max(0, ...history(dir).map((entry) => entry.last)) + 1;
}

export function checkHistory(dir: string, jobs: Job[], overwrite: boolean) {
  const job = jobs.find((j) => !j.dev);
  if (!job) return;
  const last = job.base + (jobs.some((j) => j.splits) ? abis.length : 0);
  for (const prior of history(dir)) {
    if (prior.base === job.base && overwrite) continue;
    if (job.base <= prior.last && prior.base <= last)
      throw new Error(
        `Version codes overlap release ${prior.base}. Choose a new base or explicitly --overwrite that same release.`,
      );
  }
}

export function planBuild(
  selection: number[],
  version?: string,
  debugCode = 1,
): Job[] {
  if (
    !selection.length ||
    selection.some((n) => !Number.isInteger(n) || n < 1 || n > 6)
  )
    throw new Error("Invalid Android build selection.");
  const has = (n: number) => selection.includes(n);
  if (
    has(1) &&
    (!Number.isInteger(debugCode) || debugCode < 1 || debugCode > 2100000000)
  )
    throw new Error("Invalid Android versionCode in app.json.");
  const base = Number(version);
  const max = 2100000000 - (has(5) ? abis.length : 0);
  if (selection.some((n) => n !== 1)) {
    if (!/^[1-9]\d*$/.test(version ?? "") || base > max)
      throw new Error(
        `Android version code must be an integer from 1 to ${max}.`,
      );
  } else if (version !== undefined)
    throw new Error("Development builds do not accept --version-code.");
  const jobs: Job[] = [];
  if (has(1))
    jobs.push({
      dev: true,
      store: "direct",
      bundle: false,
      splits: false,
      base: debugCode,
      apks: [{ name: "app-dev.apk", code: debugCode }],
    });
  for (const [option, store] of [
    [3, "bazaar"],
    [4, "myket"],
    [6, "direct"],
  ] as const) {
    const bundle = store === "bazaar" && has(2);
    const splits = store === "myket" && has(5);
    const apks: Apk[] = [];
    if (has(option))
      apks.push({ name: `app-${base}-${store}.apk`, code: base });
    if (splits)
      abis.forEach((abi, i) => {
        const code = base + i + 1;
        apks.push({ name: `app-${code}-myket-${abi}.apk`, abi, code });
      });
    if (bundle || apks.length)
      jobs.push({ store, dev: false, base, apks, bundle, splits });
  }
  return jobs;
}

export function names(job: Job) {
  const files = job.apks.map((apk) => apk.name);
  if (job.bundle)
    files.push(`app-${job.base}-bazaar.aab`, `app-${job.base}-bazaar.bin`);
  return files;
}
