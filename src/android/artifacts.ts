import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { checkHistory, names, type Job } from "./plan.js";
import type { SigningKey } from "./credentials.js";
import { generateBin, verifyArtifact } from "./verify.js";

type Entry = {
  outputFile: string;
  versionCode: number;
  filters: { filterType: string; value: string }[];
};

export function collectApks(outputs: string, job: Job, applicationId: string) {
  if (!job.apks.length) return [];
  const dir = join(outputs, "apk", job.dev ? "debug" : "release");
  const metadata = join(dir, "output-metadata.json");
  if (!existsSync(metadata))
    throw new Error(`Missing Gradle APK metadata at ${metadata}`);
  const {
    elements,
    applicationId: id,
  }: { elements: Entry[]; applicationId: string } = JSON.parse(
    readFileSync(metadata, "utf8"),
  );
  if (id !== applicationId)
    throw new Error(`Expected Gradle applicationId ${applicationId}.`);
  return job.apks.map((apk) => {
    const matches = elements.filter(
      (item) =>
        item.filters.find((filter) => filter.filterType === "ABI")?.value ===
        apk.abi,
    );
    const entry = matches[0];
    if (
      matches.length !== 1 ||
      entry.versionCode !== apk.code ||
      basename(entry.outputFile) !== entry.outputFile ||
      !entry.outputFile.endsWith(".apk")
    )
      throw new Error(`Missing or incorrect Android output for ${apk.name}.`);
    return { ...apk, from: join(dir, entry.outputFile) };
  });
}

export function stageArtifacts(
  outputs: string,
  stage: string,
  job: Job,
  packageId: string,
  sdk: string,
  fingerprint: string,
  key?: SigningKey,
  jar?: string,
) {
  const folder = join(stage, job.dev ? "dev" : String(job.base));
  mkdirSync(folder, { recursive: true });
  for (const apk of collectApks(outputs, job, packageId)) {
    const file = join(folder, apk.name);
    copyFileSync(apk.from, file, constants.COPYFILE_EXCL);
    verifyArtifact(file, { ...apk, packageId, fingerprint }, sdk);
  }
  if (job.bundle) {
    if (!key || !jar) throw new Error("Missing Bazaar signing prerequisites.");
    const bundle = join(folder, `app-${job.base}-bazaar.aab`);
    copyFileSync(
      join(outputs, "bundle/release/app-release.aab"),
      bundle,
      constants.COPYFILE_EXCL,
    );
    verifyArtifact(
      bundle,
      { packageId, code: job.base, fingerprint },
      sdk,
      jar,
    );
    generateBin(bundle, jar, key);
  }
}

export function saveBatch(
  stage: string,
  output: string,
  jobs: Job[],
  overwrite: boolean,
) {
  mkdirSync(output, { recursive: true });
  const lock = join(output, ".expo-builder.lock");
  if (existsSync(lock))
    throw new Error(
      `Another build is saving here. Check ${lock} before retrying.`,
    );
  mkdirSync(lock);
  try {
    checkHistory(output, jobs, overwrite);
    const files = jobs.flatMap((job) =>
      names(job).map((name) => join(job.dev ? "dev" : String(job.base), name)),
    );
    for (const file of files) {
      const dest = join(output, file);
      const folder = dirname(dest);
      if (lstatSync(folder, { throwIfNoEntry: false })?.isSymbolicLink())
        throw new Error("Refusing to write to a linked output directory.");
      const existing = lstatSync(dest, { throwIfNoEntry: false });
      if (existing && (!existing.isFile() || (!jobs[0].dev && !overwrite)))
        throw new Error(`Refusing to overwrite ${dest}.`);
      mkdirSync(folder, { recursive: true });
    }
    const tmp = mkdtempSync(join(lock, "stage-"));
    for (const file of files)
      copyFileSync(join(stage, file), join(tmp, basename(file)));
    return files.map((file) => {
      const dest = join(output, file);
      renameSync(join(tmp, basename(file)), dest);
      return dest;
    });
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}
