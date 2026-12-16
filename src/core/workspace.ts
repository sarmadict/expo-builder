import {
  constants,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { externalPath, inside } from "./paths.js";

export function withWorkspace<T>(
  root: string,
  env: NodeJS.ProcessEnv,
  run: (dir: string) => T,
): T {
  const parent = externalPath(
    root,
    env.EXPO_BUILDER_WORK_ROOT || join(homedir(), ".cache/expo-builder/work"),
    "EXPO_BUILDER_WORK_ROOT",
  );
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, "android-"));
  try {
    console.log(`Workspace: ${dir}`);
    return run(dir);
  } finally {
    if (env.EXPO_BUILDER_KEEP_WORKSPACE === "1") console.log(`Retained ${dir}`);
    else rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

const inputs = [
  "app.json",
  "app.config.ts",
  "app.config.js",
  "assets",
  "app",
  "src",
  "plugins",
  "index.ts",
  "index.js",
  "App.tsx",
  "App.js",
  "package.json",
  "package-lock.json",
  "node_modules",
  "tsconfig.json",
  "babel.config.js",
  "metro.config.js",
  "react-native.config.js",
  "global.css",
];
const sensitive =
  /^(?:\.env(?:\..*)?|\.npmrc|credentials(?:\.json)?|.*\.(?:jks|keystore|p12|pfx|pem|key|p8))$/i;

export function snapshot(
  root: string,
  workspace: string,
  include: string[] = [],
  exclude: string[] = [],
) {
  const project = join(workspace, "project");
  if (inside(realpathSync(root), realpathSync(workspace)))
    throw new Error("Workspace must be outside the application.");
  mkdirSync(project);
  const blocked = new Set(
    exclude.flatMap((file) =>
      existsSync(file) ? [file, realpathSync(file)] : [file],
    ),
  );
  for (const name of new Set([...inputs, ...include])) {
    const input = join(root, name);
    if (!existsSync(input)) {
      if (include.includes(name))
        throw new Error(`Missing configured input: ${name}`);
      continue;
    }
    cpSync(input, join(project, name), {
      recursive: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
      filter(source) {
        const file = basename(source);
        if (
          sensitive.test(file) ||
          blocked.has(source) ||
          file === ".git" ||
          file === ".gradle" ||
          file === ".cxx" ||
          file === ".cache" ||
          (file === "build" && basename(dirname(source)) === "android")
        )
          return false;
        if (lstatSync(source).isSymbolicLink()) {
          const target = readlinkSync(source);
          // Only relative links inside the snapshot, e.g. npm's .bin entries.
          return (
            !isAbsolute(target) &&
            inside(root, resolve(dirname(source), target)) &&
            existsSync(source) &&
            inside(root, realpathSync(source))
          );
        }
        return true;
      },
    });
  }
  if (!existsSync(join(project, "node_modules/expo/bin/cli")))
    throw new Error(
      "Missing local Expo CLI. Run npm ci in the application first.",
    );
  return project;
}
