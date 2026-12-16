import { createRequire } from "node:module";
import { join } from "node:path";

type Project = { _internal: { projectRoot: string } };
type Mod = { modResults: { language: string; contents: string } };
type Options = { splits: boolean; abis: string[] };

// Keep signing material out of generated sources. The CLI passes absolute paths.
const signing = `        release {
            def key
            try {
                def file = new File(System.getenv('EXPO_BUILDER_CREDENTIALS'))
                key = new groovy.json.JsonSlurper().parse(file, 'UTF-8').android.keystore
            } catch (Exception ignored) {
                throw new GradleException('Cannot read Android signing credentials.')
            }
            storeFile = new File(System.getenv('EXPO_BUILDER_KEYSTORE_PATH'))
            keyAlias = System.getenv('EXPO_BUILDER_KEY_ALIAS')
            storePassword = System.getenv('EXPO_BUILDER_KEYSTORE_PASSWORD') ?: key.keystorePassword
            keyPassword = System.getenv('EXPO_BUILDER_KEY_PASSWORD') ?: key.keyPassword
        }`;

function apkSplits(abis: string[]) {
  const names = abis.map((abi) => `'${abi}'`);
  return `
android {
    splits {
        abi {
            reset()
            enable true
            include ${names.join(", ")}
            universalApk true
        }
    }
}

androidComponents {
    onVariants(selector().withBuildType('release')) { variant ->
        def offsets = [${names.map((name, i) => `${name}: ${i + 1}`).join(", ")}]
        variant.outputs.each { output ->
            def abi = output.filters.find {
                it.filterType == com.android.build.api.variant.FilterConfiguration.FilterType.ABI
            }?.identifier
            if (abi != null) {
                output.versionCode.set(output.versionCode.get() + offsets[abi])
            }
        }
    }
}
`;
}

function withRelease(config: Project, { splits, abis }: Options) {
  const appRequire = createRequire(
    join(config._internal.projectRoot, "package.json"),
  );
  const { withAppBuildGradle } = appRequire("expo/config-plugins");
  return withAppBuildGradle(config, (mod: Mod) => {
    const { contents, language } = mod.modResults;
    const configs = /\bsigningConfigs\s*\{/;
    const release =
      /\brelease\s*\{\s*(?:\/\/[^\n]*\n\s*)*signingConfig signingConfigs\.debug\b/;
    if (contents.includes(signing)) return mod;
    if (
      language !== "groovy" ||
      !configs.test(contents) ||
      !release.test(contents)
    )
      throw new Error(
        "Cannot configure release signing in Expo's generated app/build.gradle.",
      );
    mod.modResults.contents =
      contents
        .replace(
          release,
          "release {\n            signingConfig signingConfigs.release",
        )
        .replace(configs, `$&\n${signing}`) + (splits ? apkSplits(abis) : "");
    return mod;
  });
}
export = withRelease;
