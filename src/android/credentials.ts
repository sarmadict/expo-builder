import { readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";

export type SigningKey = {
  keystorePath: string;
  keyAlias: string;
  keystorePassword: string;
  keyPassword: string;
};

export function credentialsPath(
  root: string,
  configured: string | undefined,
  env: NodeJS.ProcessEnv,
) {
  return resolve(
    root,
    env.EXPO_BUILDER_CREDENTIALS || configured || "credentials.json",
  );
}

export function readCredentials(
  file: string,
  env: NodeJS.ProcessEnv,
): SigningKey {
  let key;
  try {
    key = JSON.parse(readFileSync(file, "utf8"))?.android?.keystore;
  } catch {
    throw new Error(
      "Missing or invalid credentials.json. Restore the Android signing export or set EXPO_BUILDER_CREDENTIALS.",
    );
  }
  const fields = {
    keystorePath: env.EXPO_BUILDER_KEYSTORE_PATH ?? key?.keystorePath,
    keyAlias: env.EXPO_BUILDER_KEY_ALIAS ?? key?.keyAlias,
    keystorePassword:
      env.EXPO_BUILDER_KEYSTORE_PASSWORD ?? key?.keystorePassword,
    keyPassword: env.EXPO_BUILDER_KEY_PASSWORD ?? key?.keyPassword,
  };
  if (
    !key ||
    typeof key !== "object" ||
    Array.isArray(key) ||
    Object.values(fields).some(
      (value) => typeof value !== "string" || !value || /[\0\r\n]/.test(value),
    )
  )
    throw new Error(
      "Incomplete or invalid android.keystore in credentials.json.",
    );
  fields.keystorePath = resolve(dirname(file), fields.keystorePath);
  if (!statSync(fields.keystorePath, { throwIfNoEntry: false })?.isFile())
    throw new Error(
      "Cannot find the release keystore relative to credentials.json.",
    );
  return fields;
}
