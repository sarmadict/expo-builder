# expo-builder

Create Android development APKs, signed universal APKs, standalone APKs per architecture and Bazaar AAB/BIN pairs on a local machine. The CLI uses the consuming application's installed Expo CLI, native dependencies, template and Gradle wrapper version. No npm runtime dependencies, build service, Expo account or credential server are required.

## Local development

Use npm, Node.js 22.13 or newer supported by your app, JDK 17 with `java`, `javac` and `keytool` on PATH, and `tar`. For provisioning, install `curl` and `unzip`. The automatic SDK installer targets Linux x86-64. Use a preinstalled SDK on other Unix hosts. Windows users can run the Linux toolchain in WSL.

From the builder checkout run

```sh
npm ci
npm run validate
npm link
expo-builder --version
```

This links the global executable for the active Node installation. Recompile edits with `npm run build`. No local package link or path dependency is needed inside the app. A project-level installation takes precedence in an npm script.

## Configure an application

Use a standalone npm app with Expo SDK 57 or 58. Install its dependencies with `npm ci`. Keep the name, version and Android package in `app.json`. Set the following script in its `package.json`.

```json
{
  "scripts": {
    "build:android": "expo-builder android"
  }
}
```

Create `expo-builder.config.json` at the app root. The minimal configuration pins the expected package ID.

```json
{
  "applicationId": "org.example.reader"
}
```

| Property            | Meaning                                                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `applicationId`     | Required. Must equal `android.package` in the static Expo config, generated Gradle project and artifacts.                     |
| `certificateSha256` | Optional release signing certificate pin, 64 hex digits without separators. Recommended for existing apps.                    |
| `credentialsFile`   | Optional absolute or app-relative path. Defaults to `credentials.json` in the app root.                                       |
| `include`           | Optional array of additional top-level source names, for example `["shared", "styles"]`. No globs, absolute paths or parents. |

The snapshot includes `src`, `app`, `assets`, `plugins`, standard entry points, app and package manifests, installed `node_modules`, TypeScript, Metro, Babel and autolinking configuration. Keep secrets outside those inputs. Custom `app.config.js` or `app.config.ts` must preserve the incoming `config.plugins`, Android package and staged version code. The release plugin is copied from the installed package into the temporary project and loads that project's `expo/config-plugins`. No Expo dependency belongs in the CLI. Keep store integrations and native module selection in the app.

Run commands below **at the application root**.

```sh
expo-builder setup
expo-builder doctor
npm run build:android -- --dev
```

`setup` checks the installed SDK generation and Java tools, installs missing Android SDK packages, and caches the checksum-verified Bazaar Bundle Signer 0.1.14. A verified existing `build/bundlesigner-0.1.14.jar` can seed that cache. Setup leaves npm dependencies and global Gradle settings alone. The Android SDK is selected by `ANDROID_HOME`, then `ANDROID_SDK_ROOT`, then the platform default. Use Android Studio or sdkmanager to review applicable SDK licenses and repair incomplete SDK packages.

| Expo | Android platform | Build Tools       | Gradle template tested |
| ---- | ---------------- | ----------------- | ---------------------- |
| 57   | 36               | 36.0.0            | 9.3.1                  |
| 58   | 37.0             | 37.0.0 and 36.0.0 | 9.4.1                  |

Both use NDK 27.1.12297006 and CMake 3.22.1. See [SDK archives and integrity pins](tools/sdk-packages.json). The [SDK 57](https://docs.expo.dev/versions/v57.0.0/config/app/) and [SDK 58](https://docs.expo.dev/versions/v58.0.0/config/app/) app references describe native package and version fields. [Expo Prebuild](https://docs.expo.dev/workflow/continuous-native-generation/) generates a fresh Android project per store.

## Build targets

`expo-builder android` and `npm run build:android` open the same menu. Enter one or more numbers separated by commas or spaces, for example `2,5,6`, or enter `all`. Only release selections ask for a base version. A development client connects to the app's local Metro server.

| Menu | Non-interactive arguments | Output at base 31                                                                                               |
| ---- | ------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 1    | `--dev`                   | `build/dev/app-dev.apk`                                                                                         |
| 2    | `--store bazaar --bundle` | `app-31-bazaar.aab` and its matching `app-31-bazaar.bin`                                                        |
| 3    | `--store bazaar --apk`    | `app-31-bazaar.apk`                                                                                             |
| 4    | `--store myket`           | `app-31-myket.apk`                                                                                              |
| 5    | `--store myket --split`   | `app-32-myket-armeabi-v7a.apk`, `app-33-myket-arm64-v8a.apk`, `app-34-myket-x86.apk`, `app-35-myket-x86_64.apk` |
| 6    | `--store direct`          | `app-31-direct.apk`                                                                                             |

`--store bazaar` selects 2 and 3. `--all` includes the development APK and every release artifact. Choose one selector per invocation. Without a selector, `--version-code` and `--offline` still use the menu.

```sh
expo-builder android --all
expo-builder android --store bazaar --version-code 36
expo-builder android --store myket --split
expo-builder android --store direct --offline
expo-builder android --version-code 42
expo-builder android --dev --output "$(mktemp -d)"
expo-builder --help
```

Release files go to `build/<base>/`. The next suggestion uses only local artifact names in numeric output directories. It defaults to 1 without history. A non-interactive selector accepts this suggestion automatically unless given `--version-code N`. Check the published codes before distributing a new release, especially on a fresh machine. The base must be an integer from 1 to 2,100,000,000. Myket splits reserve the next four codes in ABI order, so the maximum split base is 2,099,999,996. Use 36 or later after a split release at 31.

Each app has its own output history. `--output DIR` uses a separate output root and history. Use a fresh external directory for verification. The CLI rejects overlapping version ranges, including attempts to use a previous split code as a base. `--overwrite` permits replacing selected files at the **same base**. Development builds refresh the debug APK. Failed verification prevents that batch from being saved. A successful development batch can remain if the subsequent release fails. Errors return a nonzero exit code.

## Credentials and environment

Development builds require no release key. For releases, keep the original EAS-compatible export and its corresponding keystore private. Set `EXPO_BUILDER_CREDENTIALS` to an external JSON path in the application's ignored `.env.production.local` or in its build environment. This overrides `credentialsFile`. Resolve relative JSON paths from the app root and relative keystore paths from the JSON file's directory. Keep both files out of Git and npm packages and use restrictive filesystem permissions.

| Field under `android.keystore` | Optional environment override    |
| ------------------------------ | -------------------------------- |
| `keystorePath`                 | `EXPO_BUILDER_KEYSTORE_PATH`     |
| `keyAlias`                     | `EXPO_BUILDER_KEY_ALIAS`         |
| `keystorePassword`             | `EXPO_BUILDER_KEYSTORE_PASSWORD` |
| `keyPassword`                  | `EXPO_BUILDER_KEY_PASSWORD`      |

The file must still contain the `android.keystore` object. Use a private environment or secret manager for overrides. Never use `EXPO_PUBLIC_*` for signing secrets. Gradle reads the original file at build time. Certificate inspection and Bazaar signing take passwords through stdin. To pin the expected release certificate, use the SHA-256 digest from `apksigner verify --print-certs` on a trusted APK signed with the same key. Resolve mismatches before proceeding.

For an optional emergency EAS backup, work manually in a separate checkout linked to the correct Expo project. Run `eas credentials`, choose Android and the Credentials.json menu, then choose upload only if you intend to send the original signing pair to EAS. To recover, choose download into a clean checkout and confirm the certificate before using the restored pair. Never replace a published app’s key. Keep an independent encrypted backup. [Expo's manual sync guide](https://docs.expo.dev/app-signing/syncing-credentials/)

The CLI loads `.env`, `.env.<mode>`, `.env.local` and `.env.<mode>.local` in increasing precedence with Node's dotenv parser. Exported variables take precedence. It supplies the same mode and store to Expo and Gradle, disables automatic dotenv loading, and sets these values per job.

| Job         | NODE_ENV    | APP_ENV    | APP_STORE               | EXPO_BUILDER_RELEASE |
| ----------- | ----------- | ---------- | ----------------------- | -------------------- |
| Development | development | local      | direct                  | 0                    |
| Release     | production  | production | bazaar, myket or direct | 1                    |

## Workspaces, caches and offline operation

- `src/cli` parses the command and menu. `src/core` handles configuration, environment and temporary projects. `src/android` owns SDK preparation, version planning, Gradle execution, signing, collection and verification. Only Android is implemented.
- The CLI snapshots inputs into private directories under `~/.cache/expo-builder/work`. It skips dotenv files, credentials, keystores, native build outputs and external symlinks. It runs the application's Expo Prebuild with `--clean --platform android --no-install` only there. Each release store gets fresh autolinking while sharing compiled dependencies within the batch. Workspaces are cleaned on success and failure. Set `EXPO_BUILDER_WORK_ROOT` to another external directory or `EXPO_BUILDER_KEEP_WORKSPACE=1` for local diagnosis. Remove retained projects when done.
- Shared downloads live under `~/.cache/expo-builder`. Use `GRADLE_USER_HOME` to override `~/.gradle`. Configure Metro, Watchman, TypeScript, editors, Git, lint and format tools to skip only the root `build/` artifact tree.
- The temporary wrapper and Maven init script default to the Myket mirror. Set `EXPO_BUILDER_MIRROR=off` to use upstream repositories. Use the same mirror and cache when going offline. The builder enables the Gradle build cache and limits default Gradle worker and JVM memory usage in the temporary Android project.
- Run `expo-builder doctor --offline` to check the cached Gradle distribution and dependency cache. Build each required target with connectivity once to fill missing caches. `--offline` or `EXPO_BUILDER_OFFLINE=1` launches a cached Gradle executable directly, enables Gradle and npm offline modes, disables SDK downloads and disables Sentry uploads. Expo CLI uses offline mode for Prebuild. Application plugins and third-party build tasks must themselves support offline use.
- Release builds use minification, resource shrinking, native library compression and bundle compression. The builder verifies Gradle output metadata and checks actual APK manifests, ABIs and signatures with the Android build tools. A JDK helper uses the pinned Bazaar JAR's manifest parser to check the AAB and verify signed entries. The BIN is generated from that exact bundle and checked for the selected certificate. Distribute the matching pair together. Publishing artifacts is manual.

## Packaging and future installation

Run `npm run validate` for lint, formatting, TypeScript compilation and the Node test suite. To test the distributable locally without touching a project checkout, use an empty temporary prefix.

```sh
prefix=$(mktemp -d)
npm pack --pack-destination "$prefix"
npm install --global --prefix "$prefix" "$prefix"/expo-builder-*.tgz
"$prefix/bin/expo-builder" --help
```

Before a future public release, confirm control of the npm name, set the intended version and license, review `npm pack --dry-run`, authenticate with `npm login` and run `npm publish --access public` from the builder only when authorized. After publication use `npm install --global expo-builder` or `npm install --save-dev expo-builder`. Project installs can run `npm exec -- expo-builder doctor` and use the same npm build script. Upgrade the global installation or update the app's pinned dependency to take a new release.
