import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import plugin from "expo-builder/android-plugin";
import { abis } from "../dist/android/plan.js";

// Exercise the published CJS export with only the consuming app's module resolver.
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "expo-builder-plugin-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "node_modules/expo"), { recursive: true });
  writeFileSync(
    join(root, "node_modules/expo/config-plugins.js"),
    "exports.withAppBuildGradle = (config, action) => action(config);",
  );
  return {
    _internal: { projectRoot: root },
    modResults: {
      language: "groovy",
      contents: `
    signingConfigs {
      debug { storeFile file('debug.keystore') }
    }
    buildTypes {
      debug {
        signingConfig signingConfigs.debug
      }
      release {
        // Expo template defaults to the debug key
        signingConfig signingConfigs.debug
      }
    }
  `,
    },
  };
}
test("plugin preserves debug, installs local release signing once and only adds splits on request", (t) => {
  for (const splits of [false, true]) {
    const app = fixture(t);
    const result = plugin(app, { abis, splits }).modResults.contents;
    assert.equal(result.match(/signingConfig signingConfigs.debug/g).length, 1);
    assert.equal(
      result.match(/signingConfig signingConfigs.release/g).length,
      1,
    );
    assert.match(result, /System.getenv\('EXPO_BUILDER_CREDENTIALS'\)/);
    assert.equal(result.includes("universalApk true"), splits);
    if (splits)
      abis.forEach((abi, i) =>
        assert.ok(result.includes(`'${abi}': ${i + 1}`)),
      );
    assert.equal(plugin(app, { abis, splits }).modResults.contents, result);
  }
});
test("unknown Expo release templates fail before building an APK with a debug key", (t) => {
  const app = fixture(t);
  app.modResults.contents = "signingConfigs {}";
  assert.throws(
    () => plugin(app, { abis, splits: false }),
    /Cannot configure release signing/,
  );
});
