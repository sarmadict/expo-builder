import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

export type Config = {
  applicationId: string;
  credentialsFile?: string;
  certificateSha256?: string;
  include?: string[];
};

export function loadConfig(root: string): Config {
  const file = join(root, "expo-builder.config.json");
  let config;
  try {
    config = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error(
      "Run from an app root with a valid expo-builder.config.json.",
    );
  }
  if (
    !config ||
    typeof config.applicationId !== "string" ||
    !/^[a-zA-Z][\w]*(?:\.[a-zA-Z][\w]*)+$/.test(config.applicationId)
  )
    throw new Error("Set applicationId to the expected Expo android.package.");
  if (
    Object.keys(config).some(
      (k) =>
        ![
          "applicationId",
          "credentialsFile",
          "certificateSha256",
          "include",
        ].includes(k),
    )
  )
    throw new Error("Unknown expo-builder.config.json field.");
  if (
    config.credentialsFile !== undefined &&
    (typeof config.credentialsFile !== "string" ||
      !config.credentialsFile.trim())
  )
    throw new Error("credentialsFile must be a non-empty path.");
  if (
    config.certificateSha256 !== undefined &&
    (typeof config.certificateSha256 !== "string" ||
      !/^[a-f0-9]{64}$/i.test(config.certificateSha256))
  )
    throw new Error("certificateSha256 must contain 64 hex digits.");
  if (
    config.include !== undefined &&
    (!Array.isArray(config.include) ||
      config.include.some(
        (item: unknown) =>
          typeof item !== "string" ||
          !/^\w[\w.-]*$/.test(item) ||
          ["build", "android", "ios", "dist", "credentials"].includes(item),
      ))
  )
    throw new Error("include must contain only top-level source names.");
  return config;
}

export function loadEnvironment(
  root: string,
  dev: boolean,
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const mode = dev ? "development" : "production";
  const values: NodeJS.ProcessEnv = {};
  for (const name of [
    ".env",
    `.env.${mode}`,
    ".env.local",
    `.env.${mode}.local`,
  ]) {
    const file = join(root, name);
    if (existsSync(file))
      Object.assign(values, parseEnv(readFileSync(file, "utf8")));
  }
  return {
    ...values,
    ...env,
    EXPO_NO_DOTENV: "1",
    EXPO_NO_TELEMETRY: "1",
    EXPO_NO_GIT_STATUS: "1",
    NODE_ENV: mode,
    CI: "1",
  };
}
