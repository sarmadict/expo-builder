import { parseArgs } from "node:util";
import { createInterface } from "node:readline";
import {
  menu,
  nextVersion,
  parseSelection,
  planBuild,
} from "../android/plan.js";

export const help = `expo-builder — local Expo Android builds

Usage from the application root
  expo-builder setup                  Prepare SDK tools and Bazaar Bundle Signer
  expo-builder doctor [--offline]     Check the host and local Expo installation
  expo-builder android [options]      Prompt for targets unless specified

Select one of
  --dev                              Development APK
  --all                              Development and every release artifact
  --store bazaar [--bundle | --apk]  AAB + BIN and full APK, or only one format
  --store myket [--split]            Full APK, or the four ABI-specific APKs
  --store direct                     Full APK

Other options
  --version-code N                   Release base, defaults to next local code
  --output DIR                       Separate output and version history
  --overwrite                        Explicitly rebuild an existing base
  --offline                          Only use locally cached build dependencies
  -h, --help                         Show this help
  -v, --version                      Print CLI version`;

export function argumentsFor(argv: string[]) {
  const [command, ...args] = argv;
  if (
    !command ||
    command === "--help" ||
    command === "-h" ||
    args.includes("--help") ||
    args.includes("-h")
  )
    return { command: "help" } as const;
  if (command === "--version" || command === "-v")
    return { command: "version" } as const;
  if (command === "setup" || command === "doctor") {
    const { values } = parseArgs({
      args,
      options: { offline: { type: "boolean" } },
    });
    if (command === "setup" && values.offline)
      throw new Error(
        "Run doctor --offline to check an already prepared host.",
      );
    if (command === "setup") return { command } as const;
    return { command, offline: !!values.offline } as const;
  }
  if (command !== "android")
    throw new Error(
      "Expected android, doctor or setup. Run expo-builder --help.",
    );
  const { values: v, tokens } = parseArgs({
    args,
    tokens: true,
    options: {
      all: { type: "boolean" },
      dev: { type: "boolean" },
      store: { type: "string" },
      bundle: { type: "boolean" },
      apk: { type: "boolean" },
      split: { type: "boolean" },
      offline: { type: "boolean" },
      overwrite: { type: "boolean" },
      output: { type: "string" },
      "version-code": { type: "string" },
    },
  });
  const flags = tokens
    .filter((token) => token.kind === "option")
    .map((token) => token.name);
  if (flags.length !== new Set(flags).size)
    throw new Error("Specify each argument once.");
  if ([v.dev, v.all, v.store !== undefined].filter(Boolean).length > 1)
    throw new Error("Choose one of --dev, --all and --store.");
  if (v.split && v.store !== "myket")
    throw new Error("--split requires --store myket.");
  if ((v.bundle || v.apk) && (v.store !== "bazaar" || (v.bundle && v.apk)))
    throw new Error("Choose --bundle or --apk only with --store bazaar.");
  if (v.output !== undefined && !v.output.trim())
    throw new Error("--output requires a directory.");
  let selection: number[] | undefined;
  if (v.dev) selection = [1];
  if (v.all) selection = parseSelection("all");
  if (v.store !== undefined) {
    switch (v.store) {
      case "bazaar":
        selection = v.bundle ? [2] : v.apk ? [3] : [2, 3];
        break;
      case "myket":
        selection = v.split ? [5] : [4];
        break;
      case "direct":
        selection = [6];
        break;
      default:
        throw new Error("Choose --store bazaar, myket or direct.");
    }
  }
  return {
    command: "android",
    selection,
    version: v["version-code"],
    output: v.output,
    offline: !!v.offline,
    overwrite: !!v.overwrite,
  } as const;
}

export async function selectJobs(
  selection: number[] | undefined,
  version: string | undefined,
  dir: string,
  debugCode: number,
) {
  if (selection)
    return planBuild(
      selection,
      version ??
        (selection.some((n) => n !== 1) ? String(nextVersion(dir)) : undefined),
      debugCode,
    );
  const lines = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const answers = lines[Symbol.asyncIterator]();
  async function ask(prompt: string) {
    process.stdout.write(prompt);
    const { value, done } = await answers.next();
    if (done)
      throw new Error(
        "Build cancelled. Set --dev, --all or --store for non-interactive use.",
      );
    return value.trim();
  }
  try {
    menu.forEach((title, i) => console.log(`  ${i + 1}. ${title}`));
    const choices = parseSelection(
      await ask("Select builds (e.g. 2,5,6 or all): "),
    );
    if (choices.some((n) => n !== 1) && version === undefined) {
      const next = nextVersion(dir);
      version =
        (await ask(`Base Android version code [${next}]: `)) || String(next);
    }
    return planBuild(choices, version, debugCode);
  } finally {
    lines.close();
  }
}
