# Standalone binaries

Incur compiles a CLI into standalone executables for macOS, Linux, and Windows.
Users do not need Node.js, Bun, Incur, or a package installation to run the
executable.

Most of this guide describes TypeScript and JavaScript CLIs, whose executables
include the Bun runtime. CLIs in [other languages](#other-languages) have the
same commands, release assets, and installers.

The build computer must have Bun 1.5 or later. Pin the Bun version in release
automation. This keeps the compiler version the same for all targets.

## Build

Run `incur build` from the CLI project root:

```sh
pnpm exec incur build ./src/bin.ts
```

Incur reads the executable name and version from the nearest `package.json`. If
the file does not contain these values or describes a different executable, set
the values explicitly:

```sh
pnpm exec incur build ./src/bin.ts \
  --name frog \
  --version 1.2.3 \
  --output ./dist/binaries
```

The default output directory is `dist/binaries`. A default build with
`--name frog` contains these files:

```text
dist/binaries/
  frog-darwin-arm64
  frog-darwin-arm64.gz
  frog-darwin-x64
  frog-darwin-x64.gz
  frog-linux-arm64-glibc
  frog-linux-arm64-glibc.gz
  frog-linux-arm64-musl
  frog-linux-arm64-musl.gz
  frog-linux-x64-glibc-baseline
  frog-linux-x64-glibc-baseline.gz
  frog-linux-x64-musl-baseline
  frog-linux-x64-musl-baseline.gz
  frog-windows-arm64.exe
  frog-windows-arm64.exe.gz
  frog-windows-x64-baseline.exe
  frog-windows-x64-baseline.exe.gz
  SHA256SUMS
```

The compressed files are the GitHub Release assets. `SHA256SUMS` contains the
SHA-256 checksum for each `.gz` release asset. The raw executables are local
build products. You do not need to upload them.

To build selected targets, repeat `--target`:

```sh
pnpm exec incur build ./src/bin.ts \
  --target darwin-arm64 \
  --target linux-x64-glibc-baseline
```

If one target fails, Incur fails the command.

## Other languages

`incur build` detects the language from the entry:

| Language | Entry                                         | Compiler                         |
| -------- | --------------------------------------------- | -------------------------------- |
| Blood    | The main function of the CLI, like `app.main` | `blood`, `zig`                   |
| Python   | The directory of `pyproject.toml`             | `uv`                             |
| Rust     | The directory of `Cargo.toml`                 | `cargo`, `cargo-zigbuild`, `zig` |
| Zig      | The directory of `build.zig`                  | `zig`                            |

```sh
incur build app.main --version 1.2.3   # Blood
incur build .                          # Python, Rust, Zig
```

A directory with a TypeScript CLI is always built as TypeScript.

The default output directory is `dist/binaries` in the project. These languages
do not have Windows executables yet. Linux executables are static, except those of
Python, so the same program is the glibc and the musl asset.

These compilers cannot embed a version. The program must already report the
version that you pass with `--version`. Incur runs the program of the build
computer and fails if it reports another version.

A version can have a suffix, such as `1.2.3-20261230055553`.

Blood, Python, Rust, and Zig build every target on Linux and macOS.

`--aot`, `--no-aot`, and [`Binary.github`](#updates-from-github) apply only to
TypeScript and JavaScript CLIs.

### Blood

Incur builds with `--release --opt s --lto thin`. It uses [Zig](https://ziglang.org/download/) as the
C compiler and linker, because Zig includes the system libraries of macOS and Linux. The build
computer needs no other compiler and no macOS SDK. On macOS, Xcode's tools build the macOS
executables, and only the Linux executables need Zig.

macOS executables from Linux do not have link-time optimization, so they can be slightly larger.
They have the ad-hoc signature that Apple silicon requires.

Blood builds for CPUs with AVX2 by default. Incur sets `BLOOD_CPU=generic`, because
the asset names promise baseline CPUs. Set `BLOOD_CPU` to override it. macOS
executables need macOS 15 or later.

The [release action](#release-action) installs the Blood release that `toolchain` names in the
manifest. To build with a fork, name one of its releases in a file `.blood-release` beside the
manifest, such as `wevm/blood@dev-wevm-5891e78d5600`. The release must have the archives and
`SHA256SUMS.txt` of a Blood release of the same version.

### Python

Each executable contains a Python interpreter, the CLI, and its dependencies.
Incur installs the dependencies with `uv`, and packages them with
[pex](https://docs.pex-tool.org/scie.html) and an interpreter from
[python-build-standalone](https://github.com/astral-sh/python-build-standalone). It downloads
pinned versions of both, so the build computer needs only `uv` 0.12 or later. If GitHub
answers with `403 rate limit exceeded`, set `SCIENCE_AUTH_API_GITHUB_COM_BEARER` to a GitHub
token. The release action does this.

The project must have a program in `[project.scripts]`. Select one with `--name` if
there are several. Incur uses the versions in `uv.lock` if the project has one, and
the Python version in `.python-version`, or Python 3.13.

For each target, `uv` selects the wheels for that platform. The build fails if a dependency with native code has no wheel
for a target. Omit that target, or use a version that has one.

Python executables differ from those of a compiled language:

- An executable is about 30 to 40 MB.
- The first start takes a few seconds, because it unpacks about 130 MB to a cache in
  the home directory. Later starts use the cache. Each new version of the CLI adds its
  own files, and shares the interpreter.
- An executable does not start if it cannot write to the cache. Set `SCIE_BASE` and
  `PEX_ROOT` to select other directories.
- The glibc executables can need glibc 2.28 if a dependency has native code.

### Rust

Incur runs `cargo build --release`. The name, version, and repository come from
`Cargo.toml`. If the project has several programs, select one with `--name`.
Otherwise, Incur uses `default-run`.

Install the targets with `rustup target add`:

- Linux: `aarch64-unknown-linux-musl` and `x86_64-unknown-linux-musl`
- macOS: `aarch64-apple-darwin` and `x86_64-apple-darwin`

Incur links with [`cargo-zigbuild`](https://github.com/rust-cross/cargo-zigbuild) and Zig, which also
compile the C code of dependencies. On macOS, only the Linux executables need them.

A dependency that uses a macOS framework, such as CoreFoundation, needs the macOS SDK. A build on
Linux fails with `unable to find system framework`. Set `SDKROOT` to an SDK, or build on macOS.
macOS executables need macOS 11 or later. Set `MACOSX_DEPLOYMENT_TARGET` to change this.

### Zig

Incur runs `zig build --release=safe` with `-Dtarget`, so `build.zig` must use
`standardTargetOptions` and `standardOptimizeOption`. It must install a program
with the name of the CLI. The name and the version come from `build.zig.zon`.
Set `.strip = true` in `build.zig` to leave out debug information.

## Ahead-of-time compilation

Incur compiles the target of the build computer ahead of time with
[`bun compile`](https://bun.sh/blog/release-notes/bun-v1.5.0#bun-compile). The
executable contains machine code instead of JavaScript source, so it starts
faster, uses less CPU, and is about half the size.

Bun cannot cross-compile ahead of time. Incur bundles every other target with
Bun's JIT runtime, as `bun build --compile` does. For example, a build on a
Linux x64 glibc computer compiles `linux-x64-glibc-baseline` ahead of time and
the other seven targets with the JIT. The JSON output reports `aot` for each
artifact.

To compile every target ahead of time, build each target on its own platform:

```sh
# On an Apple silicon Mac
pnpm exec incur build ./src/bin.ts --target darwin-arm64 --aot
```

`--aot` fails before compiling if a selected target belongs to another
platform. `--no-aot` bundles every target with the JIT.

An ahead-of-time build differs from a JIT build:

- Type errors in the CLI fail the build.
- The executable does not read `.env` or `bunfig.toml`.
- `import()` loads only code that was in the build. Incur embeds filesystem
  commands, so `cli.fs()` keeps working.
- Files read with `node:fs` or `Bun.file()` are not embedded.
- Packages that replace built-in methods or hook the module loader, such as
  OpenTelemetry's auto-instrumentation, do not work.

Use `--no-aot` if your CLI depends on any of these.

## Installers

To generate Unix and Windows installers, build all targets:

```sh
pnpm exec incur build ./src/bin.ts --installer
```

Incur reads the public GitHub repository from the nearest `package.json`
`repository` field. Use `--repository` if the field is missing or identifies a
different repository:

```sh
pnpm exec incur build ./src/bin.ts \
  --installer \
  --repository wevm/frog
```

Pass `--tag` when the assets will use a release tag other than `v<version>`:

```sh
pnpm exec incur build ./src/bin.ts \
  --installer \
  --repository wevm/frog \
  --tag frog@1.2.3
```

To generate installers:

- Use a stable semantic version.
- Build all default targets.

The command adds `install.sh` and `install.ps1` to `dist/binaries/`. Each
installer contains the exact release tag. A latest-release URL selects only the
installer. The installer downloads its executable and `SHA256SUMS` from the
tagged release.

After the release action appends the assets, users can install the latest stable
release:

```sh
curl -fsSL https://github.com/wevm/frog/releases/latest/download/install.sh | sh
```

```powershell
irm https://github.com/wevm/frog/releases/latest/download/install.ps1 | iex
```

Use an exact tag URL if you do not want a newer release:

```sh
curl -fsSL https://github.com/wevm/frog/releases/download/v1.2.3/install.sh | sh
```

A repository owner can replace a tag, its assets, and its checksum file
together. Enable
[GitHub immutable releases](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases)
to prevent changes after publication. Without this setting, the checksum
verifies only the current release asset. It does not prove that the asset never
changed.

A project URL can make the install command shorter. For example, redirect
`https://frog.dev/install.sh` to
`https://github.com/wevm/frog/releases/latest/download/install.sh`. The
installer still uses its embedded tag for all later downloads. GitHub documents
the stable
[`/releases/latest/download/<asset>` URL](https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases).

The Unix installer supports macOS and Linux with glibc or musl. It supports
ARM64 and x64. The PowerShell installer supports Windows on ARM64 and x64.

Each installer:

- Selects the correct release asset for the operating system and architecture.
- Verifies the release asset against `SHA256SUMS`.
- Decompresses the release asset in a temporary directory.
- Checks that the new executable reports the embedded version.
- Puts a temporary copy of the new executable in the destination directory.
- Replaces an existing executable atomically.
- Installs to `$HOME/.local/bin` by default.
- Does not change shell profiles.

Set `FROG_INSTALL_DIR` to select a destination for this CLI. Set `INSTALL_DIR`
to override the destination for one installer run. Incur forms the CLI-specific
variable name from the executable name.

If the destination is not on `PATH`, the installer tells you how to add it. You
can download and inspect an installer before you run it.

## Targets

The default build contains eight targets:

| Target                     | Operating system | Architecture | Runtime and CPU       | Release asset                        |
| -------------------------- | ---------------- | ------------ | --------------------- | ------------------------------------ |
| `darwin-arm64`             | macOS            | ARM64        | Darwin                | `<name>-darwin-arm64.gz`             |
| `darwin-x64`               | macOS            | x64          | Darwin, baseline CPU  | `<name>-darwin-x64.gz`               |
| `linux-arm64-glibc`        | Linux            | ARM64        | glibc                 | `<name>-linux-arm64-glibc.gz`        |
| `linux-x64-glibc-baseline` | Linux            | x64          | glibc, baseline CPU   | `<name>-linux-x64-glibc-baseline.gz` |
| `linux-arm64-musl`         | Linux            | ARM64        | musl                  | `<name>-linux-arm64-musl.gz`         |
| `linux-x64-musl-baseline`  | Linux            | x64          | musl, baseline CPU    | `<name>-linux-x64-musl-baseline.gz`  |
| `windows-arm64`            | Windows          | ARM64        | Windows               | `<name>-windows-arm64.exe.gz`        |
| `windows-x64-baseline`     | Windows          | x64          | Windows, baseline CPU | `<name>-windows-x64-baseline.exe.gz` |

The x64 builds use Bun baseline targets. These targets support CPUs that do not
have AVX2. ARM64 does not have a baseline target.

Incur stores target information in each executable. On Linux, this information
includes glibc or musl. The updater reads the information from the executable.
It does not detect the target on the user's computer.

Each executable includes Bun and can be tens of megabytes or larger.
Compression reduces the release asset size. The exact size depends on the Bun
version and the application. Investigate unexpected size changes. Do not
enforce a fixed size.

See [Bun executable targets](https://bun.sh/docs/bundler/executables) for
compiler compatibility.

## Updates from GitHub

Use `Binary.github` as the CLI update provider:

```ts
import { Binary, Cli } from 'incur'

const cli = Cli.create('frog', {
  update: Binary.github({ repository: 'wevm/frog' }),
})
```

`Binary.github` runs only in an executable that contains embedded Incur
metadata. Package installations through npm, pnpm, or Bun continue to use the
package manager for updates.

`incur build` adds the resolved version to the executable. In the executable,
`Cli.create` uses this version by default. An explicit `version` overrides the
embedded version.

The provider supports public GitHub repositories and stable releases:

- Checks published releases with stable semantic version tags.
- Ignores drafts, prereleases, invalid versions, the current version, and older versions.
- Selects the highest semantic version above the current version with an asset for the embedded target.
- Uses the exact release and asset. It does not use `latest/download`, because that URL can change.
- Requires a SHA-256 checksum in the GitHub Release asset `digest` field.
- Verifies the release asset before decompression or installation.

Incur reads the cached result for automatic update checks. It starts a
background refresh if the cache is absent or at least one day old.

Incur does not show automatic notices in agent, JSON, MCP, help, or completion
output. When the cache contains a newer version, an interactive terminal shows
this message:

```text
Update available for frog:
  frog --update  # upgrade from 1.2.3 to 1.3.0
```

`NO_UPDATE_NOTIFIER`, `CI`, and `npm_config_update_notifier=false` stop
automatic checks. These settings do not change verification for an explicit
`frog --update`.

### Replacement and recovery

The updater does these steps before it replaces the installed executable:

1. Downloads the release asset into memory.
2. Verifies the SHA-256 checksum.
3. Decompresses the release asset in memory.
4. Puts the new executable beside the installed executable.
5. Checks that the new executable reports the expected version.

On macOS and Linux, the updater makes the new executable runnable. It replaces
the installed executable atomically on the same file system.

Windows cannot replace a running `.exe`. Incur starts a background update
process. This process replaces the file after the original process exits. The
command reports the update as staged before the process applies the replacement.

If a download, permission change, decompression, checksum verification, or
version check fails, the installed executable stays usable. If a Windows update
fails after it moves the old executable, the background process tries to
restore it. The backup is in the same directory.

If the background process fails, Incur writes recovery details to
`<executable>.incur-error-<uuid>.txt`. It puts the error file beside the new
executable and any remaining backup. Read the error file. Fix the file system
error. Then run `--update` again. Never disable checksum verification.

## Release action

Copy this workflow to `.github/workflows/binary-release.yml`:

```yaml
name: Binary Release

on:
  workflow_dispatch:

concurrency:
  group: binary-release

jobs:
  release:
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - id: release
        uses: wevm/incur/release@v1
```

The workflow is the same for every language. The action detects the language from
`entry`, or from the files in the root directory: `src/bin.ts`, `workspace.blood`,
`pyproject.toml`, `Cargo.toml`, or `build.zig`.

### Which release gets the files

A release gets its files once, and no existing file or release ever changes:

- If you set `release_tag`, the action adds the files to that release.
- Without it, a TypeScript CLI uses the latest published release, because the package
  manager publishes the version first.
- Without it, the action creates the release for other languages. It uploads every file
  to a draft, and then publishes the draft. If the version already has a release, the
  action does nothing.

### TypeScript CLIs

The action uses these defaults:

- The entry point is `./src/bin.ts`.
- The CLI name comes from the root `package.json`.
- The version is the stable version in the root `package.json`.
- The release is the latest published GitHub release.

Before the action runs project code, it reads the package version from the
triggering commit and resolves the latest published release. It verifies that
the release tag identifies that package version, then checks out the tagged
commit, installs dependencies, and builds the executables.

### Permissions

The job gives `contents: write` to all steps, also to those that run code of the
project. Composite action steps share the job permissions. Use only trusted source and
lockfiles.

`persist-credentials: false` prevents checkout from storing credentials in the
worktree. This setting does not restrict permissions for later steps.

Run the action from a trusted push or manual workflow. The action rejects pull
request merge refs.

### Steps

For a TypeScript CLI, the action:

1. Requires a public repository and a stable package version.
2. Resolves the latest mutable published release for that package version.
3. Detects npm, pnpm, or Bun.
4. Installs the project dependencies.
5. Uses the pinned Bun version to compile all eight unsigned targets on Linux.
   The Linux target of the runner is compiled ahead of time. The other targets
   use the JIT.
6. Verifies all eight `.gz` release assets against `SHA256SUMS`.
7. Checks the syntax of both installer scripts.
8. Tests the matching Linux glibc executable on the runner.
9. Tests the matching Linux musl executable in Alpine.
10. Uploads the `.gz` release assets, `SHA256SUMS`, `install.sh`, and `install.ps1`.
11. Stops if an upload would replace an existing release asset.

The action tests only Linux executables for the runner architecture. It does not
test other architectures, macOS, or Windows. It does not sign executables.

With `changesets/action@v1`, keep the default `createGithubReleases: true`. Run
Incur after Changesets reports a publication. Incur appends binary assets to the
release that Changesets published, including workspace releases tagged
`<package>@<version>`.

A published release is visible before its binaries are ready. A failed build can
leave the release incomplete. Immutable releases cannot accept new assets.

For other languages, the action:

1. Refuses pull requests, private repositories, and a tag of another commit.
2. Reads the version from `version_file`.
3. Installs the compiler, and Zig if the compiler needs it.
4. Builds the six macOS and Linux executables on Linux.
5. Does the same checks and tests as steps 6 to 9 above, without Windows.
6. Creates the release with the `.gz` release assets, `SHA256SUMS`, and `install.sh`. The
   release with the highest version becomes the latest release.

### Inputs

Use these inputs only when you must override a default:

- Use `entry` for a different entry point. The default for other languages is `app.main`
  for Blood, and the root directory for the rest.
- Use `language` if the action finds several languages.
- Use `name` for a different executable and asset name.
- Use `release_tag` to select an existing release.
- Set `publish` to `false` to build and test without changing a release.
- Use `package_manager` if Incur cannot detect the package manager.
- Use `pnpm_version` if `package.json` does not specify the pnpm version.
- Use `bun_version` to select the compiler version.
- Use `smoke_command` to pass one safe argument to each tested Linux executable.

A composite action cannot set workflow concurrency. If release jobs can overlap,
set concurrency in the caller workflow. This example runs one binary release at
a time.

These inputs are only for languages other than TypeScript:

- `version_file`: the file that declares the version on one line, such as
  `version = "1.2.3"` or `pub const VERSION: str = "1.2.3"`. The default is the manifest of the
  language, or `src/version.blood`. The program must report this version. If the manifest
  and the source both declare it, name the source file.
- `tag_prefix`: what precedes the version in the tag. Use `v`, the default, or `<package>@`.
- `timestamp`: set it to `true` to append the UTC time of the push to the version. Every push
  is then a release, such as `1.2.3-20261230055553`. The build writes this version to
  `version_file`. Python package metadata changes such a version, so a Python CLI must read
  it from a constant in `version_file`.

This example releases every push to `main` after another workflow passes. The action skips
runs that failed or that did not start from a push to the repository:

```yaml
on:
  workflow_run:
    branches: [main]
    types: [completed]
    workflows: [Verify]

jobs:
  release:
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - uses: wevm/incur/release@v1
        with:
          tag_prefix: cli@
          timestamp: true
```

### Unsigned executables

`incur build` and the release action create executables without a developer signature. Such macOS
executables can trigger Gatekeeper warnings. Unsigned Windows executables can
trigger a SmartScreen warning or an enterprise-policy block. Use a separate
release process for each operating system that requires signed executables.

## Unsupported features

Standalone executable support does not include:

- Private-repository authentication for `Binary.github` or the release action.
- Prerelease or named update channels. `Binary.github` ignores versions with a
  suffix.
- Packages for Homebrew, Scoop, Winget, or other package managers.
- GitHub Release publication for TypeScript CLIs, retagging, or package version
  management.
- Signing identities, notarization credentials, secret storage, or a signing
  service.
- Automatic upload from `incur build`.

Other distribution providers can use the same release asset format. They must
keep the same update checks.
