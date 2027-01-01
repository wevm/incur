<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/wevm/incur/main/.github/logo-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/wevm/incur/main/.github/logo-light.svg">
  <img alt="incur" src="https://raw.githubusercontent.com/wevm/incur/main/.github/logo-light.svg" width="100%" height="140px">
</picture>

<br/>

<p align="center">
  <a href="https://github.com/wevm/incur/blob/main/LICENSE">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/npm/l/incur?colorA=21262d&colorB=21262d&style=flat">
      <img src="https://img.shields.io/npm/l/incur?colorA=f6f8fa&colorB=f6f8fa&style=flat" alt="MIT License">
    </picture>
  </a>
</p>

<p align="center">
  <a href="#features">Features</a> · <a href="#install">Install</a> · <a href="#usage">Usage</a> · <a href="#walkthrough">Walkthrough</a> · <a href="#license">License</a>
</p>

[incur](https://github.com/wevm/incur) for [Blood](https://blood-lang.org): one CLI definition that serves humans, agents, MCP clients, and HTTP, with output that matches the TypeScript framework byte for byte.

## Features

- [**Declare once**](#usage): a struct is a command and an enum a group; `serve` hands your closure the typed command to `match` on
- [**Agent discovery**](#agent-discovery): built-in Skills and MCP sync (`skills add`, `mcp add`) and `--llms` manifests
- [**Call-to-actions**](#call-to-actions): suggest next commands to agents and humans after a run
- **TOON output**: token-efficient default format, with JSON, YAML, Markdown, and JSONL alternatives
- **Well-formed I/O**: plain structs as schemas for arguments, options, environment variables, and output
- [**Global options**](#global-options): `--format`, `--full-output`, `--help`, `--json`, `--update`, `--version` on every CLI
- [**Middleware**](#middleware-and-variables): hooks that run before commands and share variables with them
- [**Mount APIs**](#mounting-apis): HTTP handlers, OpenAPI documents, and remote MCP servers become commands
- [**Serve over HTTP**](#serving-over-http): the CLI as an HTTP handler, with MCP over HTTP at `/mcp`
- [**Effects as services**](#services-and-tests): files, processes, the clock, and the network are layers a test replaces

## Install

Requires Blood 0.0.30. Blood is pre-alpha, so each incur release supports one compiler version.

```sh
blood pkg add https://github.com/wevm/incur --tag incur@0.14.2 --path langs/blood/incur --caps=.Clock --caps=.Env --caps=.Fs --caps=.Process --caps=.Random --caps=.Stdio
```

The `--caps` flags grant incur the host access that Blood denies to downloaded packages by default. The network is not among them.

## Usage

### Single-command CLI

Declare the CLI as a struct. Fields are options, `arg: true` fields positional arguments, and `///` comments descriptions.

```blood
namespace app

/// A greeting CLI
@derive(incur.Commands)
pub struct Greet {
    /// Name to greet
    @incur.Commands(arg: true) pub name: str
}

@derive(incur.Schema)
pub struct Greeting { pub message: str }

pub fn main() -> u8 needs { incur.Host } {
    incur.serve<Greet>(incur.Cli.new("greet"), { mut c, greet => c.ok(Greeting { message: "hello ${greet.name}" }) })
}
```

```sh
$ greet world
# → message: hello world

$ greet world --format md
# → | Key     | Value       |
# → |---------|-------------|
# → | message | hello world |
```

`main` returns the exit code, and `needs { incur.Host }` gives incur the host services it uses.

### Multi-command CLI

Declare an enum: each variant is a command, named in kebab-case. A variant holds the struct with its input, or nothing. Matching is exhaustive.

```blood
namespace app

@derive(incur.Commands)
pub struct Install {
    /// Package name
    @incur.Commands(arg: true) pub package: Option<str>
    /// Save as dev dependency
    @incur.Commands(alias: "D") pub save_dev: bool = false
}

@derive(incur.Commands)
pub enum MyCli {
    /// Show repo status
    Status
    /// Install a package
    Install(Install)
}

@derive(incur.Schema)
pub struct Status { pub clean: bool }

@derive(incur.Schema)
pub struct Installed { pub added: u32, pub packages: u32 }

pub fn main() -> u8 needs { incur.Host } {
    let cli = incur.Cli.new("my-cli", incur.Options { version: .Some("0.1.0"), description: .Some("My CLI") })
    incur.serve<MyCli>(cli, { mut c, command => match command {
        .Status => c.ok(Status { clean: true }),
        .Install(_) => c.ok(Installed { added: 1, packages: 451 }),
    } })
}
```

```sh
$ my-cli status
# → clean: true

$ my-cli install express -D
# → added: 1
# → packages: 451

$ my-cli --version
# → 0.1.0
```

### Sub-command CLI

A variant whose type is another enum nests a command group. Enums without payloads derive `incur.Schema` and become a choice of strings.

```blood
namespace app

@derive(incur.Schema)
pub enum State { Open, Closed, All }

@derive(incur.Commands)
pub struct List { pub state: State = State.Open }

@derive(incur.Commands)
pub enum Pr {
    /// List pull requests
    List(List)
}

@derive(incur.Commands)
pub enum MyCli {
    /// Pull request commands
    Pr(Pr)
}

@derive(incur.Schema)
pub struct Prs { pub prs: Vec<str>, pub state: State }

pub fn main() -> u8 needs { incur.Host } {
    incur.serve<MyCli>(incur.Cli.new("my-cli"), { mut c, command => match command {
        .Pr(.List(list)) => c.ok(Prs { prs: [], state: list.state.clone() }),
    } })
}
```

```sh
$ my-cli pr list --state closed
# → prs: []
# → state: closed
```

### Attributes

`@incur.Commands(..)` on a field takes `arg`, `env`, `alias`, `min`, `max`, `count`, `coerce`, `deprecated`, and `rename`; on a command it takes `aliases`, `destructive`, `hint`, and `rename`. `Option` fields and fields with an initializer are optional. An unknown attribute, or one with no effect where it stands, does not compile.

### Builder

The builder declares commands known only at run time, and what types cannot state. `cli.configure` changes a declared command, such as to add an output schema or examples:

```blood
namespace app

@derive(incur.Commands)
pub enum MyCli {
    /// Show repo status
    Status
}

@derive(incur.Schema)
pub struct Status { pub clean: bool }

priv fn version(mut c: incur.Context) -> incur.Outcome { c.ok("1.0.0") }

pub fn main() -> u8 needs { incur.Host } fails { std.NotFound } {
    let cli = incur.Cli.new("my-cli")
    incur.Commands.declare<MyCli>(mut cli)
    cli.configure("status", { mut command => command.output = .Some(incur.schema_of<Status>()) })?
    cli.command("engine", incur.Command { description: .Some("Print the engine version"), run: .Function(version) })
    cli.serve({ mut c => match incur.Commands.read<MyCli>(c, c.route) {
        .Status => c.ok(Status { clean: true }),
    } })
}
```

```sh
$ my-cli status
# → clean: true

$ my-cli engine
# → 1.0.0
```

The closure given to `serve` runs every command that stores no handler of its own; `c.route` tells them apart. Blood does not let stored functions capture values or perform effects, so handlers that do either belong in that closure.

## Walkthrough

Each section is a short tour; the [TypeScript README](https://github.com/wevm/incur#walkthrough) covers the behavior in depth, and this port matches it.

### Agent discovery

```sh
my-cli skills add   # generate and install skill files for detected agents
my-cli mcp add      # register `my-cli --mcp` with your agents
my-cli --llms       # print a Markdown manifest (--llms-full, --format json)
```

`skills add` writes one `SKILL.md` per command group (`--depth`) and links it for agents such as Claude Code; `Options.sync` adds included skill files, setup text, and suggested prompts. `--mcp` starts a stdio MCP server; `Options.mcp` sets the server name, instructions, and whether tools are listed directly or discovered progressively.

### Call-to-actions

Attach suggested next commands to any outcome:

```blood
c.ok(items).with_cta(incur.CtaBlock { commands: [incur.Cta { command: "get 1", description: .Some("View item") }] })
```

### Human output

Set `Command.render` to show the data to a person in a terminal. incur calls it only when stdout is a terminal and no `--format`, `--json`, or `--filter-output` applies. Return `.None` to fall back to the default format.

### Streaming

`c.emit(value)` sends a chunk. Terminals and JSONL readers see it at once, and other formats receive the collected chunks when the command returns:

```blood
.Deploy => {
    c.emit("building")
    c.emit("uploading")
    incur.Outcome.none()
}
```

### Middleware and variables

```blood
priv fn auth(mut c: incur.Context) -> Option<incur.Error> {
    c.set("user", .Str("alice"))
    .None
}
```

Register it with `cli.use_middleware(auth)`, or for one command with `Command.middleware`. Returning an error stops the command. Handlers read variables with `c.get("user")`; `Options.vars` sets defaults.

### Global options

Every CLI has `--filter-output`, `--format`, `--full-output`, `--help`, `--json`, `--llms`, `--mcp`, `--schema`, `--token-count`, `--token-limit`, `--token-offset`, `--update`, and `--version`. Add your own with `globals: .Some(incur.schema_of<Globals>())` and read them with `c.globals_as<Globals>()`.

### Config file

`config: .Some(incur.Config { flag: .Some("config"), files: ["~/.my-cli.json"] })` loads option defaults per command from the first file that exists, or from a custom `loader`.

### Mounting APIs

```blood
cli.gateway("api", incur.Gateway { fetch: .Hosted(incur.fetch.Hosted { url: "https://api.example.com" }) })
cli.mcp_source("docs", incur.McpSource { url: "https://docs.example.com/mcp" })
```

A fetch gateway turns curl-style argv (`my-cli api users --limit 5 -X POST -d '{}'`) into HTTP requests; with `openapi`, each operation becomes a typed command; an MCP source turns a remote server's tools into commands. `.Local(handler)` calls a function in the same program instead.

**Hosted APIs, remote MCP servers, and update checks need a network layer**, which incur does not include: requests go through the `incur.Fetch` service, whose default fails. Blood's HTTP client is a separate package, and its TLS is unaudited. To use it, copy [`examples/network.blood`](examples/network.blood) with the dependency and grants beside it, and replace `needs { incur.Host }` with `provide`:

```blood
pub fn main() -> u8 { provide { app.network.Host } { cli.serve({ .. }) } }
```

### Serving over HTTP

`incur.Server.new(cli)` answers an `incur.http.Request` with `server.handle(request, run)`, for any Blood HTTP server to call. Paths map to commands, query parameters and JSON bodies to options, and responses use the `--full-output --format json` envelope. `/mcp` speaks MCP over HTTP (stateless by default, `incur.Mcp { stateless: false }` for sessions), `/openapi.json` describes every command, and `/.well-known/agent-skills/` serves the skill files.

### Services and tests

incur reaches the host only through services: `std.sys.Fs`, `Env`, `Stdio`, `Clock`, `Process`, and `Random`, plus `incur.Fetch` and `incur.Updater`. A test provides its own layers and calls `cli.serve_with(incur.cli.Invocation { argv: ["status"] }, run)`, which returns the exit code. [`tests/serve_tests.blood`](tests/serve_tests.blood) captures output this way.

### Update notices

In a terminal, CLIs installed from npm check for a newer version once a day in a detached process and suggest `my-cli --update`, which installs it with npm, pnpm, or Bun. The check needs a network layer. `incur.Update { custom_check: true, custom_install: true }` hands both steps to an `incur.Updater` layer for other distributions, and `update: .None` turns updates off.

### Filtering and token pagination

```sh
my-cli users --filter-output users[0,2].name   # keep only these key paths
my-cli users --token-count                     # count output tokens
my-cli users --token-limit 20 --token-offset 20  # page through long output
```

### Release builds

[`incur build`](https://github.com/wevm/incur/blob/main/docs/binaries.md#blood) compiles the CLI for macOS and Linux and writes the compressed release assets, their checksums, and an installer:

```sh
npx incur build app.main --version 0.1.0 --installer --repository owner/my-cli
```

Copy this workflow to `.github/workflows/binary-release.yml` to build, test, and release the CLI:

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

It creates a GitHub release for the version in `src/version.blood`, and does nothing when that release exists. The defaults are `entry: app.main` and `version_file: src/version.blood`, and `name` names the program. The [guide](https://github.com/wevm/incur/blob/main/docs/binaries.md#release-action) lists every input.

To build one binary yourself on Linux, compile it for musl. It links statically, so it starts about a third faster and runs on any distribution:

```sh
blood build app.main --release --opt s --lto thin --target x86_64-unknown-linux-musl -o my-cli
```

This needs musl's development files, such as Debian's `musl-dev`. Use `aarch64-unknown-linux-musl` for ARM64. On macOS, leave out `--target`. `--opt s` makes the binary about a quarter smaller, and the npm example runs as fast with it.

The [wevm fork of Blood](https://github.com/wevm/blood) builds CLIs that print their first output about 10% sooner, exit about 20% sooner, and use a quarter to a half less memory. It places the functions in incur's `startup.order` next to each other, which the released compiler ignores. Download it from the fork's [releases](https://github.com/wevm/blood/releases). The release action installs it when a file `.blood-release` [names one](https://github.com/wevm/incur/blob/main/docs/binaries.md#blood).

## Examples

[`examples/npm.blood`](examples/npm.blood) ports the TypeScript [npm example](https://github.com/wevm/incur/blob/main/examples/npm/cli.ts) and matches its output. [`examples/api.blood`](examples/api.blood) mounts an API over the network:

```sh
blood run examples.npm.main -- install express -D
blood run examples.api.main -- call incur/latest --filter-output version
```

## Differences from TypeScript

- Middleware runs before a command only; it cannot run code after one.
- Integers in data keep their exact value; TypeScript rounds integers beyond 2^53.
- Text is UTF-8, so an unpaired surrogate in JSON input becomes U+FFFD.
- A global option that conflicts with a built-in flag or a command option is reported when the CLI is served.
- A config file that cannot be read for a reason other than not existing reports a fixed message.
- A `pattern` that is not a regular expression is reported when a value is checked against it, without V8's reason.
- When the sides of an `allOf` fill in different defaults, the validation error omits its empty `fieldErrors`.
- Windows is untested, and launching `.cmd` package managers does not work there.

## License

[MIT](https://github.com/wevm/incur/blob/main/LICENSE)
