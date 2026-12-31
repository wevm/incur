import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { estimateTokenCount, sliceByTokens } from 'tokenx'
import { z } from 'zod'

import * as Binary from './Binary.js'
import * as Completions from './Completions.js'
import type { FieldError } from './Errors.js'
import { ParseError, ValidationError } from './Errors.js'
import * as Fetch from './Fetch.js'
import * as Filter from './Filter.js'
import * as Formatter from './Formatter.js'
import * as Help from './Help.js'
import {
  builtinCommands,
  type CommandMeta,
  findBuiltin,
  findBuiltinSubcommand,
  type Shell,
  shells,
} from './internal/command.js'
import * as Command from './internal/command.js'
import { formatCtaBlock, type FormattedCta, type FormattedCtaBlock } from './internal/cta.js'
import * as FsCommands from './internal/fsCommands.js'
import { isPlainObject, isRecord, suggest, toKebab } from './internal/helpers.js'
import * as Json from './internal/json.js'
import { detectRunner } from './internal/pm.js'
import type { OneOf } from './internal/types.js'
import * as Update from './internal/update.js'
import * as Yaml from './internal/yaml.js'
import * as Mcp from './Mcp.js'
import * as McpSource from './McpSource.js'
import type { Context as MiddlewareContext, Handler as MiddlewareHandler } from './middleware.js'
import * as Openapi from './Openapi.js'
export type { MiddlewareHandler }
import * as Parser from './Parser.js'
import type { Register } from './Register.js'
import * as Schema from './Schema.js'
import * as Skill from './Skill.js'
import * as SyncMcp from './SyncMcp.js'
import * as SyncSkills from './SyncSkills.js'

const destructiveCommandHint = 'Confirm with the user before executing this destructive command.'

/** A CLI application instance. Also used as a command group when mounted on a parent CLI. */
export type Cli<
  commands extends CommandsMap = {},
  vars extends z.ZodObject<any> | undefined = undefined,
  env extends z.ZodObject<any> | undefined = undefined,
  globals extends z.ZodObject<any> | undefined = undefined,
  cliName extends string = string,
> = {
  /** Registers a root command or mounts a sub-CLI as a command group. */
  command: {
    /** Registers a command. Returns the CLI instance for chaining. */
    <
      const name extends string,
      const args extends z.ZodObject<any> | undefined = undefined,
      const cmdEnv extends z.ZodObject<any> | undefined = undefined,
      const options extends z.ZodObject<any> | undefined = undefined,
      const output extends z.ZodType | undefined = undefined,
    >(
      name: name,
      definition: CommandDefinition<args, cmdEnv, options, output, vars, env, globals>,
    ): Cli<
      commands & { [key in name]: { args: InferOutput<args>; options: InferOutput<options> } },
      vars,
      env,
      globals,
      cliName
    >
    /** Mounts a sub-CLI as a command group. */
    <const subName extends string, const sub extends CommandsMap>(
      cli: Cli<sub, any, any, any, subName>,
    ): Cli<
      commands & {
        [key in keyof sub & string as key extends subName ? subName : `${subName} ${key}`]: sub[key]
      },
      vars,
      env,
      globals,
      cliName
    >
    /** Mounts a root CLI as a single command. */
    <
      const subName extends string,
      const args extends z.ZodObject<any> | undefined,
      const opts extends z.ZodObject<any> | undefined,
    >(
      cli: Root<args, opts> & { name: subName },
    ): Cli<
      commands & { [key in subName]: { args: InferOutput<args>; options: InferOutput<opts> } },
      vars,
      env,
      globals,
      cliName
    >
    /** Mounts a fetch handler as a command, optionally with OpenAPI spec for typed subcommands. */
    <const name extends string>(
      name: name,
      definition: {
        basePath?: string | undefined
        description?: string | undefined
        fetch: FetchSource
        openapi?: Openapi.OpenAPISource | undefined
        openapiConfig?: Openapi.Config | undefined
        outputPolicy?: OutputPolicy | undefined
        /** Set to `false` to hide this command group from MCP clients. */
        mcp?: false | undefined
      },
    ): Cli<commands, vars, env, globals, cliName>
    /** Mounts a remote MCP server as a command group. */
    <const name extends string>(
      name: name,
      definition: {
        description?: string | undefined
        mcp: McpSource.Source
        outputPolicy?: OutputPolicy | undefined
      },
    ): Cli<commands, vars, env, globals, cliName>
  }
  /** A short description of the CLI. */
  description?: string | undefined
  /** The env schema, if declared. Use `typeof cli.env` with `middleware<vars, env>()` for typed middleware. */
  env: env
  /** The name of the CLI application. */
  name: cliName
  /** Handles an incoming HTTP request, resolves the matching command, and returns a JSON Response. */
  fetch(req: Request): Promise<Response>
  /** Discovers and registers command modules from a directory. Defaults to files beside the executed entrypoint. */
  fs(directory?: URL | undefined): Cli<commands & Commands, vars, env, globals, cliName>
  /** Registers an MCP App: an HTML view at a `ui://` URI that hosts render for commands linking to it with `mcp: { app: name }`. */
  app(name: string, definition: Omit<Mcp.App, 'name'>): Cli<commands, vars, env, globals, cliName>
  /** Registers an MCP prompt template clients can list, render, and complete arguments for. */
  prompt<const args extends z.ZodObject<any> | undefined = undefined>(
    name: string,
    definition: Omit<Mcp.Prompt<args>, 'name'>,
  ): Cli<commands, vars, env, globals, cliName>
  /** Registers an MCP resource clients can list and read at a fixed URI. */
  resource(
    name: string,
    definition: Omit<Mcp.Resource, 'name'>,
  ): Cli<commands, vars, env, globals, cliName>
  /** Registers an MCP resource template, such as `docs://{section}/{page}`, whose matching URIs clients can read. */
  resourceTemplate(
    name: string,
    definition: Omit<Mcp.ResourceTemplate, 'name'>,
  ): Cli<commands, vars, env, globals, cliName>
  /** Parses argv, runs the matched command, and writes the output envelope to stdout. */
  serve(argv?: string[], options?: serve.Options): Promise<void>
  /** Registers middleware that runs around every command. */
  use(handler: MiddlewareHandler<vars, env, globals>): Cli<commands, vars, env, globals, cliName>
  /** The vars schema, if declared. Use `typeof cli.vars` with `middleware<vars, env>()` for typed middleware. */
  vars: vars
}

/** Root CLI — a single command with no subcommands. Carries phantom generics for mounting inference. */
export type Root<
  _args extends z.ZodObject<any> | undefined = undefined,
  _options extends z.ZodObject<any> | undefined = undefined,
> = Omit<Cli, 'command'>

/** Extracts the commands map from the registered type. */
export type Commands = Register extends { commands: infer commands extends CommandsMap }
  ? commands
  : {}

/** Call to action. */
export type Cta<commands extends CommandsMap = Commands> =
  | ([keyof commands] extends [never] ? string : (keyof commands & string) | (string & {}))
  | ([keyof commands] extends [never]
      ? {
          /** Positional arguments appended as bare values. */
          args?: Record<string, unknown> | undefined
          /** The command name to run. */
          command: string
          /** A short description of what the command does. */
          description?: string | undefined
          /** Named options formatted as `--key value` flags. */
          options?: Record<string, unknown> | undefined
        }
      :
          | {
              [name in keyof commands & string]: {
                /** Positional arguments appended as bare values. */
                args?:
                  | { [key in keyof commands[name]['args']]?: commands[name]['args'][key] | true }
                  | undefined
                /** The command name to run. */
                command: name
                /** A short description of what the command does. */
                description?: string | undefined
                /** Named options formatted as `--key value` flags. */
                options?:
                  | {
                      [key in keyof commands[name]['options']]?:
                        | commands[name]['options'][key]
                        | true
                    }
                  | undefined
              }
            }[keyof commands & string]
          | {
              /** The command name to run. */
              command: string & {}
              /** A short description of what the command does. */
              description?: string | undefined
            })

const fileCommandSymbol = Symbol.for('incur.fileCommand')

/** A command definition whose route is assigned by `fs()`. */
export type FileCommand<
  args extends z.ZodObject<any> | undefined = undefined,
  env extends z.ZodObject<any> | undefined = undefined,
  options extends z.ZodObject<any> | undefined = undefined,
  output extends z.ZodType | undefined = undefined,
> = CommandDefinition<args, env, options, output>

/** Defines a command whose route is inferred from its module path by `fs()`. */
export function command<
  const args extends z.ZodObject<any> | undefined = undefined,
  const env extends z.ZodObject<any> | undefined = undefined,
  const options extends z.ZodObject<any> | undefined = undefined,
  const output extends z.ZodType | undefined = undefined,
>(definition: FileCommand<args, env, options, output>): FileCommand<args, env, options, output> {
  const result = { ...definition }
  Object.defineProperty(result, fileCommandSymbol, { value: true })
  return result
}

/** Creates a CLI with a root handler. Can still register subcommands which take precedence. */
export function create<
  const name extends string,
  const args extends z.ZodObject<any> | undefined = undefined,
  const env extends z.ZodObject<any> | undefined = undefined,
  const opts extends z.ZodObject<any> | undefined = undefined,
  const output extends z.ZodType | undefined = undefined,
  const vars extends z.ZodObject<any> | undefined = undefined,
  const globals extends z.ZodObject<any> | undefined = undefined,
>(
  name: name,
  definition: create.Options<args, env, opts, output, vars, globals> & { run: Function },
): Cli<
  { [key in typeof name]: { args: InferOutput<args>; options: InferOutput<opts> } },
  vars,
  env,
  globals,
  name
>
/** Creates a router CLI that registers subcommands. */
export function create<
  const name extends string,
  const args extends z.ZodObject<any> | undefined = undefined,
  const env extends z.ZodObject<any> | undefined = undefined,
  const opts extends z.ZodObject<any> | undefined = undefined,
  const output extends z.ZodType | undefined = undefined,
  const vars extends z.ZodObject<any> | undefined = undefined,
  const globals extends z.ZodObject<any> | undefined = undefined,
>(
  name: name,
  definition?: create.Options<args, env, opts, output, vars, globals>,
): Cli<{}, vars, env, globals, name>
/** Creates a CLI with a root handler from a single options object. Can still register subcommands. */
export function create<
  const name extends string,
  const args extends z.ZodObject<any> | undefined = undefined,
  const env extends z.ZodObject<any> | undefined = undefined,
  const opts extends z.ZodObject<any> | undefined = undefined,
  const output extends z.ZodType | undefined = undefined,
  const vars extends z.ZodObject<any> | undefined = undefined,
  const globals extends z.ZodObject<any> | undefined = undefined,
>(
  definition: create.Options<args, env, opts, output, vars, globals> & {
    name: name
    run: Function
  },
): Cli<
  {
    [key in name]: { args: InferOutput<args>; options: InferOutput<opts> }
  },
  vars,
  env,
  globals,
  name
>
/** Creates a router CLI from a single options object (e.g. package.json). */
export function create<
  const name extends string,
  const args extends z.ZodObject<any> | undefined = undefined,
  const env extends z.ZodObject<any> | undefined = undefined,
  const opts extends z.ZodObject<any> | undefined = undefined,
  const output extends z.ZodType | undefined = undefined,
  const vars extends z.ZodObject<any> | undefined = undefined,
  const globals extends z.ZodObject<any> | undefined = undefined,
>(
  definition: create.Options<args, env, opts, output, vars, globals> & { name: name },
): Cli<{}, vars, env, globals, name>
export function create(
  nameOrDefinition: string | (any & { name: string }),
  definition?: any,
): Cli | Root {
  const name = typeof nameOrDefinition === 'string' ? nameOrDefinition : nameOrDefinition.name
  const def = typeof nameOrDefinition === 'string' ? (definition ?? {}) : nameOrDefinition
  const version = def.version ?? Binary.version
  const rootDef = 'run' in def ? (def as CommandDefinition<any, any, any>) : undefined
  const rootFetchSource =
    'fetch' in def && def.fetch !== undefined ? (def.fetch as FetchSource) : undefined
  const rootFetch = rootFetchSource === undefined ? undefined : resolveFetch(rootFetchSource)
  const rootFetchBaseUrl = rootFetchSource === undefined ? undefined : fetchBaseUrl(rootFetchSource)

  const commands = new Map<string, CommandEntry>()
  const middlewares: MiddlewareHandler[] = []
  const features = {
    apps: [] as Mcp.App[],
    prompts: [] as Mcp.Prompt<any>[],
    resources: [] as Mcp.Resource[],
    resourceTemplates: [] as Mcp.ResourceTemplate[],
  }
  const pending: Promise<void>[] = []
  // Remote MCP groups resolve on first use, keyed by their command name.
  const lazy = new Map<string, () => Promise<void>>()
  const loadAll = () =>
    Promise.all([...pending, ...[...lazy.values()].map((load) => load())]).then(() => {})
  const mcpHandler = createMcpHttpHandler(def.mcp?.name ?? name, version ?? '0.0.0', {
    cache: def.mcp?.cache,
    instructions: def.mcp?.instructions,
    ...features,
    stateless: def.mcp?.stateless,
    title: def.mcp?.title,
    tools: def.mcp?.tools,
  })

  if (def.openapi && rootFetch) {
    pending.push(
      (async () => {
        const spec = await Openapi.resolve(def.openapi, { baseUrl: rootFetchBaseUrl })
        const generated = await Openapi.generateCommands(spec, rootFetch, {
          config: def.openapiConfig,
        })
        for (const [name, command] of generated) commands.set(name, command)
      })(),
    )
  }

  const cli: Cli = {
    name,
    description: def.description,
    env: def.env,
    vars: def.vars,

    command(nameOrCli: any, def?: any): any {
      if (typeof nameOrCli === 'string') {
        if (isMcpSourceDefinition(def)) {
          const entry = {
            _group: true,
            description: def.description,
            commands: new Map<string, CommandEntry>(),
            ...(def.outputPolicy ? { outputPolicy: def.outputPolicy } : undefined),
          } as InternalGroup
          commands.set(nameOrCli, entry)
          // Invocations that never reach this group skip the MCP handshake entirely.
          let loading: Promise<void> | undefined
          lazy.set(nameOrCli, () => {
            loading ??= (async () => {
              const resolved = await McpSource.resolve(def.mcp)
              for (const [key, command] of McpSource.generateCommands(resolved))
                entry.commands.set(key, command as CommandEntry)
              assertNoGlobalOptionConflicts(nameOrCli, entry, toGlobals.get(cli))
            })()
            return loading
          })
          return cli
        }
        if (def && 'fetch' in def && isFetchSource(def.fetch)) {
          const fetch = resolveFetch(def.fetch)
          // OpenAPI + fetch → generate typed command group (async, resolved before serve)
          if (def.openapi) {
            pending.push(
              (async () => {
                const spec = await Openapi.resolve(def.openapi, {
                  baseUrl: fetchBaseUrl(def.fetch),
                })
                const generated = await Openapi.generateCommands(spec, fetch, {
                  basePath: def.basePath,
                  config: def.openapiConfig,
                })
                const entry = {
                  _group: true,
                  description: def.description,
                  commands: generated as Map<string, CommandEntry>,
                  ...(def.outputPolicy ? { outputPolicy: def.outputPolicy } : undefined),
                  ...(def.mcp === false ? { mcp: false } : undefined),
                } as InternalGroup
                assertNoGlobalOptionConflicts(nameOrCli, entry, toGlobals.get(cli))
                commands.set(nameOrCli, entry)
              })(),
            )
            return cli
          }
          commands.set(nameOrCli, {
            _fetch: true,
            basePath: def.basePath,
            description: def.description,
            fetch,
            ...(def.outputPolicy ? { outputPolicy: def.outputPolicy } : undefined),
          } as InternalFetchGateway)
          return cli
        }
        assertNoGlobalOptionConflicts(nameOrCli, def, toGlobals.get(cli))
        commands.set(nameOrCli, def)
        if (def.aliases)
          for (const a of def.aliases) commands.set(a, { _alias: true, target: nameOrCli })
        return cli
      }
      const mountedRootDef = toRootDefinition.get(nameOrCli)
      const sub = nameOrCli as Cli
      const subCommands = toCommands.get(sub)!
      const subOutputPolicy = toOutputPolicy.get(sub)
      const subMcpDisabled = toMcpDisabled.get(sub)
      const subMiddlewares = toMiddlewares.get(sub)
      features.apps.push(...toApps.get(sub)!)
      // Mounted CLIs resolve their remote groups up front; only the root CLI defers them.
      const subPending = [
        ...(toPending.get(sub) ?? []),
        ...[...(toLazy.get(sub)?.values() ?? [])].map((load) => load()),
      ]
      const entry =
        mountedRootDef && subCommands.size === 0
          ? mountedRootDef
          : ({
              _group: true,
              description: sub.description,
              commands: subCommands,
              ...(mountedRootDef ? { root: mountedRootDef } : undefined),
              ...(subOutputPolicy ? { outputPolicy: subOutputPolicy } : undefined),
              ...(subMcpDisabled ? { mcp: false } : undefined),
              ...(subMiddlewares?.length ? { middlewares: subMiddlewares } : undefined),
            } as InternalGroup)
      if (subPending?.length)
        pending.push(
          Promise.all(subPending).then(() => {
            assertNoGlobalOptionConflicts(sub.name, entry, toGlobals.get(cli))
          }),
        )
      else assertNoGlobalOptionConflicts(sub.name, entry, toGlobals.get(cli))
      commands.set(sub.name, entry)
      if (mountedRootDef) {
        const rootAliases = toRootAliases.get(nameOrCli)
        if (rootAliases)
          for (const alias of rootAliases)
            commands.set(alias, { _alias: true, target: nameOrCli.name })
      }
      return cli
    },

    async fetch(req: Request) {
      await loadAll()
      const globalsDesc = toGlobals.get(cli)
      return fetchImpl(name, commands, req, {
        command: def.sync === false ? undefined : def.sync?.command,
        description: def.description,
        envSchema: def.env,
        globals: globalsDesc,
        mcpHandler,
        middlewares,
        name,
        rootCommand: rootDef,
        vars: def.vars,
        version,
      })
    },

    fs(directory?: URL) {
      const manifest = FsCommands.consumeManifest()
      pending.push(
        (async () => {
          const routes = manifest
            ? await FsCommands.loadManifest(manifest)
            : await loadFsCommandRoutes(await resolveFsCommandsRoot(directory))
          for (const route of routes) {
            if (!isFileCommand(route.command))
              throw new Error(
                `Expected the default export from '${route.file}' to be created with \`Cli.command()\`.`,
              )
            mountFsCommand(commands, route.segments, route.command, route.file, toGlobals.get(cli))
          }
        })(),
      )
      return cli
    },

    app(name: string, definition: any): any {
      features.apps.push({ name, ...definition })
      return cli
    },

    prompt(name: string, definition: any): any {
      features.prompts.push({ name, ...definition })
      return cli
    },

    resource(name: string, definition: any): any {
      features.resources.push({ name, ...definition })
      return cli
    },

    resourceTemplate(name: string, definition: any): any {
      features.resourceTemplates.push({ name, ...definition })
      return cli
    },

    async serve(argv = process.argv.slice(2), serveOptions: serve.Options = {}) {
      if (await Binary.handleArgv(argv)) return
      if (pending.length > 0) await Promise.all(pending)
      const globalsDesc = toGlobals.get(cli)
      return serveImpl(name, commands, argv, {
        ...serveOptions,
        load: (command) => (command === undefined ? loadAll() : lazy.get(command)?.()),
        aliases: def.aliases,
        banner: def.banner,
        config: def.config,
        description: def.description,
        envSchema: def.env,
        format: def.format,
        features,
        globals: globalsDesc,
        mcp: def.mcp,
        middlewares,
        outputPolicy: def.outputPolicy,
        package: def.package,
        rootCommand: rootDef,
        rootFetch,
        sync: def.sync,
        update: def.update,
        vars: def.vars,
        version,
      })
    },

    use(handler: MiddlewareHandler): any {
      middlewares.push(handler)
      return cli
    },
  }

  if (rootDef) toRootDefinition.set(cli as unknown as Root, rootDef)
  if (rootDef && def.aliases) toRootAliases.set(cli as unknown as Root, def.aliases)
  if (def.options) toRootOptions.set(cli, def.options)
  if (def.config !== undefined) toConfigEnabled.set(cli, true)
  if (def.mcp === false) toMcpDisabled.set(cli, true)
  if (def.outputPolicy) toOutputPolicy.set(cli, def.outputPolicy)
  if (def.globals) {
    toGlobals.set(cli, { schema: def.globals, alias: def.globalAlias as any })
    const builtinNames = [
      'fullOutput',
      'format',
      'json',
      'llms',
      'llmsFull',
      'mcp',
      'help',
      'incurBinaryApply',
      'incurUpdateCheck',
      ...(def.update === false ? [] : ['update']),
      'version',
      'schema',
      'filterOutput',
      'tokenLimit',
      'tokenOffset',
      'tokenCount',
      ...(def.config?.flag
        ? [def.config.flag, `no${def.config.flag[0].toUpperCase()}${def.config.flag.slice(1)}`]
        : []),
    ]
    const globalKeys = Object.keys(def.globals.shape)
    for (const key of globalKeys) {
      if (builtinNames.includes(key))
        throw new Error(
          `Global option '${key}' conflicts with a built-in flag. Choose a different name.`,
        )
    }
    // Check globalAlias values against reserved short aliases
    const reservedShorts = new Set(['h'])
    if (def.globalAlias) {
      for (const [name, short] of Object.entries(def.globalAlias as Record<string, string>)) {
        if (reservedShorts.has(short))
          throw new Error(
            `Global alias '-${short}' for '${name}' conflicts with a built-in short flag. Choose a different alias.`,
          )
      }
    }
  }
  toMiddlewares.set(cli, middlewares)
  toApps.set(cli, features.apps)
  toCommands.set(cli, commands)
  toPending.set(cli, pending)
  toLazy.set(cli, lazy)
  return cli
}

export declare namespace create {
  /** Options for creating a CLI. Provide `run` for a leaf CLI, omit it for a router. */
  type Options<
    args extends z.ZodObject<any> | undefined = undefined,
    env extends z.ZodObject<any> | undefined = undefined,
    options extends z.ZodObject<any> | undefined = undefined,
    output extends z.ZodType | undefined = undefined,
    vars extends z.ZodObject<any> | undefined = undefined,
    globals extends z.ZodObject<any> | undefined = undefined,
  > = {
    /** Map of option names to single-char aliases. */
    alias?: options extends z.ZodObject<any>
      ? Partial<Record<keyof z.output<options>, string>>
      : Record<string, string> | undefined
    /** Alternative binary names for this CLI (e.g. shorter aliases in package.json `bin`). Shell completions are registered for all names. */
    aliases?: string[] | undefined
    /**
     * Text to display above root help output (e.g. branding, live status). Only called when the CLI is invoked with no subcommand. Errors are silently swallowed.
     *
     * Pass a function for all consumers, or an object with `mode` to target `'human'`, `'agent'`, or `'all'` (default).
     */
    banner?:
      | (() => string | undefined | Promise<string | undefined>)
      | {
          render: () => string | undefined | Promise<string | undefined>
          /** @default 'all' */
          mode?: 'all' | 'human' | 'agent' | undefined
        }
      | undefined
    /** Zod schema for positional arguments. */
    args?: args | undefined
    /** Enable config-file defaults for command options. */
    config?:
      | {
          /** Global flag name for specifying a config file path (e.g. `'config'` → `--config <path>`). Omit to auto-load only, with no CLI flag. */
          flag?: string | undefined
          /** Ordered list of file paths to search. First existing file wins. Supports `~` for home dir. Defaults to `['<cli>.json']` relative to cwd. */
          files?: string[] | undefined
          /** Custom config loader. Receives the resolved file path (or `undefined` if no file was found). Returns the parsed config tree, or `undefined` for no defaults. When omitted, the framework reads and parses JSON. */
          loader?:
            | ((
                path: string | undefined,
              ) =>
                | Record<string, unknown>
                | undefined
                | Promise<Record<string, unknown> | undefined>)
            | undefined
        }
      | undefined
    /** A short description of what the CLI does. */
    description?: string | undefined
    /** Marks the root command as destructive when generating agent skills. */
    destructive?: boolean | undefined
    /** Zod schema for environment variables. Keys are the variable names (e.g. `NPM_TOKEN`). */
    env?: env | undefined
    /** Usage examples for this command. */
    examples?: Example<args, options>[] | undefined
    /** A fetch handler or hosted fetch source to use as the root command. All argv tokens are interpreted as path segments and curl-style flags. */
    fetch?: FetchSource | undefined
    /** OpenAPI spec source used to generate typed root commands for the root fetch handler. */
    openapi?: Openapi.OpenAPISource | undefined
    /** Configuration for generated OpenAPI commands. */
    openapiConfig?: Openapi.Config | undefined
    /** Default output format. Overridden by `--format` or `--json`. */
    format?: Formatter.Format | undefined
    /** Plain text hint displayed after examples and before global options. */
    hint?: string | undefined
    /** Map of global option names to single-char aliases. */
    globalAlias?: globals extends z.ZodObject<any>
      ? Partial<Record<keyof z.output<globals>, string>>
      : Record<string, string> | undefined
    /** Zod schema for global options available to all commands. Parsed before command resolution and passed to middleware and command handlers. */
    globals?: globals | undefined
    /** Zod schema for named options/flags. */
    options?: options | undefined
    /** Zod schema for the return value. */
    output?: output | undefined
    /**
     * Controls when output data is displayed. Inherited by child commands when set on a group or root CLI.
     *
     * - `'all'` — displays to both humans and agents.
     * - `'agent-only'` — suppresses data output in human/TTY mode while still returning it to agents.
     *
     * @default 'all'
     */
    outputPolicy?: OutputPolicy | undefined
    /**
     * Renders the data for a person at a terminal, in place of the default format. incur calls it
     * only in human mode, when stdout is a TTY and no `--format`, `--json`, or `--filter-output`
     * applies. Agents, MCP clients, and explicit formats receive the data itself. Return
     * `undefined` to fall back to the default format. Streaming commands do not call it.
     */
    render?: ((data: InferReturn<output>) => string | undefined) | undefined
    /** Alternative usage patterns shown in help output. */
    usage?: Usage<args, options>[] | undefined
    /** Zod schema for middleware variables. Keys define variable names, schemas define types and defaults. */
    vars?: vars | undefined
    /** The root command handler. When provided, creates a leaf CLI with no subcommands. */
    run?:
      | ((context: {
          /** Whether the consumer is an agent (stdout is not a TTY). */
          agent: boolean
          /** Positional arguments. */
          args: InferOutput<args>
          /** The binary name the user invoked (e.g. an alias). Falls back to `name` when not resolvable. */
          displayName: string
          /** Parsed environment variables. */
          env: InferOutput<env>
          /** Return an error result with optional CTAs. */
          error: (options: {
            code: string
            cta?: CtaBlock | undefined
            exitCode?: number | undefined
            hint?: string | undefined
            message: string
            retryable?: boolean | undefined
          }) => never
          /** The resolved output format (e.g. `'toon'`, `'json'`, `'jsonl'`). */
          format: Formatter.Format
          /** Whether the user explicitly passed `--format` or `--json`. */
          formatExplicit: boolean
          /** Parsed global options from the CLI-level globals schema. */
          globals: InferOutput<globals>
          /** The CLI name. */
          name: string
          /** Return a success result with optional metadata (e.g. CTAs). */
          ok: (data: InferReturn<output>, meta?: { cta?: CtaBlock | undefined }) => never
          options: InferOutput<options>
          /** Variables set by middleware. */
          var: InferVars<vars>
        }) =>
          | InferReturn<output>
          | Promise<InferReturn<output>>
          | AsyncGenerator<InferReturn<output>, unknown, unknown>)
      | undefined
    /** Options for MCP integration. Set to `false` to hide this CLI's commands from MCP clients when it is mounted as a command group. */
    mcp?:
      | false
      | {
          /** Target specific agents by default (e.g. `['claude-code', 'cursor']`). */
          agents?: string[] | undefined
          /** Override the command agents will run to start the MCP server. Auto-detected if omitted. */
          command?: string | undefined
          /** Cache hints for list and `server/discover` results under MCP 2026-07-28. Defaults to `{ ttlMs: 0, cacheScope: 'private' }`. Resource reads keep the defaults. */
          cache?: Mcp.CacheHint | undefined
          /** Instructions describing how to use the server and its features. */
          instructions?: string | undefined
          /** MCP server and registration name. Defaults to the CLI name. */
          name?: string | undefined
          /** Disable HTTP MCP session management. Defaults to `true`. */
          stateless?: boolean | undefined
          /** Human-readable MCP server title. */
          title?: string | undefined
          /** Controls how command tools are exposed to MCP clients. */
          tools?: Mcp.ToolFilter | undefined
        }
      | undefined
    /** Trusted npm package for generated commands when it differs from the CLI name. */
    package?: string | undefined
    /** Options for the built-in `skills add` command. Pass `false` to disable generated skills. */
    sync?:
      | false
      | {
          /** Text printed verbatim after the synced skills, before the suggestions. For whatever installing skills cannot do itself, such as authorizing an app. */
          body?: string | undefined
          /** Command shown in place of the CLI name, such as `bunx @scope/my-cli`, in generated skill files (`skills add`, `skills list`, and the skills `fetch` serves) and in Markdown `--llms` and `--llms-full` output. Skill names still derive from the CLI name. Defaults to the CLI name. */
          command?: string | undefined
          /** Directory that `include` globs resolve against, in both `skills add` and `skills list`. Defaults to the package root of the running bin (the nearest `package.json` above `process.argv[1]`). Project installs (`skills add --no-global`) always go to the working directory, not here. */
          cwd?: string | undefined
          /** Default grouping depth for skill files. Overridden by `--depth`. Defaults to `1`. */
          depth?: number | undefined
          /** Glob patterns for directories containing SKILL.md files to include (e.g. `"skills/*"`, `"my-skill"`). */
          include?: string[] | undefined
          /** Example prompts shown after sync to help users get started. */
          suggestions?: string[] | undefined
        }
      | undefined
    /** Configures updates. Package installs are inferred; standalone binaries can provide custom callbacks. Pass `false` to disable automatic checks and the built-in `--update` flag. */
    update?: false | UpdateOptions | undefined
    /** The CLI version string. */
    version?: string | undefined
  }

  /** Options for update checks and installation. */
  type UpdateOptions = {
    /** Custom latest-version checker for non-package distributions. */
    check?:
      | ((context: UpdateCheckContext) => Promise<string | undefined> | string | undefined)
      | undefined
    /** Whether installation finishes after the updating process exits. */
    deferred?: boolean | undefined
    /** Custom installer for non-package distributions. */
    install?: ((context: UpdateInstallContext) => Promise<void> | void) | undefined
    /** Minimum time between update checks in milliseconds. Defaults to one day. */
    interval?: number | undefined
    /** Registry package name. Defaults to the package containing the executing binary. */
    package?: string | undefined
  }

  /** Context passed to a custom update checker. */
  type UpdateCheckContext = {
    /** Current CLI version. */
    current: string
    /** CLI name. */
    name: string
    /** Registry package name when one is configured or inferred. */
    package?: string | undefined
  }

  /** Context passed to a custom update installer. */
  type UpdateInstallContext = {
    /** Current CLI version when available. */
    current?: string | undefined
    /** Latest cached version when available. */
    latest?: string | undefined
    /** CLI name. */
    name: string
    /** Registry package name when one is configured or inferred. */
    package?: string | undefined
  }
}

export declare namespace serve {
  /** Options for `serve()`, primarily used for testing. */
  type Options = {
    /** Override environment variable source. Defaults to `process.env`. */
    env?: Record<string, string | undefined> | undefined
    /** Override exit handler. Defaults to `process.exit`. */
    exit?: ((code: number) => void) | undefined
    /** Override stdout writer. Defaults to `process.stdout.write`. */
    stdout?: ((s: string) => void) | undefined
  }
}

/** @internal Shared serve implementation for both router and leaf CLIs. */
// biome-ignore lint/correctness/noUnusedVariables: _
async function serveImpl(
  name: string,
  commands: Map<string, CommandEntry>,
  argv: string[],
  options: serveImpl.Options = {},
) {
  const stdout = options.stdout ?? ((s: string) => process.stdout.write(s))
  const exit = options.exit ?? ((code: number) => process.exit(code))
  const tty = process.stdout.isTTY === true
  let human = tty
  const configEnabled = options.config !== undefined
  const configFlag = options.config?.flag
  const displayName = resolveDisplayName(name, options.aliases)
  const skillsEnabled = options.sync !== false
  const updateEnabled = options.update !== false
  const sync = options.sync === false ? undefined : options.sync
  const builtins = skillsEnabled
    ? builtinCommands
    : builtinCommands.filter((command) => command.name !== 'skills')

  function writeln(s: string) {
    stdout(s.endsWith('\n') ? s : `${s}\n`)
  }

  async function writeBanner() {
    if (!options.banner || help) return
    const banner =
      typeof options.banner === 'function'
        ? { render: options.banner, mode: 'all' as const }
        : options.banner
    const mode = banner.mode ?? 'all'
    if (mode !== 'all' && mode !== (human ? 'human' : 'agent')) return
    try {
      const text = await banner.render()
      if (text) writeln(text)
    } catch {}
  }

  // COMPLETE: dynamic shell completions (called by shell hook at tab-press)
  const completeShell = process.env.COMPLETE as Shell | undefined
  if (completeShell) {
    // Remove separator `--` from argv
    const sepIdx = argv.indexOf('--')
    const words = sepIdx !== -1 ? argv.slice(sepIdx + 1) : argv
    if (words.length === 0) {
      // Registration mode: print shell hook script for primary name + aliases
      const names = [name, ...(options.aliases ?? [])]
      stdout(names.map((n) => Completions.register(completeShell, n)).join('\n'))
    } else {
      const index = Number(process.env._COMPLETE_INDEX ?? words.length - 1)
      // Read the words before the cursor like dispatch does, without built-in and global flags
      // or their values. The word at the cursor may be a partial value, so it is not parsed.
      const before = (() => {
        try {
          const { rest } = extractBuiltinFlags(words.slice(0, index), { configFlag })
          // A trailing `--version` is read as the built-in flag, but it may be a command option
          // whose value is the word at the cursor
          if (words[index - 1] === '--version') rest.push('--version')
          // No globals to drop
          if (!options.globals) return rest
          // Drop globals and their values
          const { alias, schema } = options.globals
          return Parser.parseGlobals(rest, schema, alias, { validate: false }).rest
        } catch {
          // A flag before the cursor has an invalid value, or the cursor is at its missing value
          return undefined
        }
      })()
      // Groups named before the cursor load so their commands complete; root completion needs none.
      for (const word of before ?? words.slice(0, index)) await options.load?.(word)
      const candidates = Completions.complete(
        commands,
        options.rootCommand,
        before ? [...before, ...words.slice(index)] : words,
        before?.length ?? index,
        options.globals
          ? { schema: options.globals.schema, alias: options.globals.alias }
          : undefined,
      )
      // Add built-in commands (completions, mcp, skills) to completions
      const current = words[index] ?? ''
      const nonFlags = before?.filter((w) => !w.startsWith('-'))
      if (nonFlags && nonFlags.length <= 1) {
        for (const b of builtins) {
          if (b.name.startsWith(current) && !candidates.some((c) => c.value === b.name))
            candidates.push({
              value: b.name,
              description: b.description,
              ...(b.subcommands ? { noSpace: true } : undefined),
            })
        }
      } else if (nonFlags?.length === 2) {
        const parent = nonFlags[nonFlags.length - 1]!
        // A registered command with the same name shadows the builtin
        const builtin = commands.has(parent) ? undefined : findBuiltin(parent)
        // A built-in group completes its own subcommands in place of root commands
        if (builtin?.subcommands && builtins.includes(builtin) && !current.startsWith('-')) {
          candidates.length = 0
          for (const sub of builtin.subcommands)
            for (const value of [sub.name, ...(sub.aliases ?? [])])
              if (value.startsWith(current))
                candidates.push({ value, description: sub.description })
        }
      }
      // Add the built-in global flags that help lists for the active command
      if (nonFlags && current.startsWith('-'))
        for (const { flag, desc } of Help.globalFlags(
          nonFlags.length <= 1,
          configFlag,
          !updateEnabled,
        ))
          for (const value of flag.split(', ').map((f) => f.split(' ')[0]!))
            if (value.startsWith(current) && !candidates.some((c) => c.value === value))
              candidates.push({ value, description: desc })
      const out = Completions.format(completeShell, candidates)
      if (out) stdout(out)
    }
    return
  }

  let builtinFlags: ReturnType<typeof extractBuiltinFlags>
  try {
    builtinFlags = extractBuiltinFlags(argv, { configFlag, update: updateEnabled })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (human) writeln(formatHumanError({ code: 'UNKNOWN', message }))
    else writeln(Formatter.format({ code: 'UNKNOWN', message }, 'toon'))
    exit(1)
    return
  }

  const {
    fullOutput,
    format: formatFlag,
    formatExplicit,
    filterPaths,
    tokenLimit,
    tokenOffset,
    tokenCount,
    llms,
    llmsFull,
    mcp: mcpFlag,
    help,
    update,
    updateCheck,
    version,
    schema,
    configPath,
    configDisabled,
    rest,
  } = builtinFlags
  human = tty && !formatExplicit
  const updateOptions = {
    ...(typeof options.update === 'object' ? options.update : undefined),
    binary: Binary.target !== undefined,
    version: options.version,
  }

  // Pre-load yaml for the sync formatting paths below (yaml is loaded lazily -- see internal/yaml.ts).
  if (formatFlag === 'yaml') await Yaml.load()

  let globals: Record<string, unknown> = {}

  /** Parses globals from `rest` and returns the remaining argv, or `undefined` after reporting an error. */
  function parseGlobalOptions(validate: boolean, command?: Parser.parseGlobals.Options['command']) {
    if (!options.globals) return rest
    try {
      const result = Parser.parseGlobals(rest, options.globals.schema, options.globals.alias, {
        command,
        validate,
      })
      if (validate) globals = result.parsed
      return result.rest
    } catch (error) {
      reportError(error)
      return undefined
    }
  }

  /** Reports an error raised before a command resolves, like command option errors, and exits. */
  function reportError(error: unknown) {
    const output = {
      code: error instanceof ValidationError ? 'VALIDATION_ERROR' : 'UNKNOWN',
      message: error instanceof Error ? error.message : String(error),
      ...(error instanceof ValidationError ? { fieldErrors: error.fieldErrors } : undefined),
    }
    if (human) writeln(formatHumanError(output))
    else writeln(Formatter.format(output, formatFlag))
    exit(1)
  }

  // The command is not resolved yet, so stop at its first flag: it may take a value.
  const filtered = parseGlobalOptions(false, {})
  if (!filtered) return

  // Load deferred groups only when this invocation can reach them: by name, or through tree-wide modes.
  if (options.load) {
    const first = filtered[0]
    const all =
      mcpFlag ||
      ((llms || llmsFull) && first === undefined) ||
      first === name ||
      (first !== undefined && findBuiltin(first) !== undefined)
    if (all) await options.load()
    else if (first !== undefined) await options.load(first)
  }

  if (updateCheck) {
    if (options.update !== false)
      try {
        await Update.refresh(name, updateOptions)
      } catch {}
    return
  }

  // --help takes precedence over --update.
  if (update && !help) {
    try {
      const result = await Update.install(name, updateOptions)
      if (human) {
        const lines = [
          result.deferred ? `✓ Update staged for ${result.name}` : `✓ Updated ${result.name}`,
        ]
        if (result.command) lines.push(`  ${result.command}`)
        if (result.deferred) lines.push('  Installation will finish after this process exits.')
        writeln(lines.join('\n'))
      } else writeln(Formatter.format(result, formatFlag))
    } catch (error) {
      const output = {
        code: 'UPDATE_FAILED',
        message: error instanceof Error ? error.message : String(error),
      }
      if (human) writeln(formatHumanError(output))
      else writeln(Formatter.format(output, formatFlag))
      exit(1)
    }
    return
  }

  // --mcp: start as MCP stdio server
  if (mcpFlag) {
    try {
      // Globals passed to the server apply to every call. Only those are validated: a required
      // global may still come with each call.
      const serverGlobals = options.globals
        ? Parser.parseGlobals(rest, options.globals.schema, options.globals.alias, {
            command: {},
            validate: 'passed',
          }).parsed
        : undefined
      const config = configEnabled
        ? await loadConfig(name, {
            configDisabled,
            configPath,
            files: options.config?.files,
            loader: options.config?.loader,
          })
        : undefined
      await Mcp.serve(options.mcp?.name ?? name, options.version ?? '0.0.0', commands, {
        defaults: {
          globals: serverGlobals,
          ...(config
            ? { options: (path: string[]) => extractCommandSection(config, name, path.join(' ')) }
            : undefined),
        },
        middlewares: options.middlewares,
        env: options.envSchema,
        globals: options.globals?.schema,
        vars: options.vars,
        version: options.version,
        ...(options.mcp?.cache ? { cache: options.mcp.cache } : undefined),
        ...(options.mcp?.instructions ? { instructions: options.mcp.instructions } : undefined),
        ...options.features,
        ...(options.mcp?.title ? { title: options.mcp.title } : undefined),
        ...(options.mcp?.tools ? { tools: options.mcp.tools } : undefined),
      })
    } catch (error) {
      // An invalid global or config file stops the server before it connects
      reportError(error)
    }
    return
  }

  // Skills staleness check (skip for built-in commands)
  let skillsCta: FormattedCtaBlock | undefined
  if (
    skillsEnabled &&
    !llms &&
    !llmsFull &&
    !schema &&
    !help &&
    !update &&
    !updateCheck &&
    !version
  ) {
    const isSkillsAdd = builtinIdx(filtered, name, commands, 'skills') !== -1
    const isMcpAdd = builtinIdx(filtered, name, commands, 'mcp') !== -1
    if (!isSkillsAdd && !isMcpAdd) {
      // Skills installed in this project take precedence over global ones.
      const project = { global: false }
      const scope = SyncSkills.hasInstalledSkills(name, project) ? project : {}
      const stored = SyncSkills.readHash(name, scope)
      if (stored && SyncSkills.hasInstalledSkills(name, scope)) {
        // The stored hash covers every command, deferred groups included.
        await options.load?.()
        const groups = new Map<string, string>()
        const entries = collectSkillCommands(commands, [], groups, options.rootCommand)
        if (Skill.hash(entries) !== stored) {
          const flag = scope === project ? ' --no-global' : ''
          // A CLI name that is not a package name (e.g. `tempo wallet`) cannot be run by a package runner.
          const command =
            (process.env.npm_config_user_agent || process.env.npm_execpath) &&
            (options.package !== undefined || SyncMcp.isPackageName(name))
              ? `${detectRunner()} ${SyncMcp.detectPackageSpecifier(
                  name,
                  options.package,
                  options.version,
                )} skills add${flag}`
              : `${displayName} skills add${flag}`
          skillsCta = {
            description: 'Skills are out of date:',
            commands: [{ command, description: 'sync outdated skills' }],
          }
        }
      }
    }
  }

  if (llms || llmsFull) {
    // Scope to a subtree if command tokens are provided
    let scopedCommands = commands
    const prefix: string[] = []
    let scopedDescription: string | undefined = options.description
    let scopedRoot = options.rootCommand
    for (const token of filtered) {
      const rawEntry = scopedCommands.get(token)
      if (!rawEntry) break
      const entry = resolveAlias(scopedCommands, rawEntry)
      if (isGroup(entry)) {
        scopedCommands = entry.commands
        scopedDescription = entry.description
        scopedRoot = entry.root
        prefix.push(token)
      } else {
        // Leaf command — scope to just this command
        scopedCommands = new Map([[token, entry]])
        scopedRoot = undefined
        break
      }
    }

    if (prefix.length === 0) scopedRoot = options.rootCommand
    // Markdown manifests show `sync.command` (e.g. `bunx @scope/cli`) in place of the CLI name.
    const shown = sync?.command ?? name
    // Markdown skill output renders scopedName separately. Passing prefix again
    // to those collect helpers would double the group segment in command names
    // (e.g. "cli auth auth login" instead of "cli auth login").
    const collectPrefix = prefix.length > 0 ? ([] as string[]) : prefix

    if (llmsFull) {
      if (!formatExplicit || formatFlag === 'md') {
        const groups = new Map<string, string>()
        const cmds = collectSkillCommands(scopedCommands, collectPrefix, groups, scopedRoot)
        const scopedName = prefix.length > 0 ? `${shown} ${prefix.join(' ')}` : shown
        writeln(Skill.generate(scopedName, cmds, groups))
        return
      }
      writeln(
        Formatter.format(
          buildManifest(scopedCommands, prefix, options.globals?.schema, scopedRoot),
          formatFlag,
        ),
      )
      return
    }

    if (!formatExplicit || formatFlag === 'md') {
      const groups = new Map<string, string>()
      const cmds = collectSkillCommands(scopedCommands, collectPrefix, groups, scopedRoot)
      const scopedName = prefix.length > 0 ? `${shown} ${prefix.join(' ')}` : shown
      writeln(Skill.index(scopedName, cmds, scopedDescription))
      return
    }
    writeln(
      Formatter.format(
        buildIndexManifest(scopedCommands, prefix, options.globals?.schema, scopedRoot),
        formatFlag,
      ),
    )
    return
  }

  // completions <shell>: print shell hook script to stdout
  const completionsIdx = builtinIdx(filtered, name, commands, 'completions')
  if (completionsIdx !== -1) {
    const shell = filtered[completionsIdx + 1]
    if (help || !shell) {
      const b = findBuiltin('completions')!
      writeln(
        Help.formatCommand(`${name} completions`, {
          args: b.args,
          description: b.description,
          hideGlobalOptions: true,
          hint: b.hint?.(name),
        }),
      )
      return
    }
    if (!shells.includes(shell as any)) {
      writeln(
        formatHumanError({
          code: 'INVALID_SHELL',
          message: `Unknown shell '${shell}'. Supported: ${shells.join(', ')}`,
        }),
      )
      exit(1)
      return
    }
    const names = [name, ...(options.aliases ?? [])]
    writeln(names.map((n) => Completions.register(shell as Shell, n)).join('\n'))
    return
  }

  // skills add: generate skill files and install via `<pm>x skills add` (only when sync is configured)
  const skillsIdx = skillsEnabled ? builtinIdx(filtered, name, commands, 'skills') : -1
  if (skillsIdx !== -1) {
    const builtin = findBuiltin('skills')!
    const skillsSub = filtered[skillsIdx + 1]
    const sub = skillsSub ? findBuiltinSubcommand(builtin, skillsSub) : undefined
    if (skillsSub && !sub) {
      const candidates =
        builtin.subcommands?.flatMap((sub) => [sub.name, ...(sub.aliases ?? [])]) ?? []
      const suggestion = suggest(skillsSub, candidates)
      const didYouMean = suggestion ? ` Did you mean '${suggestion}'?` : ''
      const message = `'${skillsSub}' is not a command for '${name} skills'.${didYouMean}`
      const ctaCommands: FormattedCta[] = []
      if (suggestion) {
        const corrected = argv.map((t) => (t === skillsSub ? suggestion : t))
        ctaCommands.push({ command: `${name} ${corrected.join(' ')}` })
      }
      ctaCommands.push({
        command: `${name} skills --help`,
        description: 'see all available commands',
      })
      const cta: FormattedCtaBlock = {
        description: ctaCommands.length === 1 ? 'Suggested command:' : 'Suggested commands:',
        commands: ctaCommands,
      }
      if (human) {
        writeln(formatHumanError({ code: 'COMMAND_NOT_FOUND', message }))
        writeln(formatHumanCta(cta))
      } else writeln(Formatter.format({ code: 'COMMAND_NOT_FOUND', message, cta }, 'toon'))
      exit(1)
      return
    }
    if (!skillsSub) {
      writeln(formatBuiltinHelp(name, builtin))
      return
    }
    if (sub?.name === 'list') {
      if (help) {
        writeln(formatBuiltinSubcommandHelp(name, builtin, 'list'))
        return
      }
      try {
        const result = await SyncSkills.list(name, commands, {
          command: sync?.command,
          depth: sync?.depth ?? 1,
          description: options.description,
          include: sync?.include,
          root: sync?.cwd,
          rootCommand: options.rootCommand,
        })
        if (result.length === 0) {
          writeln('No skills found.')
          return
        }
        const lines: string[] = []
        const maxLen = Math.max(...result.map((s) => s.name.length))
        for (const s of result) {
          const icon = s.installed ? '✓' : '✗'
          const padding = s.description
            ? `${' '.repeat(maxLen - s.name.length)}  ${s.description}`
            : ''
          lines.push(`  ${icon} ${s.name}${padding}`)
        }
        const installedCount = result.filter((s) => s.installed).length
        lines.push('')
        lines.push(
          `${result.length} skill${result.length === 1 ? '' : 's'} (${installedCount} installed)`,
        )
        writeln(lines.join('\n'))
      } catch (err) {
        writeln(
          Formatter.format(
            {
              code: 'LIST_SKILLS_FAILED',
              message: err instanceof Error ? err.message : String(err),
            },
            formatExplicit ? formatFlag : 'toon',
          ),
        )
        exit(1)
      }
      return
    }
    if (help) {
      writeln(formatBuiltinSubcommandHelp(name, builtin, 'add'))
      return
    }
    const rest = filtered.slice(skillsIdx + 2)
    const depthArg = rest.indexOf('--depth')
    const depthEq = rest.find((t) => t.startsWith('--depth='))
    const depth =
      depthArg !== -1
        ? Number(rest[depthArg + 1])
        : depthEq
          ? Number(depthEq.split('=')[1])
          : (sync?.depth ?? 1)
    const global = rest.includes('--no-global') ? false : undefined
    try {
      // Progress and the summary are for people; an explicit format prints only the result.
      if (!formatExplicit) stdout('Syncing...')
      const result = await SyncSkills.sync(name, commands, {
        command: sync?.command,
        depth,
        description: options.description,
        global,
        include: sync?.include,
        root: sync?.cwd,
        rootCommand: options.rootCommand,
      })
      const lines: string[] = []
      const skillLabel = (s: (typeof result.skills)[number]) => s.name
      const maxLen = Math.max(...result.skills.map((s) => skillLabel(s).length))
      for (const s of result.skills) {
        const label = skillLabel(s)
        const padding = s.description
          ? `${' '.repeat(maxLen - label.length)}  ${s.description}`
          : ''
        lines.push(`  ✓ ${label}${padding}`)
      }
      lines.push('')
      lines.push(`${result.skills.length} skill${result.skills.length === 1 ? '' : 's'} synced`)
      // Before the suggestions: whatever is left to do is what makes the suggestions work.
      const body = sync?.body
      if (body) {
        lines.push('')
        lines.push(body)
      }
      const suggestions = sync?.suggestions
      if (suggestions && suggestions.length > 0) {
        lines.push('')
        lines.push(`Your agent can now use ${name}. Try asking:`)
        for (const s of suggestions) lines.push(`  "${s}"`)
      }
      lines.push('')
      lines.push(`Run \`${name} --help\` to see the full command reference.`)
      if (!formatExplicit) {
        stdout('\r\x1b[K')
        writeln(lines.join('\n'))
      }
      if (fullOutput || formatExplicit) {
        const output: Record<string, unknown> = { skills: result.paths }
        if (body) output.body = body
        if (fullOutput && result.agents.length > 0) output.agents = result.agents
        writeln(Formatter.format(output, formatExplicit ? formatFlag : 'toon'))
      }
    } catch (err) {
      writeln(
        Formatter.format(
          { code: 'SYNC_SKILLS_FAILED', message: err instanceof Error ? err.message : String(err) },
          formatExplicit ? formatFlag : 'toon',
        ),
      )
      exit(1)
    }
    return
  }

  // mcp add/doctor: register or smoke-test CLI MCP server integration.
  const mcpIdx = builtinIdx(filtered, name, commands, 'mcp')
  if (mcpIdx !== -1) {
    const builtin = findBuiltin('mcp')!
    const mcpSub = filtered[mcpIdx + 1]
    const sub = mcpSub ? findBuiltinSubcommand(builtin, mcpSub) : undefined
    if (mcpSub && !sub) {
      const candidates =
        builtin.subcommands?.flatMap((sub) => [sub.name, ...(sub.aliases ?? [])]) ?? []
      const suggestion = suggest(mcpSub, candidates)
      const didYouMean = suggestion ? ` Did you mean '${suggestion}'?` : ''
      const message = `'${mcpSub}' is not a command for '${name} mcp'.${didYouMean}`
      const ctaCommands: FormattedCta[] = []
      if (suggestion) {
        const corrected = argv.map((t) => (t === mcpSub ? suggestion : t))
        ctaCommands.push({ command: `${name} ${corrected.join(' ')}` })
      }
      ctaCommands.push({ command: `${name} mcp --help`, description: 'see all available commands' })
      const cta: FormattedCtaBlock = {
        description: ctaCommands.length === 1 ? 'Suggested command:' : 'Suggested commands:',
        commands: ctaCommands,
      }
      if (human) {
        writeln(formatHumanError({ code: 'COMMAND_NOT_FOUND', message }))
        writeln(formatHumanCta(cta))
      } else writeln(Formatter.format({ code: 'COMMAND_NOT_FOUND', message, cta }, 'toon'))
      exit(1)
      return
    }
    if (!mcpSub) {
      writeln(formatBuiltinHelp(name, builtin))
      return
    }
    if (help) {
      writeln(formatBuiltinSubcommandHelp(name, builtin, sub!.name))
      return
    }
    if (sub!.name === 'doctor') {
      const result = await runMcpDoctor(name, commands, options)
      writeln(Formatter.format(result, formatExplicit ? formatFlag : 'toon'))
      if (!result.ok) exit(1)
      return
    }
    const rest = filtered.slice(mcpIdx + 2)
    const global = rest.includes('--no-global') ? false : true

    // Parse --command / -c and --agent, spaced or with `=`. A blank or option-shaped value is
    // missing, so it cannot swallow the next flag.
    let command = options.mcp?.command
    const agents: string[] = [...(options.mcp?.agents ?? [])]
    for (let i = 0; i < rest.length; i++) {
      const token = rest[i]!
      const eq = token.indexOf('=')
      const flag = eq === -1 ? token : token.slice(0, eq)
      if (flag !== '--command' && flag !== '-c' && flag !== '--agent') continue
      const value = eq === -1 ? rest[++i] : token.slice(eq + 1)
      if (value === undefined || !value.trim() || (value.startsWith('-') && value.length > 1)) {
        const error = { code: 'UNKNOWN', message: `Missing value for flag: ${flag}` }
        if (human) writeln(formatHumanError(error))
        else writeln(Formatter.format(error, formatExplicit ? formatFlag : 'toon'))
        exit(1)
        return
      }
      if (flag === '--agent') agents.push(value)
      else command = value
    }

    try {
      const mcpName = options.mcp?.name ?? name
      // Progress and the summary are for people; an explicit format prints only the result.
      if (!formatExplicit) stdout('Registering MCP server...')
      const result = await SyncMcp.register(mcpName, {
        ...(mcpName === name ? undefined : { cli: name }),
        command,
        global,
        agents,
        ...(options.package !== undefined
          ? { package: options.package, version: options.version }
          : undefined),
      })
      if (!formatExplicit) {
        stdout('\r\x1b[K')
        const lines: string[] = []
        lines.push(`✓ Registered ${mcpName} as MCP server`)
        if (result.agents.length > 0) lines.push(`  Agents: ${result.agents.join(', ')}`)
        lines.push('')
        lines.push(`Agents can now use ${mcpName} tools.`)
        const suggestions = sync?.suggestions
        if (suggestions && suggestions.length > 0) {
          lines.push('')
          lines.push('Try asking:')
          for (const s of suggestions) lines.push(`  "${s}"`)
        }
        writeln(lines.join('\n'))
      }
      if (fullOutput || formatExplicit)
        writeln(
          Formatter.format(
            { name: mcpName, command: result.command, agents: result.agents },
            formatExplicit ? formatFlag : 'toon',
          ),
        )
    } catch (err) {
      writeln(
        Formatter.format(
          { code: 'MCP_ADD_FAILED', message: err instanceof Error ? err.message : String(err) },
          formatExplicit ? formatFlag : 'toon',
        ),
      )
      exit(1)
    }
    return
  }

  // --help takes precedence over --version.
  if (version && !help && options.version) {
    writeln(options.version)
    return
  }

  // Built-ins a registered command or alias shadows are unreachable, so root help leaves them out.
  const hideBuiltins = builtinCommands.filter((b) => commands.has(b.name)).map((b) => b.name)

  if (filtered.length === 0) {
    if (
      options.rootCommand &&
      human &&
      options.rootCommand.args &&
      hasRequiredArgs(options.rootCommand.args)
    ) {
      // Root command with args but none provided (human mode) — show help
      const cmd = options.rootCommand
      await writeBanner()
      writeln(
        Help.formatCommand(name, {
          alias: cmd.alias as Record<string, string> | undefined,
          aliases: options.aliases,
          configFlag,
          description: cmd.description ?? options.description,
          globals: options.globals,
          version: options.version,
          args: cmd.args,
          env: cmd.env,
          envSource: options.env,
          hint: cmd.hint,
          options: cmd.options,
          examples: formatExamples(cmd.examples),
          usage: cmd.usage,
          commands: commands.size > 0 ? collectHelpCommands(commands) : undefined,
          hideBuiltins,
          hideSkills: !skillsEnabled,
          hideUpdate: !updateEnabled,
          root: true,
        }),
      )
      return
    }
    if (options.rootCommand || options.rootFetch) {
      // Root command/fetch with no args — treat as root invocation
    } else {
      await writeBanner()
      writeln(
        Help.formatRoot(name, {
          aliases: options.aliases,
          configFlag,
          description: options.description,
          globals: options.globals,
          version: options.version,
          commands: collectHelpCommands(commands),
          hideBuiltins,
          hideSkills: !skillsEnabled,
          hideUpdate: !updateEnabled,
          root: true,
        }),
      )
      return
    }
  }

  const resolved =
    filtered.length === 0 && options.rootCommand
      ? { command: options.rootCommand, path: name, rest: [] as string[] }
      : filtered.length === 0 && options.rootFetch
        ? {
            fetchGateway: {
              _fetch: true as const,
              fetch: options.rootFetch,
              description: options.description,
            },
            middlewares: [] as MiddlewareHandler[],
            path: name,
            rest: [] as string[],
          }
        : resolveCommand(commands, filtered)

  // --help on a fetch gateway → show fetch-specific help
  if (help && 'fetchGateway' in resolved) {
    const commandName = resolved.path === name ? name : `${name} ${resolved.path}`
    if (resolved.path === name && commands.size > 0)
      writeln(
        Help.formatRoot(name, {
          aliases: options.aliases,
          configFlag,
          description: options.description,
          version: options.version,
          commands: collectHelpCommands(commands),
          hideBuiltins,
          hideSkills: !skillsEnabled,
          hideUpdate: !updateEnabled,
          root: true,
        }),
      )
    else writeln(formatFetchHelp(commandName, resolved.fetchGateway.description))
    return
  }

  // --help after a command → show help for that command
  if (help) {
    if ('help' in resolved || 'error' in resolved) {
      // group or unknown → show root help for that path
      const helpName = 'help' in resolved ? `${name} ${resolved.path}` : name
      const helpDesc = 'help' in resolved ? resolved.description : options.description
      const helpCmds = 'help' in resolved ? resolved.commands : commands
      const isRoot = helpName === name
      // Root with both a handler and subcommands → show command help with subcommands
      if (isRoot && options.rootCommand && helpCmds.size > 0) {
        const cmd = options.rootCommand
        writeln(
          Help.formatCommand(name, {
            alias: cmd.alias as Record<string, string> | undefined,
            aliases: options.aliases,
            configFlag,
            description: cmd.description ?? options.description,
            globals: options.globals,
            version: options.version,
            args: cmd.args,
            env: cmd.env,
            envSource: options.env,
            hint: cmd.hint,
            options: cmd.options,
            examples: formatExamples(cmd.examples),
            usage: cmd.usage,
            commands: collectHelpCommands(helpCmds),
            hideBuiltins,
            hideSkills: !skillsEnabled,
            hideUpdate: !updateEnabled,
            root: true,
          }),
        )
      } else {
        writeln(
          Help.formatRoot(helpName, {
            aliases: isRoot ? options.aliases : undefined,
            configFlag,
            description: helpDesc,
            globals: options.globals,
            version: isRoot ? options.version : undefined,
            commands: collectHelpCommands(helpCmds),
            hideBuiltins,
            hideSkills: !skillsEnabled,
            hideUpdate: !updateEnabled,
            root: isRoot,
          }),
        )
      }
    } else if ('command' in resolved) {
      const cmd = resolved.command
      const isRootCmd = resolved.path === name
      const commandName = isRootCmd ? name : `${name} ${resolved.path}`
      const helpSubcommands =
        'commands' in resolved && resolved.commands && resolved.commands.size > 0
          ? collectHelpCommands(resolved.commands)
          : isRootCmd && options.rootCommand && commands.size > 0
            ? collectHelpCommands(commands)
            : undefined
      writeln(
        Help.formatCommand(commandName, {
          alias: cmd.alias as Record<string, string> | undefined,
          aliases: isRootCmd ? options.aliases : cmd.aliases,
          configFlag,
          description: cmd.description,
          globals: options.globals,
          version: isRootCmd ? options.version : undefined,
          args: cmd.args,
          env: cmd.env,
          envSource: options.env,
          hint: cmd.hint,
          options: cmd.options,
          examples: formatExamples(cmd.examples),
          usage: cmd.usage,
          commands: helpSubcommands,
          hideBuiltins,
          hideSkills: !skillsEnabled,
          hideUpdate: !updateEnabled,
          root: isRootCmd,
        }),
      )
    }
    return
  }

  // --schema: output JSON Schema for a command's args, env, options, output
  if (schema) {
    if ('help' in resolved) {
      writeln(
        Help.formatRoot(`${name} ${resolved.path}`, {
          configFlag,
          description: resolved.description,
          globals: options.globals,
          commands: collectHelpCommands(resolved.commands),
        }),
      )
      return
    }
    if ('error' in resolved) {
      const parent = resolved.path ? `${name} ${resolved.path}` : name
      const suggestion = suggest(resolved.error, resolved.commands.keys())
      const didYouMean = suggestion ? ` Did you mean '${suggestion}'?` : ''
      writeln(`Error: '${resolved.error}' is not a command for '${parent}'.${didYouMean}`)
      exit(1)
      return
    }
    if ('fetchGateway' in resolved) {
      writeln('--schema is not supported for fetch commands.')
      exit(1)
      return
    }
    const cmd = resolved.command
    const format = formatExplicit ? formatFlag : 'toon'
    const result: Record<string, unknown> = {}
    if (cmd.args) result.args = Schema.toJsonSchema(cmd.args)
    if (cmd.env) result.env = Schema.toJsonSchema(cmd.env)
    if (cmd.options) result.options = Schema.toJsonSchema(cmd.options)
    if (cmd.output) result.output = Schema.toJsonSchema(cmd.output)
    if (options.globals?.schema) result.globals = Schema.toJsonSchema(options.globals.schema)
    writeln(Formatter.format(result, format))
    return
  }

  if ('help' in resolved) {
    writeln(
      Help.formatRoot(`${name} ${resolved.path}`, {
        configFlag,
        description: resolved.description,
        globals: options.globals,
        commands: collectHelpCommands(resolved.commands),
      }),
    )
    return
  }

  let updateCta: FormattedCtaBlock | undefined
  if (human && options.update !== false) {
    const update = Update.check(name, updateOptions)
    if (update)
      updateCta = {
        description: `Update available for ${update.name}:`,
        commands: [
          {
            command: `${displayName} --update`,
            description: `upgrade from ${update.current} to ${update.latest}`,
          },
        ],
      }
  }
  const noticeCta = mergeFormattedCtas(skillsCta, updateCta)

  const start = performance.now()

  // Resolve effective format: explicit --format/--json → command default → CLI default → toon
  const resolvedFormat = 'command' in resolved && (resolved as any).command.format
  const format = formatExplicit ? formatFlag : resolvedFormat || options.format || 'toon'
  if (format === 'yaml') await Yaml.load()

  // Fall back to root fetch/command when no subcommand matches,
  // but only if the token doesn't look like a typo of a known command.
  // A token starting with `/` is a request path, never a mistyped command.
  const rootFallbackBlocked =
    'error' in resolved &&
    !resolved.path &&
    !resolved.error.startsWith('/') &&
    (() => {
      const candidates = [...resolved.commands.keys()]
      for (const b of builtins) candidates.push(b.name)
      return suggest(resolved.error, candidates) !== undefined
    })()
  const effective =
    'error' in resolved && options.rootFetch && !resolved.path && !rootFallbackBlocked
      ? {
          fetchGateway: {
            _fetch: true as const,
            fetch: options.rootFetch,
            description: options.description,
          },
          middlewares: [] as MiddlewareHandler[],
          path: name,
          rest: filtered,
        }
      : 'error' in resolved && options.rootCommand && !resolved.path && !rootFallbackBlocked
        ? { command: options.rootCommand, path: name, rest: filtered }
        : resolved

  // Resolve outputPolicy: command/group → CLI-level → default ('all')
  const effectiveOutputPolicy =
    ('outputPolicy' in resolved && resolved.outputPolicy) || options.outputPolicy
  const renderOutput = !(human && !formatExplicit && effectiveOutputPolicy === 'agent-only')
  // A filter reshapes the data, so only the default format renders it.
  const render =
    'command' in effective && !filterPaths
      ? (effective.command as CommandDefinition<any, any, any>).render
      : undefined

  function truncate(s: string): {
    text: string
    truncated: boolean
    nextOffset?: number | undefined
  } {
    if (tokenLimit == null && tokenOffset == null) return { text: s, truncated: false }
    const total = estimateTokenCount(s)
    const offset = tokenOffset ?? 0
    const end = tokenLimit != null ? offset + tokenLimit : total
    if (offset === 0 && end >= total) return { text: s, truncated: false }
    const sliced = sliceByTokens(s, offset, end)
    const start = Math.min(offset, total)
    const actualEnd = Math.min(end, total)
    const nextOffset = actualEnd < total ? actualEnd : undefined
    return {
      text: `${sliced}\n[truncated: showing tokens ${start}–${actualEnd} of ${total}]`,
      truncated: true,
      nextOffset,
    }
  }

  // `custom` is false for buffered streams: their data is the array of chunks, not the output.
  function write(output: Output, custom = true) {
    if (filterPaths && output.ok && output.data != null)
      output = { ...output, data: Filter.apply(output.data, filterPaths) }
    if (noticeCta) {
      const existing = output.meta.cta
      output = {
        ...output,
        meta: {
          ...output.meta,
          cta: existing
            ? {
                description: existing.description,
                commands: [...existing.commands, ...noticeCta.commands],
              }
            : noticeCta,
        },
      }
    }
    if (tokenCount) {
      const base = output.ok ? output.data : output.error
      const formatted = base != null ? Formatter.format(base, format) : ''
      return writeln(String(estimateTokenCount(formatted)))
    }
    const cta = output.meta.cta
    if (human && !fullOutput) {
      if (output.ok && output.data != null && renderOutput) {
        const t = truncate(
          (custom ? render?.(output.data) : undefined) ?? Formatter.format(output.data, format),
        )
        writeln(t.text)
      } else if (!output.ok) writeln(formatHumanError(output.error))
      if (cta) writeln(formatHumanCta(cta))
      return
    }
    if (fullOutput) {
      if (tokenLimit != null || tokenOffset != null) {
        // Truncate data separately so meta (including nextOffset) is always visible
        const dataFormatted =
          output.ok && output.data != null
            ? Formatter.format(output.data, format)
            : !output.ok
              ? Formatter.format(output.error, format)
              : ''
        const t = truncate(dataFormatted)
        if (t.truncated) {
          const envelope: Record<string, unknown> = output.ok
            ? { ok: true, data: t.text }
            : { ok: false, error: t.text }
          const meta: Record<string, unknown> = { ...output.meta }
          if (t.nextOffset != null) meta.nextOffset = t.nextOffset
          envelope.meta = meta
          return writeln(Formatter.format(envelope, format))
        }
      }
      return writeln(Formatter.format(output, format))
    }
    const base = output.ok ? output.data : output.error
    const formatted = Formatter.format(base, format)
    if (!cta) {
      if (formatted) writeln(truncate(formatted).text)
      return
    }
    // Only plain objects can take `cta` as a sibling key without changing shape; spreading an
    // array or other object would turn it into index keys or drop its value.
    const payload = isPlainObject(base) ? { ...base, cta } : { data: base, cta }
    writeln(truncate(Formatter.format(payload, format)).text)
  }

  function writeFailure(failure: Command.execute.Failure, command: string) {
    const cta = formatCtaBlock(displayName, failure.cta)
    write({
      ok: false,
      error: failure.error,
      meta: {
        command,
        duration: `${Math.round(performance.now() - start)}ms`,
        ...(cta ? { cta } : undefined),
      },
    })
    exit(failure.exitCode ?? 1)
  }

  if ('error' in effective) {
    const helpCmd = effective.path ? `${name} ${effective.path} --help` : `${name} --help`
    const parent = effective.path ? `${name} ${effective.path}` : name
    const candidates = 'commands' in effective ? [...effective.commands.keys()] : []
    if (!effective.path) for (const b of builtins) candidates.push(b.name)
    const suggestion = suggest(effective.error, candidates)
    const didYouMean = suggestion ? ` Did you mean '${suggestion}'?` : ''
    const message = `'${effective.error}' is not a command for '${parent}'.${didYouMean}`
    const ctaCommands: FormattedCta[] = []
    if (suggestion) {
      const corrected = argv.map((t) => (t === effective.error ? suggestion : t))
      ctaCommands.push({ command: `${name} ${corrected.join(' ')}` })
    }
    ctaCommands.push({ command: helpCmd, description: 'see all available commands' })
    const cta: FormattedCtaBlock = {
      description: ctaCommands.length === 1 ? 'Suggested command:' : 'Suggested commands:',
      commands: ctaCommands,
    }
    if (human && !fullOutput) {
      writeln(formatHumanError({ code: 'COMMAND_NOT_FOUND', message }))
      const mergedCta = noticeCta
        ? { ...cta, commands: [...cta.commands, ...noticeCta.commands] }
        : cta
      writeln(formatHumanCta(mergedCta))
      exit(1)
      return
    }
    write({
      ok: false,
      error: { code: 'COMMAND_NOT_FOUND', message },
      meta: {
        command: effective.error,
        cta,
        duration: `${Math.round(performance.now() - start)}ms`,
      },
    })
    exit(1)
    return
  }

  // Globals are re-parsed from the full argv once the command is known. Only globals can precede
  // the command path, so every parse starts with the same `depth` path tokens.
  const depth = filtered.length - effective.rest.length

  // Fetch gateway execution path
  if ('fetchGateway' in effective) {
    const parsed = parseGlobalOptions(true)
    if (!parsed) return
    const fetchRest = parsed.slice(depth)
    const { fetchGateway, path } = effective
    const fetchMiddleware = [
      ...(options.middlewares ?? []),
      ...((effective as any).middlewares ?? []),
    ]

    const runFetch = async () => {
      const input = Fetch.parseArgv(fetchRest)
      if (fetchGateway.basePath) input.path = fetchGateway.basePath + input.path
      const request = Fetch.buildRequest(input)
      const response = await fetchGateway.fetch(request)

      // Streaming path — NDJSON responses pipe through handleStreaming
      if (Fetch.isStreamingResponse(response)) {
        const generator = Fetch.parseStreamingResponse(response)
        await handleStreaming(generator, {
          name,
          path,
          start,
          format,
          formatExplicit,
          human,
          renderOutput,
          fullOutput,
          truncate,
          write,
          writeln,
          exit,
        })
        return
      }

      const output = await Fetch.parseResponse(response)

      if (output.ok) {
        write({
          ok: true,
          data: output.data,
          meta: {
            command: path,
            duration: `${Math.round(performance.now() - start)}ms`,
          },
        })
      } else {
        write({
          ok: false,
          error: Fetch.parseError(output),
          meta: {
            command: path,
            duration: `${Math.round(performance.now() - start)}ms`,
          },
        })
        exit(1)
      }
    }

    try {
      const cliEnv = options.envSchema
        ? Parser.parseEnv(options.envSchema, options.env ?? process.env)
        : {}
      if (fetchMiddleware.length > 0) {
        const varsMap = Command.varDefaults(options.vars)
        const errorFn = (opts: Command.ErrorOptions): never =>
          ({ [sentinel]: 'error', ...opts }) as never
        const mwCtx: MiddlewareContext = {
          agent: !human,
          command: path,
          displayName,
          env: cliEnv,
          error: errorFn,
          format,
          formatExplicit,
          globals,
          name,
          set(key: string, value: unknown) {
            varsMap[key] = value
          },
          var: varsMap,
          version: options.version,
        }
        const handleMwSentinel = (result: unknown) => {
          if (!isSentinel(result) || result[sentinel] !== 'error') return
          writeFailure(Command.failure(result as ErrorResult), path)
        }
        const composed = fetchMiddleware.reduceRight(
          (next: () => Promise<void>, mw) => async () => {
            handleMwSentinel(await mw(mwCtx, next))
          },
          runFetch,
        )
        await composed()
      } else {
        await runFetch()
      }
    } catch (error) {
      writeFailure(Command.fromError(error), path)
    }
    return
  }

  const { command, path } = effective

  const parsed = parseGlobalOptions(true, {
    alias: command.alias as Record<string, string> | undefined,
    options: command.options,
  })
  if (!parsed) return
  const commandRest = parsed.slice(depth)

  // Collect middleware: root CLI + groups traversed + per-command
  const allMiddleware = [
    ...(options.middlewares ?? []),
    ...('middlewares' in resolved
      ? (((resolved as any).middlewares as MiddlewareHandler[]) ?? [])
      : []),
    ...((command.middleware as MiddlewareHandler[] | undefined) ?? []),
  ]

  if (human)
    emitDeprecationWarnings(
      commandRest,
      command.options,
      command.alias as Record<string, string> | undefined,
    )

  let defaults: Record<string, unknown> | undefined
  if (configEnabled) {
    try {
      defaults = await loadCommandOptionDefaults(name, path, {
        configDisabled,
        configPath,
        files: options.config?.files,
        loader: options.config?.loader,
      })
    } catch (error) {
      writeFailure(Command.fromError(error), path)
      return
    }
  }

  const result = await Command.execute(command, {
    agent: !human,
    argv: commandRest,
    defaults,
    displayName,
    env: options.envSchema,
    envSource: options.env,
    format,
    formatExplicit,
    globals,
    inputOptions: {},
    middlewares: allMiddleware,
    name,
    path,
    vars: options.vars,
    version: options.version,
  })

  const duration = `${Math.round(performance.now() - start)}ms`

  // Streaming path — async generator
  if ('stream' in result) {
    await handleStreaming(result.stream, {
      name: displayName,
      path,
      start,
      format,
      formatExplicit,
      human,
      renderOutput,
      fullOutput,
      truncate,
      write: (output) => write(output, false),
      writeln,
      exit,
    })
    return
  }

  if (result.ok) {
    const cta = formatCtaBlock(displayName, result.cta as CtaBlock | undefined)
    write({
      ok: true,
      data: result.data,
      meta: {
        command: path,
        duration,
        ...(cta ? { cta } : undefined),
      },
    })
  } else {
    if (human && !formatExplicit && result.error.fieldErrors) {
      writeln(
        formatHumanValidationError(
          displayName,
          path,
          command,
          new ValidationError({
            message: result.error.message,
            fieldErrors: result.error.fieldErrors,
          }),
          options.env,
          configFlag,
        ),
      )
      exit(1)
      return
    }

    writeFailure(result, path)
  }
}

/** @internal Options for fetchImpl. */
declare namespace fetchImpl {
  type Options = {
    /** Command that served skill files show in place of the CLI name (`sync.command`). */
    command?: string | undefined
    /** CLI description. */
    description?: string | undefined
    /** CLI-level env schema. */
    envSchema?: z.ZodObject<any> | undefined
    /** Global options schema and alias map. */
    globals?: GlobalsDescriptor | undefined
    /** Group-level middleware collected during command resolution. */
    groupMiddlewares?: MiddlewareHandler[] | undefined
    mcpHandler?:
      | ((
          req: Request,
          commands: Map<string, CommandEntry>,
          mcpOptions?: {
            middlewares?: MiddlewareHandler[] | undefined
            env?: z.ZodObject<any> | undefined
            globals?: z.ZodObject<any> | undefined
            vars?: z.ZodObject<any> | undefined
          },
        ) => Promise<Response>)
      | undefined
    middlewares?: MiddlewareHandler[] | undefined
    /** CLI name. */
    name?: string | undefined
    rootCommand?: CommandDefinition<any, any, any> | undefined
    vars?: z.ZodObject<any> | undefined
    /** CLI version string. */
    version?: string | undefined
  }
}

/** @internal Creates a lazy MCP HTTP handler scoped to a CLI instance. */
function createMcpHttpHandler(
  name: string,
  version: string,
  options: createMcpHttpHandler.Options = {},
) {
  type McpOptions =
    | {
        middlewares?: MiddlewareHandler[] | undefined
        env?: z.ZodObject<any> | undefined
        globals?: z.ZodObject<any> | undefined
        vars?: z.ZodObject<any> | undefined
      }
    | undefined
  let session: ReturnType<typeof createServer> | undefined
  let modern: import('@modelcontextprotocol/server').McpHttpHandler | undefined

  function factory(
    mcp: typeof import('@modelcontextprotocol/server'),
    commands: Map<string, CommandEntry>,
    mcpOptions: McpOptions,
  ) {
    return () =>
      Mcp.createServer(mcp, name, version, commands, {
        apps: options.apps,
        env: mcpOptions?.env,
        globals: mcpOptions?.globals,
        cache: options.cache,
        instructions: options.instructions,
        middlewares: mcpOptions?.middlewares,
        prompts: options.prompts,
        request: (extra) => extra?.http?.req,
        resources: options.resources,
        resourceTemplates: options.resourceTemplates,
        title: options.title,
        tools: options.tools,
        vars: mcpOptions?.vars,
      })
  }

  async function createServer(
    commands: Map<string, CommandEntry>,
    mcpOptions: McpOptions,
    stateless: boolean,
  ) {
    const mcp = await import('@modelcontextprotocol/server')
    const server = factory(mcp, commands, mcpOptions)()
    const transport = new mcp.WebStandardStreamableHTTPServerTransport(
      stateless
        ? { enableJsonResponse: true }
        : {
            sessionIdGenerator: () => crypto.randomUUID(),
            enableJsonResponse: true,
          },
    )
    await server.connect(transport)
    return { server, transport }
  }

  return async (
    req: Request,
    commands: Map<string, CommandEntry>,
    mcpOptions?: McpOptions,
  ): Promise<Response> => {
    const stateless = options.stateless ?? true
    if (stateless && req.method !== 'POST')
      return new Response(null, { status: 405, headers: { Allow: 'POST' } })

    const abortReason = () =>
      req.signal.reason ?? new DOMException('This operation was aborted', 'AbortError')

    // 2026-07-28 requests carry their protocol version in `_meta`; each gets a fresh server.
    // 2025 requests keep the handshake-era transport below, sessionful or not.
    // Reading the body can wait on an unfinished upload, so cancellation settles it.
    if (req.signal.aborted) throw abortReason()
    let stopDetecting!: () => void
    const modernRequest = await Promise.race([
      isModernMcpRequest(req),
      new Promise<never>((_resolve, reject) => {
        const abort = () => reject(abortReason())
        req.signal.addEventListener('abort', abort, { once: true })
        stopDetecting = () => req.signal.removeEventListener('abort', abort)
      }),
    ]).finally(() => stopDetecting())
    if (modernRequest) {
      const mcp = await import('@modelcontextprotocol/server')
      modern ??= mcp.createMcpHandler(factory(mcp, commands, mcpOptions), { legacy: 'reject' })
      return modern.fetch(req)
    }

    if (!stateless) {
      session ??= createServer(commands, mcpOptions, false).catch((error) => {
        session = undefined
        throw error
      })
      return (await session).transport.handleRequest(req)
    }

    if (req.signal.aborted) throw abortReason()

    const { server, transport } = await createServer(commands, mcpOptions, true)
    let closing: Promise<void> | undefined
    const close = () => (closing ??= server.close())
    // Transport closure does not settle `handleRequest`; reject the public fetch separately.
    let rejectAbort!: (reason?: unknown) => void
    const aborted = new Promise<never>((_resolve, reject) => {
      rejectAbort = reject
    })
    let didAbort = false
    const abort = () => {
      if (didAbort) return
      didAbort = true
      rejectAbort(abortReason())
      void close()
    }
    req.signal.addEventListener('abort', abort, { once: true })
    // Catch aborts that happened during asynchronous server creation.
    if (req.signal.aborted) abort()
    try {
      if (req.signal.aborted) return await aborted
      return await Promise.race([transport.handleRequest(req), aborted])
    } finally {
      req.signal.removeEventListener('abort', abort)
      await close()
    }
  }
}

/** @internal Whether an MCP POST claims the 2026-07-28 revision: a JSON body with a `_meta` protocol version or a modern `MCP-Protocol-Version` header. Everything else keeps 2025 serving unchanged. */
async function isModernMcpRequest(req: Request) {
  let body: unknown
  try {
    body = JSON.parse(await req.clone().text())
  } catch {
    return false
  }
  const header = req.headers.get('mcp-protocol-version')
  if (header && header >= '2026-07-28') return true
  return (Array.isArray(body) ? body : [body]).some((message) => {
    const meta = message?.params?._meta
    return (
      typeof meta === 'object' && meta !== null && 'io.modelcontextprotocol/protocolVersion' in meta
    )
  })
}

declare namespace createMcpHttpHandler {
  type Options = Mcp.Features & {
    /** Cache hints for list and `server/discover` results. */
    cache?: Mcp.CacheHint | undefined
    /** Instructions describing how to use the server and its features. */
    instructions?: string | undefined
    /** Disable HTTP MCP session management. Defaults to `true`. */
    stateless?: boolean | undefined
    /** Human-readable MCP server title. */
    title?: string | undefined
    /** Filters which command tools are exposed to MCP clients. */
    tools?: Mcp.ToolFilter | undefined
  }
}

function isOpenapiRoute(segments: string[]) {
  if (segments.length === 1)
    return (
      segments[0] === 'openapi.json' ||
      segments[0] === 'openapi.yml' ||
      segments[0] === 'openapi.yaml'
    )
  return segments[0] === '.well-known' && segments[1] === 'openapi.json' && segments.length === 2
}

function generatedOpenapi(
  name: string,
  commands: Map<string, CommandEntry>,
  options: fetchImpl.Options,
) {
  const openapiCli = { name, description: options.description } as Cli
  toCommands.set(openapiCli, commands)
  if (options.rootCommand) toRootDefinition.set(openapiCli as unknown as Root, options.rootCommand)
  if (options.globals) toGlobals.set(openapiCli, options.globals)
  return Openapi.fromCli(openapiCli, {
    title: name,
    ...(options.version ? { version: options.version } : undefined),
    ...(options.description ? { description: options.description } : undefined),
  })
}

/** @internal Handles an HTTP request by resolving a command and returning a JSON Response. */
async function fetchImpl(
  name: string,
  commands: Map<string, CommandEntry>,
  req: Request,
  options: fetchImpl.Options = {},
): Promise<Response> {
  const start = performance.now()

  const url = new URL(req.url)
  const segments = url.pathname.split('/').filter(Boolean)

  // OpenAPI discovery: route /openapi.json, /openapi.yml, /openapi.yaml, and /.well-known/openapi.json
  if (req.method === 'GET' && isOpenapiRoute(segments)) {
    const spec = generatedOpenapi(name, commands, options)
    const yaml = segments[0] === 'openapi.yml' || segments[0] === 'openapi.yaml'
    return new Response(yaml ? (await Yaml.load()).stringify(spec) : JSON.stringify(spec), {
      status: 200,
      headers: {
        'content-type': yaml ? 'application/yaml' : 'application/json',
        'cache-control': 'public, max-age=300',
      },
    })
  }

  // MCP over HTTP: route /mcp to the MCP transport
  if (segments[0] === 'mcp' && segments.length === 1 && options.mcpHandler)
    return options.mcpHandler(req, commands, {
      middlewares: options.middlewares,
      env: options.envSchema,
      globals: options.globals?.schema,
      vars: options.vars,
    })

  // Agent Skills Discovery (RFC): v0.2.0 at /.well-known/agent-skills/, and the v0.1.0 index at
  // /.well-known/skills/ for clients that predate v0.2.0.
  if (
    segments[0] === '.well-known' &&
    (segments[1] === 'agent-skills' || segments[1] === 'skills') &&
    segments.length >= 3 &&
    req.method === 'GET'
  ) {
    // Pre-load yaml for the sync call paths below (`Skill.split`, frontmatter parsing).
    await Yaml.load()
    const groups = new Map<string, string>()
    const cmds = collectSkillCommands(commands, [], groups, options.rootCommand)
    const files = Skill.split(name, cmds, 1, groups, options.command)

    // GET /.well-known/{agent-skills,skills}/index.json
    if (segments[2] === 'index.json' && segments.length === 3) {
      const skills = files.map((f) => {
        const fmMatch = f.content.match(/^---\n([\s\S]*?)\n---/)
        const meta = fmMatch ? (Yaml.loadSync().parse(fmMatch[1]!) as Record<string, string>) : {}
        return { name: f.dir || name, description: meta.description ?? '', content: f.content }
      })
      const index = await (async () => {
        // v0.2.0: SKILL.md URLs with digests
        if (segments[1] === 'agent-skills') return Skill.discovery({ origin: url.origin, skills })
        // v0.1.0: file lists without digests
        return {
          skills: skills.map(({ name, description }) => ({
            name,
            description,
            files: ['SKILL.md'],
          })),
        }
      })()
      return new Response(JSON.stringify(index), {
        status: 200,
        headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=300' },
      })
    }

    // GET /.well-known/{agent-skills,skills}/{skill-name}/SKILL.md
    if (segments.length === 4 && segments[3] === 'SKILL.md') {
      const file = files.find((f) => (f.dir || name) === segments[2])
      if (file)
        return new Response(file.content, {
          status: 200,
          headers: { 'content-type': 'text/markdown', 'cache-control': 'public, max-age=300' },
        })
      return new Response('Not Found', { status: 404 })
    }

    return new Response('Not Found', { status: 404 })
  }

  // Parse options from search params (GET) or body (non-GET)
  let inputOptions: Record<string, unknown> = {}
  if (req.method === 'GET') for (const [key, value] of url.searchParams) inputOptions[key] = value
  else {
    try {
      const contentType = req.headers.get('content-type') ?? ''
      if (contentType.includes('application/json'))
        inputOptions = (await req.json()) as Record<string, unknown>
    } catch {}
  }

  function jsonResponse(body: unknown, status: number) {
    return new Response(Json.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  }

  // Resolve command from path segments
  if (segments.length === 0) {
    // Root path
    if (options.rootCommand)
      return executeCommand(name, options.rootCommand, [], inputOptions, req, start, options)
    return jsonResponse(
      {
        ok: false,
        error: { code: 'COMMAND_NOT_FOUND', message: 'No root command defined.' },
        meta: { command: '/', duration: `${Math.round(performance.now() - start)}ms` },
      },
      404,
    )
  }

  const resolved = resolveCommand(commands, segments)

  if ('error' in resolved) {
    const parent = resolved.path ? `${name} ${resolved.path}` : name
    const suggestion = suggest(resolved.error, resolved.commands.keys())
    const didYouMean = suggestion ? ` Did you mean '${suggestion}'?` : ''
    return jsonResponse(
      {
        ok: false,
        error: {
          code: 'COMMAND_NOT_FOUND',
          message: `'${resolved.error}' is not a command for '${parent}'.${didYouMean}`,
        },
        meta: { command: resolved.error, duration: `${Math.round(performance.now() - start)}ms` },
      },
      404,
    )
  }

  if ('help' in resolved)
    return jsonResponse(
      {
        ok: false,
        error: {
          code: 'COMMAND_NOT_FOUND',
          message: `'${resolved.path}' is a command group. Specify a subcommand.`,
        },
        meta: { command: resolved.path, duration: `${Math.round(performance.now() - start)}ms` },
      },
      404,
    )

  if ('fetchGateway' in resolved) return resolved.fetchGateway.fetch(req)

  const { command, path, rest } = resolved
  const groupMiddlewares = 'middlewares' in resolved ? resolved.middlewares : []
  return executeCommand(path, command, rest, inputOptions, req, start, {
    ...options,
    groupMiddlewares,
  })
}

/** @internal Executes a resolved command for the fetch handler and returns a JSON Response. */
async function executeCommand(
  path: string,
  command: CommandDefinition<any, any, any>,
  rest: string[],
  inputOptions: Record<string, unknown>,
  request: Request,
  start: number,
  options: fetchImpl.Options,
): Promise<Response> {
  function jsonResponse(body: unknown, status: number) {
    return new Response(Json.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  }

  const allMiddleware = [
    ...(options.middlewares ?? []),
    ...((options.groupMiddlewares as MiddlewareHandler[] | undefined) ?? []),
    ...((command.middleware as MiddlewareHandler[] | undefined) ?? []),
  ]

  let globals: Record<string, unknown> = {}
  let commandInputOptions = inputOptions
  if (options.globals) {
    const globalKeys = new Set(Object.keys(options.globals.schema.shape))
    const rawGlobals: Record<string, unknown> = {}
    commandInputOptions = {}
    for (const [key, value] of Object.entries(inputOptions)) {
      if (globalKeys.has(key)) rawGlobals[key] = value
      else commandInputOptions[key] = value
    }
    try {
      globals = options.globals.schema.parse(rawGlobals)
    } catch (error: any) {
      const issues: any[] = error?.issues ?? error?.error?.issues ?? []
      const message = issues.map((i: any) => i.message).join('; ') || 'Validation failed'
      return jsonResponse(
        {
          ok: false,
          error: { code: 'VALIDATION_ERROR', message },
          meta: { command: path, duration: `${Math.round(performance.now() - start)}ms` },
        },
        400,
      )
    }
  }

  const result = await Command.execute(command, {
    agent: true,
    argv: rest,
    env: options.envSchema,
    format: 'json',
    formatExplicit: true,
    globals,
    inputOptions: commandInputOptions,
    middlewares: allMiddleware,
    name: options.name ?? path,
    parseMode: 'split',
    path,
    request,
    vars: options.vars,
    version: options.version,
  })

  const duration = `${Math.round(performance.now() - start)}ms`

  // Streaming path — async generator → NDJSON response
  if ('stream' in result) {
    const iterator = result.stream
    const encoder = new TextEncoder()
    const meta = (cta?: FormattedCtaBlock | undefined) => ({
      command: path,
      duration: `${Math.round(performance.now() - start)}ms`,
      ...(cta ? { cta } : undefined),
    })
    const errorRecord = (failure: Command.execute.Failure) => ({
      type: 'error',
      ok: false,
      error: failure.error,
      meta: meta(formatCtaBlock(options.name ?? path, failure.cta)),
    })
    const stream = new ReadableStream({
      async cancel() {
        await iterator.return(undefined)
      },
      async pull(controller) {
        try {
          const { value, done } = await iterator.next()
          if (done) {
            if (isSentinel(value) && value[sentinel] === 'error') {
              const record = errorRecord(Command.failure(value))
              controller.enqueue(encoder.encode(Json.stringify(record) + '\n'))
              controller.close()
              return
            }
            const cta =
              isSentinel(value) && value[sentinel] === 'ok'
                ? formatCtaBlock(options.name ?? path, value.cta)
                : undefined
            controller.enqueue(
              encoder.encode(
                Json.stringify({
                  type: 'done',
                  ok: true,
                  meta: meta(cta),
                }) + '\n',
              ),
            )
            controller.close()
            return
          }

          if (isSentinel(value) && value[sentinel] === 'error') {
            const record = errorRecord(Command.failure(value))
            controller.enqueue(encoder.encode(Json.stringify(record) + '\n'))
            await iterator.return(undefined)
            controller.close()
            return
          }

          controller.enqueue(encoder.encode(Json.stringify({ type: 'chunk', data: value }) + '\n'))
        } catch (error) {
          const record = errorRecord(Command.fromError(error))
          controller.enqueue(encoder.encode(Json.stringify(record) + '\n'))
          controller.close()
        }
      },
    })
    return new Response(stream, {
      status: 200,
      headers: { 'content-type': 'application/x-ndjson' },
    })
  }

  if (!result.ok) {
    const cta = formatCtaBlock(options.name ?? path, result.cta as CtaBlock | undefined)
    return jsonResponse(
      {
        ok: false,
        error: result.error,
        meta: {
          command: path,
          duration,
          ...(cta ? { cta } : undefined),
        },
      },
      result.error.code === 'VALIDATION_ERROR' ? 400 : 500,
    )
  }

  const cta = formatCtaBlock(options.name ?? path, result.cta as CtaBlock | undefined)
  return jsonResponse(
    {
      ok: true,
      data: result.data,
      meta: {
        command: path,
        duration,
        ...(cta ? { cta } : undefined),
      },
    },
    200,
  )
}

/** @internal Formats a validation error for TTY with usage hint. */
function formatHumanValidationError(
  cli: string,
  path: string,
  command: CommandDefinition<any, any, any>,
  error: ValidationError,
  envSource?: Record<string, string | undefined>,
  configFlag?: string,
): string {
  const lines: string[] = []
  for (const fe of error.fieldErrors) {
    const line = (() => {
      const target = formatValidationTarget(command, fe.path)
      if (fe.missing) return `Error: missing required ${target.kind} ${target.label}`
      if (target.kind === 'environment variable')
        return `Error: invalid value for environment variable ${target.label}: ${fe.message}`
      return `Error: invalid value for ${target.label}: ${fe.message}`
    })()
    lines.push(line)
  }
  lines.push('See below for usage.')
  lines.push('')
  lines.push(
    Help.formatCommand(path === cli ? cli : `${cli} ${path}`, {
      alias: command.alias as Record<string, string> | undefined,
      configFlag,
      description: command.description,
      args: command.args,
      env: command.env,
      envSource,
      hint: command.hint,
      options: command.options,
      examples: formatExamples(command.examples),
      usage: command.usage,
    }),
  )
  return lines.join('\n')
}

/** @internal Formats a field path as an option flag, env name, or positional placeholder. */
function formatValidationTarget(command: CommandDefinition<any, any, any>, path: string) {
  const [head, ...tail] = path.split('.')
  if (!head) return { kind: 'argument', label: 'input' } as const
  if (command.options?.shape[head]) {
    const suffix = tail.length > 0 ? `.${tail.join('.')}` : ''
    return { kind: 'option', label: `--${toKebab(head)}${suffix}` } as const
  }
  if (command.env?.shape[head]) {
    const suffix = tail.length > 0 ? `.${tail.join('.')}` : ''
    return { kind: 'environment variable', label: `${head}${suffix}` } as const
  }
  return { kind: 'argument', label: `<${path}>` } as const
}

/** @internal Resolves a command from the tree by walking tokens until a leaf is found. */
function resolveCommand(
  commands: Map<string, CommandEntry>,
  tokens: string[],
):
  | {
      command: CommandDefinition<any, any, any>
      commands?: Map<string, CommandEntry> | undefined
      middlewares: MiddlewareHandler[]
      outputPolicy?: OutputPolicy | undefined
      path: string
      rest: string[]
    }
  | {
      fetchGateway: InternalFetchGateway
      middlewares: MiddlewareHandler[]
      outputPolicy?: OutputPolicy | undefined
      path: string
      rest: string[]
    }
  | {
      help: true
      path: string
      description?: string | undefined
      commands: Map<string, CommandEntry>
    }
  | { error: string; path: string; commands: Map<string, CommandEntry>; rest: string[] } {
  const [first, ...rest] = tokens

  if (!first || !commands.has(first)) return { error: first ?? '(none)', path: '', commands, rest }

  let entry = resolveAlias(commands, commands.get(first)!)
  const path = [first]
  let remaining = rest
  let inheritedOutputPolicy: OutputPolicy | undefined
  const collectedMiddlewares: MiddlewareHandler[] = []

  // Fetch gateway — all remaining tokens go to the fetch handler
  if (isFetchGateway(entry)) {
    const outputPolicy = entry.outputPolicy ?? inheritedOutputPolicy
    return {
      fetchGateway: entry,
      middlewares: collectedMiddlewares,
      path: path.join(' '),
      rest: remaining,
      ...(outputPolicy ? { outputPolicy } : undefined),
    }
  }

  while (isGroup(entry)) {
    if (entry.outputPolicy) inheritedOutputPolicy = entry.outputPolicy
    if (entry.middlewares) collectedMiddlewares.push(...entry.middlewares)
    const next = remaining[0]
    if (!next && entry.root) {
      const outputPolicy = entry.root.outputPolicy ?? inheritedOutputPolicy
      return {
        command: entry.root,
        commands: entry.commands,
        middlewares: collectedMiddlewares,
        path: path.join(' '),
        rest: remaining,
        ...(outputPolicy ? { outputPolicy } : undefined),
      }
    }
    if (!next)
      return {
        help: true,
        path: path.join(' '),
        description: entry.description,
        commands: entry.commands,
      }

    const rawChild = entry.commands.get(next)
    if (!rawChild) {
      if (entry.root && !suggest(next, entry.commands.keys())) {
        const outputPolicy = entry.root.outputPolicy ?? inheritedOutputPolicy
        return {
          command: entry.root,
          commands: entry.commands,
          middlewares: collectedMiddlewares,
          path: path.join(' '),
          rest: remaining,
          ...(outputPolicy ? { outputPolicy } : undefined),
        }
      }
      return {
        error: next,
        path: path.join(' '),
        commands: entry.commands,
        rest: remaining.slice(1),
      }
    }
    let child = resolveAlias(entry.commands, rawChild)

    path.push(next)
    remaining = remaining.slice(1)
    entry = child

    if (isFetchGateway(entry)) {
      const outputPolicy = entry.outputPolicy ?? inheritedOutputPolicy
      return {
        fetchGateway: entry,
        middlewares: collectedMiddlewares,
        path: path.join(' '),
        rest: remaining,
        ...(outputPolicy ? { outputPolicy } : undefined),
      }
    }
  }

  const outputPolicy = entry.outputPolicy ?? inheritedOutputPolicy
  return {
    command: entry,
    middlewares: collectedMiddlewares,
    path: path.join(' '),
    rest: remaining,
    ...(outputPolicy ? { outputPolicy } : undefined),
  }
}

/** @internal Options for serveImpl, extending public serve.Options with internal metadata. */
declare namespace serveImpl {
  type Options = serve.Options & {
    /** MCP resources, resource templates, and prompts registered on the CLI. */
    features?: Mcp.Features | undefined
    /** Loads one deferred command group by name, or every group when omitted. */
    load?: ((command?: string) => Promise<void> | undefined) | undefined
    /** Alternative binary names for this CLI. */
    aliases?: string[] | undefined
    config?:
      | {
          flag?: string | undefined
          files?: string[] | undefined
          loader?:
            | ((
                path: string | undefined,
              ) =>
                | Record<string, unknown>
                | undefined
                | Promise<Record<string, unknown> | undefined>)
            | undefined
        }
      | undefined
    description?: string | undefined
    /** CLI-level env schema. Parsed before middleware runs. */
    envSchema?: z.ZodObject<any> | undefined
    /** CLI-level default output format. */
    format?: Formatter.Format | undefined
    /** Global options schema and alias map. */
    globals?: GlobalsDescriptor | undefined
    /** Middleware handlers registered on the root CLI. */
    middlewares?: MiddlewareHandler[] | undefined
    /** CLI-level default output policy. */
    outputPolicy?: OutputPolicy | undefined
    /** Trusted npm package for generated commands. */
    package?: string | undefined
    mcp?:
      | {
          agents?: string[] | undefined
          cache?: Mcp.CacheHint | undefined
          command?: string | undefined
          instructions?: string | undefined
          name?: string | undefined
          stateless?: boolean | undefined
          title?: string | undefined
          tools?: Mcp.ToolFilter | undefined
        }
      | undefined
    /** Banner config, called before root help. */
    banner?:
      | (() => string | undefined | Promise<string | undefined>)
      | {
          render: () => string | undefined | Promise<string | undefined>
          mode?: 'all' | 'human' | 'agent' | undefined
        }
      | undefined
    /** Root command handler, invoked when no subcommand matches. */
    rootCommand?: CommandDefinition<any, any, any> | undefined
    /** Root fetch handler, invoked when no subcommand matches and no rootCommand is set. */
    rootFetch?: FetchHandler | undefined
    sync?:
      | false
      | {
          body?: string | undefined
          command?: string | undefined
          cwd?: string | undefined
          depth?: number | undefined
          include?: string[] | undefined
          suggestions?: string[] | undefined
        }
      | undefined
    update?: false | create.UpdateOptions | undefined
    /** Zod schema for middleware variables. */
    vars?: z.ZodObject<any> | undefined
    version?: string | undefined
  }
}

/** @internal Extracts built-in flags from argv. */
const validFormats = new Set(['toon', 'json', 'yaml', 'md', 'jsonl'] as const)

function extractBuiltinFlags(argv: string[], options: extractBuiltinFlags.Options = {}) {
  let fullOutput = false
  let llms = false
  let llmsFull = false
  let mcp = false
  let help = false
  let update = false
  let updateCheck = false
  let version = false
  let schema = false
  let format: Formatter.Format = 'toon'
  let formatExplicit = false
  let configPath: string | undefined
  let configDisabled = false
  let filterPaths: Filter.FilterPath[] | undefined
  let tokenLimit: number | undefined
  let tokenOffset: number | undefined
  let tokenCount = false
  const rest: string[] = []

  const cfgFlag = options.configFlag ? `--${options.configFlag}` : undefined
  const cfgFlagEq = options.configFlag ? `--${options.configFlag}=` : undefined
  const noCfgFlag = options.configFlag ? `--no-${options.configFlag}` : undefined

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!
    if (token === '--full-output') fullOutput = true
    else if (token === '--llms') llms = true
    else if (token === '--llms-full') llmsFull = true
    else if (token === '--mcp') mcp = true
    else if (token === '--help' || token === '-h') help = true
    else if (token === '--update' && options.update !== false) update = true
    else if (token === Update.checkFlag) updateCheck = true
    // A following value belongs to a command-local `--version` option.
    else if (token === '--version' && (argv[i + 1] === undefined || argv[i + 1]!.startsWith('-')))
      version = true
    else if (token === '--schema') schema = true
    else if (token === '--json') {
      format = 'json'
      formatExplicit = true
    } else if (token === '--format' && argv[i + 1]) {
      if (!validFormats.has(argv[i + 1]! as any))
        throw new ParseError({
          message: `Invalid format: "${argv[i + 1]}". Expected one of: ${[...validFormats].join(', ')}`,
        })
      format = argv[i + 1] as Formatter.Format
      formatExplicit = true
      i++
    } else if (cfgFlag && token === cfgFlag) {
      const value = argv[i + 1]
      if (value === undefined)
        throw new ParseError({ message: `Missing value for flag: ${cfgFlag}` })
      configPath = value
      configDisabled = false
      i++
    } else if (cfgFlagEq && token.startsWith(cfgFlagEq)) {
      const value = token.slice(cfgFlagEq.length)
      if (value.length === 0)
        throw new ParseError({ message: `Missing value for flag: ${cfgFlag}` })
      configPath = value
      configDisabled = false
    } else if (noCfgFlag && token === noCfgFlag) {
      configPath = undefined
      configDisabled = true
    } else if (token === '--filter-output' && argv[i + 1]) {
      // Parse up front so a malformed filter is reported before the command runs
      filterPaths = Filter.parse(argv[i + 1]!)
      i++
    } else if (token === '--token-limit' && argv[i + 1]) {
      const n = Number(argv[i + 1])
      if (!Number.isFinite(n) || n < 0 || argv[i + 1]!.trim() === '')
        throw new ParseError({ message: `Invalid value for --token-limit: "${argv[i + 1]}"` })
      tokenLimit = n
      i++
    } else if (token === '--token-offset' && argv[i + 1]) {
      const n = Number(argv[i + 1])
      if (!Number.isFinite(n) || n < 0 || argv[i + 1]!.trim() === '')
        throw new ParseError({ message: `Invalid value for --token-offset: "${argv[i + 1]}"` })
      tokenOffset = n
      i++
    } else if (token === '--token-count') tokenCount = true
    else rest.push(token)
  }

  return {
    fullOutput,
    format,
    formatExplicit,
    configPath,
    configDisabled,
    filterPaths,
    tokenLimit,
    tokenOffset,
    tokenCount,
    llms,
    llmsFull,
    mcp,
    help,
    update,
    updateCheck,
    version,
    schema,
    rest,
  }
}

declare namespace extractBuiltinFlags {
  type Options = {
    configFlag?: string | undefined
    /** Whether `--update` is a built-in flag. Defaults to `true`. */
    update?: boolean | undefined
  }
}

/** @internal Loads config-backed option defaults for the active command. */
async function loadCommandOptionDefaults(
  cli: string,
  path: string,
  options: loadCommandOptionDefaults.Options = {},
): Promise<Record<string, unknown> | undefined> {
  const parsed = await loadConfig(cli, options)
  return parsed && extractCommandSection(parsed, cli, path)
}

declare namespace loadCommandOptionDefaults {
  type Options = loadConfig.Options
}

/** @internal Loads the config tree, honoring `--config`, `--no-config`, and a custom loader. */
async function loadConfig(
  cli: string,
  options: loadConfig.Options = {},
): Promise<Record<string, unknown> | undefined> {
  if (options.configDisabled) return undefined

  const { loader } = options

  // Resolve the target file path
  let targetPath: string | undefined
  if (options.configPath) {
    targetPath = resolveConfigPath(options.configPath)
  } else {
    const searchPaths = options.files ?? [`${cli}.json`]
    targetPath = await findFirstExisting(searchPaths)
  }

  if (loader) {
    const result = await loader(targetPath)
    if (result === undefined) return undefined
    if (!isRecord(result))
      throw new ParseError({ message: 'Config loader must return a plain object or undefined' })
    return result
  }
  if (!targetPath) return undefined
  return readJsonConfig(targetPath, !!options.configPath)
}

declare namespace loadConfig {
  type Options = {
    configDisabled?: boolean | undefined
    configPath?: string | undefined
    files?: string[] | undefined
    loader?:
      | ((
          path: string | undefined,
        ) => Record<string, unknown> | undefined | Promise<Record<string, unknown> | undefined>)
      | undefined
  }
}

/** @internal Resolves a config file path, expanding `~` to home dir. */
function resolveConfigPath(filePath: string): string {
  if (filePath.startsWith('~/') || filePath === '~') {
    return path.join(os.homedir(), filePath.slice(1))
  }
  return path.resolve(process.cwd(), filePath)
}

/** @internal Returns the first readable file from a list of paths, or `undefined`. */
async function findFirstExisting(paths: string[]): Promise<string | undefined> {
  for (const p of paths) {
    const resolved = resolveConfigPath(p)
    try {
      await fs.access(resolved, fs.constants.R_OK)
      return resolved
    } catch {}
  }
  return undefined
}

/** @internal Reads and parses a JSON config file. */
async function readJsonConfig(
  targetPath: string,
  explicit: boolean,
): Promise<Record<string, unknown> | undefined> {
  let raw: string
  try {
    raw = await fs.readFile(targetPath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      if (explicit) throw new ParseError({ message: `Config file not found: ${targetPath}` })
      return undefined
    }
    throw error
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new ParseError({
      message: `Invalid JSON config file: ${targetPath}`,
      cause: error instanceof Error ? error : undefined,
    })
  }

  if (!isRecord(parsed))
    throw new ParseError({
      message: `Invalid config file: expected a top-level object in ${targetPath}`,
    })
  return parsed
}

/** @internal Walks the nested config tree to extract option defaults for a command path. */
function extractCommandSection(
  parsed: Record<string, unknown>,
  cli: string,
  path: string,
): Record<string, unknown> | undefined {
  const segments = path === cli ? [] : path.split(' ')
  let node: unknown = parsed
  for (const seg of segments) {
    if (!isRecord(node)) return undefined
    const commands = node.commands
    if (!isRecord(commands)) return undefined
    node = commands[seg]
    if (node === undefined) return undefined
  }
  if (!isRecord(node))
    throw new ParseError({
      message: `Invalid config section for '${path}': expected an object`,
    })

  const options = node.options
  if (options === undefined) return undefined
  if (!isRecord(options))
    throw new ParseError({
      message: `Invalid config 'options' for '${path}': expected an object`,
    })
  return Object.keys(options).length > 0 ? options : undefined
}

/** @internal Collects immediate child commands/groups for help output. */
function collectHelpCommands(
  commands: Map<string, CommandEntry>,
): { name: string; description?: string | undefined }[] {
  const result: { name: string; description?: string | undefined }[] = []
  for (const [name, entry] of commands) {
    if (isAlias(entry)) continue
    result.push({ name, description: entry.description })
  }
  return result.sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * @internal Finds the index of a builtin command token in the filtered argv. Returns -1 if not found.
 * A registered command or alias with the same name shadows the builtin.
 */
function builtinIdx(
  filtered: string[],
  cliName: string,
  commands: Map<string, CommandEntry>,
  builtin: string,
): number {
  const matches = (token: string | undefined) =>
    token !== undefined && !commands.has(token) && findBuiltin(token)?.name === builtin
  // e.g. `skills add` or `skill add`
  if (matches(filtered[0])) return 0
  // e.g. `my-cli skills add`
  if (filtered[0] === cliName && matches(filtered[1])) return 1
  // not a match
  return -1
}

/** @internal Formats group-level help for a built-in command (e.g. `cli skills`). */
function formatBuiltinHelp(cli: string, builtin: (typeof builtinCommands)[number]): string {
  return Help.formatRoot(`${cli} ${builtin.name}`, {
    aliases: builtin.aliases,
    description: builtin.description,
    commands: builtin.subcommands?.map((s) => ({ name: s.name, description: s.description })),
  })
}

/** @internal Formats subcommand-level help for a built-in command (e.g. `cli skills add --help`). */
function formatBuiltinSubcommandHelp(
  cli: string,
  builtin: (typeof builtinCommands)[number],
  subName: string,
): string {
  const sub = findBuiltinSubcommand(builtin, subName)
  return Help.formatCommand(`${cli} ${builtin.name} ${subName}`, {
    alias: sub?.alias,
    aliases: sub?.aliases,
    description: sub?.description,
    hideGlobalOptions: true,
    options: sub?.options,
  })
}

type McpDoctorResult = {
  ok: boolean
  toolCount: number
  tools: { name: string; description?: string | undefined }[]
  warnings: string[]
  errors: { code: string; message: string }[]
}

async function runMcpDoctor(
  name: string,
  commands: Map<string, CommandEntry>,
  options: serveImpl.Options,
): Promise<McpDoctorResult> {
  const warnings: string[] = []
  const errors: McpDoctorResult['errors'] = []
  const input = new PassThrough()
  const output = new PassThrough()
  const chunks: string[] = []
  output.on('data', (chunk) => chunks.push(chunk.toString()))

  let serveError: unknown
  const done = Mcp.serve(options.mcp?.name ?? name, options.version ?? '0.0.0', commands, {
    input,
    output,
    middlewares: options.middlewares,
    env: options.envSchema,
    globals: options.globals?.schema,
    vars: options.vars,
    version: options.version,
    ...(options.mcp?.instructions ? { instructions: options.mcp.instructions } : undefined),
    ...options.features,
    ...(options.mcp?.title ? { title: options.mcp.title } : undefined),
    tools: { ...options.mcp?.tools, discovery: 'direct' },
  }).catch((error) => {
    serveError = error
  })
  let serveFinished = false
  void done.finally(() => {
    serveFinished = true
  })

  input.write(
    `${Json.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'incur-doctor', version: '1.0.0' },
      },
    })}\n`,
  )
  input.write(`${Json.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`)
  await waitForMcpDoctorResponses(chunks, () => serveFinished)
  input.end()
  await done

  if (serveError)
    return {
      ok: false,
      toolCount: 0,
      tools: [],
      warnings,
      errors: [{ code: 'MCP_SERVER_FAILED', message: errorMessage(serveError) }],
    }

  let responses: Record<string, unknown>[]
  try {
    responses = parseMcpDoctorResponses(chunks)
  } catch (error) {
    return {
      ok: false,
      toolCount: 0,
      tools: [],
      warnings,
      errors: [{ code: 'MCP_RESPONSE_PARSE_FAILED', message: errorMessage(error) }],
    }
  }

  const initialize = responses.find((response) => response.id === 1)
  if (!initialize)
    errors.push({ code: 'MCP_INITIALIZE_MISSING', message: 'Missing initialize response.' })
  else if (initialize.error)
    errors.push({ code: 'MCP_INITIALIZE_FAILED', message: mcpErrorMessage(initialize.error) })

  const toolsList = responses.find((response) => response.id === 2)
  let tools: McpDoctorResult['tools'] = []
  if (!toolsList)
    errors.push({ code: 'MCP_TOOLS_LIST_MISSING', message: 'Missing tools/list response.' })
  else if (toolsList.error)
    errors.push({ code: 'MCP_TOOLS_LIST_FAILED', message: mcpErrorMessage(toolsList.error) })
  else if (!isRecord(toolsList.result) || !Array.isArray(toolsList.result.tools))
    errors.push({
      code: 'MCP_TOOLS_LIST_INVALID',
      message: 'tools/list did not return a tools array.',
    })
  else
    tools = toolsList.result.tools
      .filter(isRecord)
      .map((tool) => ({
        name: typeof tool.name === 'string' ? tool.name : '',
        ...(typeof tool.description === 'string' ? { description: tool.description } : undefined),
      }))
      .filter((tool) => tool.name)

  if (errors.length === 0 && tools.length === 0) warnings.push('No MCP tools exposed.')

  return {
    ok: errors.length === 0,
    toolCount: tools.length,
    tools,
    warnings,
    errors,
  }
}

async function waitForMcpDoctorResponses(chunks: string[], finished: () => boolean) {
  const started = Date.now()
  while (!finished() && (chunks.join('').match(/\n/g)?.length ?? 0) < 2) {
    if (Date.now() - started >= 1_000) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function parseMcpDoctorResponses(chunks: string[]): Record<string, unknown>[] {
  const responses: Record<string, unknown>[] = []
  for (const line of chunks.join('').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const parsed = JSON.parse(trimmed)
    if (!isRecord(parsed)) throw new Error('Expected JSON-RPC response object.')
    responses.push(parsed)
  }
  return responses
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function mcpErrorMessage(error: unknown): string {
  if (isRecord(error) && typeof error.message === 'string') return error.message
  return Json.stringify(error)
}

/** @internal Formats help text for a fetch gateway command. */
function formatFetchHelp(name: string, description?: string): string {
  const lines: string[] = []
  if (description) lines.push(`${name} — ${description}`)
  else lines.push(name)
  lines.push('')
  lines.push(`Usage: ${name} <path> [options]`)
  lines.push('')
  lines.push('Path segments are joined into the request URL path.')
  lines.push('')
  lines.push('Options:')
  lines.push('  -X, --method <METHOD>     HTTP method (default: GET, POST if body present)')
  lines.push('  -H, --header "Key: Val"   Set a request header (repeatable)')
  lines.push('  -d, --data <json>          Request body (implies POST)')
  lines.push('      --body <json>          Request body (implies POST)')
  lines.push('  --<key> <value>            Query string parameter')
  return lines.join('\n')
}

/** Shape of the commands map accumulated through `.command()` chains. */
export type CommandsMap = Record<
  string,
  { args: Record<string, unknown>; options: Record<string, unknown> }
>

/** @internal Entry stored in a command map — either a leaf definition, a group, or a fetch gateway. */
type CommandEntry =
  | CommandDefinition<any, any, any>
  | InternalGroup
  | InternalFetchGateway
  | InternalAlias

/** Controls when output data is displayed. `'all'` displays to both humans and agents. `'agent-only'` suppresses data output in human/TTY mode. */
export type OutputPolicy = 'agent-only' | 'all'

/** A standard Fetch API handler. */
export type FetchHandler = Fetch.Handler

/** Fetch handler or hosted source used by fetch-backed commands. */
export type FetchSource = Fetch.Source

/** @internal A command group's internal storage. */
type InternalGroup = {
  _group: true
  description?: string | undefined
  mcp?: false | undefined
  middlewares?: MiddlewareHandler[] | undefined
  outputPolicy?: OutputPolicy | undefined
  root?: CommandDefinition<any, any, any> | undefined
  commands: Map<string, CommandEntry>
}

type FsCommandsRoot = {
  directory: string
  exclude?: string | undefined
}

async function resolveFsCommandsRoot(directory: URL | undefined): Promise<FsCommandsRoot> {
  if (directory) return { directory: fileURLToPath(directory) }
  const entry = process.argv[1]
  if (!entry)
    throw new Error(
      'Could not infer the filesystem command directory without an executed entrypoint. Pass a directory URL to `fs()`.',
    )
  const resolved = path.resolve(entry)
  try {
    const real = await fs.realpath(resolved)
    return { directory: path.dirname(real), exclude: real }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return { directory: path.dirname(resolved), exclude: resolved }
  }
}

async function loadFsCommandRoutes(root: FsCommandsRoot): Promise<FsCommands.LoadedRoute[]> {
  const routes = await FsCommands.discover(root.directory, { exclude: root.exclude })
  return Promise.all(
    routes.map(async (route) => ({
      ...route,
      command: ((await import(pathToFileURL(route.file).href)) as { default?: unknown }).default,
    })),
  )
}

function isFileCommand(value: unknown): value is CommandDefinition<any, any, any> {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<symbol, unknown>)[fileCommandSymbol] === true
  )
}

function mountFsCommand(
  commands: Map<string, CommandEntry>,
  segments: string[],
  command: CommandDefinition<any, any, any>,
  source: string,
  globals: GlobalsDescriptor | undefined,
): void {
  let scope = commands
  for (const [index, segment] of segments.entries()) {
    const final = index === segments.length - 1
    const existing = scope.get(segment)
    if (final) {
      if (!existing) scope.set(segment, command)
      else if (isGroup(existing) && !existing.root) {
        existing.root = command
        existing.description ??= command.description
      } else throw fsCommandCollision(segments, source)

      assertNoGlobalOptionConflicts(segments.join(' '), command, globals)
      for (const alias of command.aliases ?? []) {
        if (scope.has(alias)) throw fsCommandCollision([...segments.slice(0, -1), alias], source)
        scope.set(alias, { _alias: true, target: segment })
      }
      return
    }

    if (!existing) {
      const group: InternalGroup = { _group: true, commands: new Map() }
      scope.set(segment, group)
      scope = group.commands
      continue
    }
    if (isAlias(existing) || isFetchGateway(existing)) throw fsCommandCollision(segments, source)
    if (isGroup(existing)) {
      scope = existing.commands
      continue
    }

    const group: InternalGroup = {
      _group: true,
      commands: new Map(),
      description: existing.description,
      root: existing,
    }
    scope.set(segment, group)
    scope = group.commands
  }
}

function fsCommandCollision(segments: string[], source: string): Error {
  return new Error(
    `Filesystem command '${segments.join(' ')}' from '${source}' conflicts with an existing command or alias.`,
  )
}

/** @internal A fetch gateway entry. */
type InternalFetchGateway = {
  _fetch: true
  basePath?: string | undefined
  description?: string | undefined
  fetch: FetchHandler
  outputPolicy?: OutputPolicy | undefined
}

function isFetchSource(value: unknown): value is FetchSource {
  if (typeof value === 'function') return true
  if (typeof value !== 'object' || value === null) return false

  const source = value as { fetch?: unknown; url?: unknown }
  return typeof source.fetch === 'function' && source.url instanceof URL
}

function isMcpSourceDefinition(value: unknown): value is {
  description?: string | undefined
  mcp: McpSource.Source
  outputPolicy?: OutputPolicy | undefined
} {
  if (typeof value !== 'object' || value === null || !('mcp' in value)) return false
  const source = (value as { mcp?: unknown }).mcp
  if (typeof source === 'string' || source instanceof URL) return true
  return typeof source === 'object' && source !== null && 'url' in source
}

function resolveFetch(source: FetchSource): FetchHandler {
  if (typeof source === 'function') return source
  return source.fetch
}

function fetchBaseUrl(source: FetchSource) {
  return typeof source === 'function' ? undefined : source.url
}

/** @internal Type guard for command groups. */
function isGroup(entry: CommandEntry): entry is InternalGroup {
  return '_group' in entry
}

/** @internal Type guard for fetch gateways. */
function isFetchGateway(entry: CommandEntry): entry is InternalFetchGateway {
  return '_fetch' in entry
}

/** @internal An alias entry that points to another command by name. */
type InternalAlias = {
  _alias: true
  /** The canonical command name this alias resolves to. */
  target: string
}

/** @internal Type guard for alias entries. */
function isAlias(entry: CommandEntry): entry is InternalAlias {
  return '_alias' in entry
}

/** @internal Follows an alias entry to its canonical target. Returns the entry unchanged if not an alias. */
function resolveAlias(
  commands: Map<string, CommandEntry>,
  entry: CommandEntry,
): Exclude<CommandEntry, InternalAlias> {
  if (isAlias(entry)) return commands.get(entry.target)! as Exclude<CommandEntry, InternalAlias>
  return entry
}

/** @internal Validates command options against CLI-level global options. */
function assertNoGlobalOptionConflicts(
  path: string,
  entry: CommandEntry,
  globals: GlobalsDescriptor | undefined,
) {
  if (!globals || isFetchGateway(entry) || isAlias(entry)) return
  if (isGroup(entry)) {
    if (entry.root) assertNoGlobalOptionConflicts(path, entry.root, globals)
    for (const [name, child] of entry.commands)
      assertNoGlobalOptionConflicts(`${path} ${name}`, child, globals)
    return
  }

  if (entry.options) {
    const globalKeys = Object.keys(globals.schema.shape)
    const optionKeys = Object.keys(entry.options.shape)
    for (const key of optionKeys) {
      if (globalKeys.includes(key))
        throw new Error(
          `Command '${path}' option '${key}' conflicts with a global option. Choose a different name.`,
        )
    }
  }

  if (globals.alias && entry.alias) {
    const globalAliasValues = new Set(Object.values(globals.alias))
    for (const [name, short] of Object.entries(entry.alias)) {
      if (short && globalAliasValues.has(short))
        throw new Error(
          `Command '${path}' alias '-${short}' for '${name}' conflicts with a global alias. Choose a different alias.`,
        )
    }
  }
}

/** Maps CLI instances to their MCP Apps, which mounting carries to the parent for linked commands. */
const toApps = new WeakMap<Cli, Mcp.App[]>()

/** @internal Maps CLI instances to their command maps. */
export const toCommands = new WeakMap<Cli, Map<string, CommandEntry>>()

/** @internal Maps CLI instances to asynchronous command registrations. */
export const toPending = new WeakMap<Cli, Promise<void>[]>()

/** @internal Maps CLI instances to command groups that load on first use. */
export const toLazy = new WeakMap<Cli, Map<string, () => Promise<void>>>()

/** @internal Maps CLI instances to their middleware arrays. */
const toMiddlewares = new WeakMap<Cli, MiddlewareHandler[]>()

/** @internal Maps root CLI instances to their command definitions. */
export const toRootDefinition = new WeakMap<Root, CommandDefinition<any, any, any>>()

/** @internal Maps CLI instances to their root options schema. */
export const toRootOptions = new WeakMap<Cli, z.ZodObject<any>>()

/** @internal Maps CLI instances to whether config file loading is enabled. */
export const toConfigEnabled = new WeakMap<Cli, boolean>()

/** @internal Maps CLI instances to their output policy. */
const toOutputPolicy = new WeakMap<Cli, OutputPolicy>()

/** @internal Maps CLI instances to whether they are hidden from MCP clients when mounted. */
const toMcpDisabled = new WeakMap<Cli, boolean>()

/** Descriptor for a CLI's custom global options schema and aliases. */
export type GlobalsDescriptor = {
  schema: z.ZodObject<any>
  alias?: Record<string, string> | undefined
}

/** @internal Maps CLI instances to their globals schema and alias map. */
export const toGlobals = new WeakMap<Cli, GlobalsDescriptor>()

/** @internal Maps root CLI instances to their command aliases. */
const toRootAliases = new WeakMap<Root, string[]>()

/** @internal Sentinel symbol for `ok()` and `error()` return values. */
const sentinel = Symbol.for('incur.sentinel')

/** @internal A tagged ok result returned by the `ok` context helper. */
type OkResult = {
  [sentinel]: 'ok'
  data: unknown
  cta?: CtaBlock | undefined
}

/** @internal A tagged error result returned by the `error` context helper. */
type ErrorResult = Command.ErrorOptions & { [sentinel]: 'error' }

/** @internal A CTA block with a description and list of suggested commands. */
type CtaBlock<commands extends CommandsMap = Commands> = {
  /** Commands to suggest. */
  commands: Cta<commands>[]
  /** Human-readable label. Defaults to `"Suggested command:"` or `"Suggested commands:"` based on count. */
  description?: string | undefined
}

/** @internal Formats an error for human-readable TTY output. */
function formatHumanError(error: {
  code: string
  message: string
  hint?: string | undefined
  fieldErrors?: FieldError[] | undefined
}): string {
  const prefix =
    error.code === 'UNKNOWN' || error.code === 'COMMAND_NOT_FOUND'
      ? 'Error'
      : `Error (${error.code})`
  let out = `${prefix}: ${error.message}`
  if (error.fieldErrors) for (const fe of error.fieldErrors) out += `\n  ${fe.path}: ${fe.message}`
  if (error.hint) out += `\nHint: ${error.hint}`
  return out
}

/** @internal Formats a CTA block for human-readable TTY output. */
function formatHumanCta(cta: FormattedCtaBlock): string {
  const lines: string[] = ['', cta.description]
  const maxLen = Math.max(...cta.commands.map((c) => c.command.length))
  for (const c of cta.commands) {
    const desc = c.description ? `  ${''.padEnd(maxLen - c.command.length)}# ${c.description}` : ''
    lines.push(`  ${c.command}${desc}`)
  }
  return lines.join('\n')
}

/** @internal Merges framework-generated CTA blocks while preserving the first description. */
function mergeFormattedCtas(
  ...blocks: (FormattedCtaBlock | undefined)[]
): FormattedCtaBlock | undefined {
  const defined = blocks.filter((block): block is FormattedCtaBlock => block !== undefined)
  if (defined.length === 0) return undefined
  return {
    description: defined[0]!.description,
    commands: defined.flatMap((block) => block.commands),
  }
}

/** @internal Type guard for sentinel results. */
function hasRequiredArgs(args: z.ZodObject<z.ZodRawShape>): boolean {
  return Object.values(args.shape).some((field) => field._zod.optout !== 'optional')
}

function isSentinel(value: unknown): value is OkResult | ErrorResult {
  return typeof value === 'object' && value !== null && sentinel in value
}

/** @internal Handles streaming output from an async generator `run` handler. */
async function handleStreaming(
  generator: AsyncGenerator<unknown, unknown, unknown>,
  ctx: {
    name: string
    path: string
    start: number
    format: Formatter.Format
    formatExplicit: boolean
    human: boolean
    renderOutput: boolean
    fullOutput: boolean
    truncate: (s: string) => { text: string; truncated: boolean; nextOffset?: number | undefined }
    write: (output: Output) => void
    writeln: (s: string) => void
    exit: (code: number) => void
  },
) {
  // Incremental: no explicit format (default toon), or explicit jsonl
  // Buffered: explicit json/yaml/toon/md
  const useJsonl = ctx.format === 'jsonl'
  const incremental = useJsonl || (!ctx.formatExplicit && ctx.format === 'toon')

  // Renders a yielded or returned `error()`, or a thrown error converted to one, then exits.
  const fail = (failure: Command.execute.Failure) => {
    const cta = formatCtaBlock(ctx.name, failure.cta)
    if (useJsonl)
      ctx.writeln(
        JSON.stringify({
          type: 'error',
          ok: false,
          error: failure.error,
          ...(cta ? { meta: { cta } } : undefined),
        }),
      )
    else if (incremental) {
      ctx.writeln(formatHumanError(failure.error))
      if (cta) ctx.writeln(formatHumanCta(cta))
    } else
      ctx.write({
        ok: false,
        error: failure.error,
        meta: {
          command: ctx.path,
          duration: `${Math.round(performance.now() - ctx.start)}ms`,
          ...(cta ? { cta } : undefined),
        },
      })
    ctx.exit(failure.exitCode ?? 1)
  }

  if (incremental) {
    // Incremental output: write each chunk as it arrives
    try {
      let returnValue: unknown
      while (true) {
        const { value, done } = await generator.next()
        if (done) {
          returnValue = value
          break
        }
        if (isSentinel(value) && value[sentinel] === 'error') return fail(Command.failure(value))
        if (useJsonl) ctx.writeln(Json.stringify({ type: 'chunk', data: value }))
        else if (ctx.renderOutput)
          ctx.writeln(ctx.truncate(Formatter.format(value, ctx.format)).text)
      }

      // Handle return value — error() or ok() sentinel
      if (isSentinel(returnValue) && returnValue[sentinel] === 'error')
        return fail(Command.failure(returnValue))

      const cta =
        isSentinel(returnValue) && returnValue[sentinel] === 'ok'
          ? formatCtaBlock(ctx.name, (returnValue as OkResult).cta)
          : undefined

      if (useJsonl)
        ctx.writeln(
          JSON.stringify({
            type: 'done',
            ok: true,
            meta: {
              command: ctx.path,
              duration: `${Math.round(performance.now() - ctx.start)}ms`,
              ...(cta ? { cta } : undefined),
            },
          }),
        )
      else if (cta) ctx.writeln(formatHumanCta(cta))
    } catch (error) {
      fail(Command.fromError(error))
    }
  } else {
    // Buffered output: collect all chunks, write as single value
    const chunks: unknown[] = []
    try {
      let returnValue: unknown
      while (true) {
        const { value, done } = await generator.next()
        if (done) {
          returnValue = value
          break
        }
        if (isSentinel(value) && value[sentinel] === 'error') return fail(Command.failure(value))
        chunks.push(value)
      }

      if (isSentinel(returnValue) && returnValue[sentinel] === 'error')
        return fail(Command.failure(returnValue))

      const cta =
        isSentinel(returnValue) && returnValue[sentinel] === 'ok'
          ? formatCtaBlock(ctx.name, (returnValue as OkResult).cta)
          : undefined

      ctx.write({
        ok: true,
        data: chunks,
        meta: {
          command: ctx.path,
          duration: `${Math.round(performance.now() - ctx.start)}ms`,
          ...(cta ? { cta } : undefined),
        },
      })
    } catch (error) {
      fail(Command.fromError(error))
    }
  }
}

/** @internal Builds the `--llms` index manifest (name + description only) from the command tree. */
function buildIndexManifest(
  commands: Map<string, CommandEntry>,
  prefix: string[] = [],
  globalsSchema?: z.ZodObject<any>,
  root?: SkillCommandSource | undefined,
) {
  const entries = collectIndexCommands(commands, prefix)
  if (root && prefix.length > 0)
    entries.push({
      name: prefix.join(' '),
      ...(root.description ? { description: root.description } : undefined),
    })
  return {
    version: 'incur.v1',
    commands: entries.sort((a, b) => a.name.localeCompare(b.name)),
    ...(globalsSchema ? { globals: Schema.toJsonSchema(globalsSchema) } : undefined),
  }
}

/** @internal Recursively collects leaf commands with name + description only. */
function collectIndexCommands(
  commands: Map<string, CommandEntry>,
  prefix: string[],
): { name: string; description?: string | undefined }[] {
  const result: { name: string; description?: string | undefined }[] = []
  for (const [name, entry] of commands) {
    if (isAlias(entry)) continue
    const path = [...prefix, name]
    if (isGroup(entry)) {
      if (entry.root) {
        const cmd: (typeof result)[number] = { name: path.join(' ') }
        if (entry.root.description) cmd.description = entry.root.description
        result.push(cmd)
      }
      result.push(...collectIndexCommands(entry.commands, path))
    } else {
      const cmd: (typeof result)[number] = { name: path.join(' ') }
      if (isFetchGateway(entry)) {
        if (entry.description) cmd.description = entry.description
      } else if (entry.description) cmd.description = entry.description
      result.push(cmd)
    }
  }
  return result
}

/** @internal Builds the `--llms` manifest from the command tree. */
function buildManifest(
  commands: Map<string, CommandEntry>,
  prefix: string[] = [],
  globalsSchema?: z.ZodObject<any>,
  root?: CommandDefinition<any, any, any> | undefined,
) {
  const entries = collectCommands(commands, prefix)
  if (root && prefix.length > 0) entries.push(commandManifestEntry(prefix, root))
  return {
    version: 'incur.v1',
    commands: entries.sort((a, b) => a.name.localeCompare(b.name)),
    ...(globalsSchema ? { globals: Schema.toJsonSchema(globalsSchema) } : undefined),
  }
}

/** @internal Recursively collects leaf commands with their full paths. */
function collectCommands(
  commands: Map<string, CommandEntry>,
  prefix: string[],
): {
  name: string
  description?: string | undefined
  schema?: Record<string, unknown> | undefined
  examples?: { command: string; description?: string | undefined }[] | undefined
}[] {
  const result: ReturnType<typeof collectCommands> = []
  for (const [name, entry] of commands) {
    if (isAlias(entry)) continue
    const path = [...prefix, name]
    if (isFetchGateway(entry)) {
      const cmd: (typeof result)[number] = { name: path.join(' ') }
      if (entry.description) cmd.description = entry.description
      result.push(cmd)
    } else if (isGroup(entry)) {
      if (entry.root) result.push(commandManifestEntry(path, entry.root))
      result.push(...collectCommands(entry.commands, path))
    } else {
      result.push(commandManifestEntry(path, entry))
    }
  }
  return result
}

function commandManifestEntry(
  path: string[],
  entry: CommandDefinition<any, any, any>,
): ReturnType<typeof collectCommands>[number] {
  const cmd: ReturnType<typeof collectCommands>[number] = { name: path.join(' ') }
  if (entry.description) cmd.description = entry.description

  const inputSchema = buildInputSchema(entry.args, entry.env, entry.options)
  const outputSchema = entry.output ? Schema.toJsonSchema(entry.output) : undefined
  if (inputSchema || outputSchema) {
    cmd.schema = {}
    if (inputSchema?.args) cmd.schema.args = inputSchema.args
    if (inputSchema?.env) cmd.schema.env = inputSchema.env
    if (inputSchema?.options) cmd.schema.options = inputSchema.options
    if (outputSchema) cmd.schema.output = outputSchema
  }

  const examples = formatExamples(entry.examples)
  if (examples) {
    const cmdName = path.join(' ')
    cmd.examples = examples.map((example) => ({
      ...example,
      command: example.command ? `${cmdName} ${example.command}` : cmdName,
    }))
  }
  return cmd
}

/** @internal Recursively collects leaf commands as `Skill.CommandInfo` for `--llms --format md`. */
export function collectSkillCommands(
  commands: Map<string, CommandEntry>,
  prefix: string[],
  groups: Map<string, string>,
  rootCommand?: SkillCommandSource | undefined,
): Skill.CommandInfo[] {
  const result: Skill.CommandInfo[] = []
  if (rootCommand) {
    const cmd: Skill.CommandInfo = {}
    if (rootCommand.description) cmd.description = rootCommand.description
    if (rootCommand.args) cmd.args = rootCommand.args
    if (rootCommand.env) cmd.env = rootCommand.env
    if (rootCommand.hint) cmd.hint = rootCommand.hint
    if (isDestructive(rootCommand)) cmd.hint = appendDestructiveHint(cmd.hint)
    if (rootCommand.options) cmd.options = rootCommand.options
    if (rootCommand.output) cmd.output = rootCommand.output
    const examples = formatExamples(rootCommand.examples)
    if (examples) cmd.examples = examples
    result.push(cmd)
  }
  for (const [name, entry] of commands) {
    if (isAlias(entry)) continue
    const path = [...prefix, name]
    if (isFetchGateway(entry)) {
      const cmd: Skill.CommandInfo = { name: path.join(' ') }
      if (entry.description) cmd.description = entry.description
      cmd.hint = 'Fetch gateway. Pass path segments and curl-style flags (-X, -H, -d, --key value).'
      result.push(cmd)
    } else if (isGroup(entry)) {
      if (entry.description) groups.set(path.join(' '), entry.description)
      if (entry.root) result.push(skillCommandEntry(path, entry.root))
      result.push(...collectSkillCommands(entry.commands, path, groups))
    } else {
      result.push(skillCommandEntry(path, entry))
    }
  }
  return result.sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''))
}

function skillCommandEntry(path: string[], entry: SkillCommandSource): Skill.CommandInfo {
  const cmd: Skill.CommandInfo = { name: path.join(' ') }
  if (entry.description) cmd.description = entry.description
  if (entry.args) cmd.args = entry.args
  if (entry.env) cmd.env = entry.env
  if (entry.hint) cmd.hint = entry.hint
  if (isDestructive(entry)) cmd.hint = appendDestructiveHint(cmd.hint)
  if (entry.options) cmd.options = entry.options
  if (entry.output) cmd.output = entry.output
  const examples = formatExamples(entry.examples)
  if (examples) {
    const name = path.join(' ')
    cmd.examples = examples.map((example) => ({
      ...example,
      command: example.command ? `${name} ${example.command}` : name,
    }))
  }
  return cmd
}

type SkillCommandSource = Pick<
  CommandDefinition<any, any, any, any, any, any>,
  | 'args'
  | 'description'
  | 'destructive'
  | 'env'
  | 'examples'
  | 'hint'
  | 'mcp'
  | 'options'
  | 'output'
>

function isDestructive(command: SkillCommandSource): boolean {
  return (
    command.destructive === true ||
    (command.mcp !== false && command.mcp?.annotations?.destructiveHint === true)
  )
}

function appendDestructiveHint(hint: string | undefined): string {
  if (!hint) return destructiveCommandHint
  if (hint.includes(destructiveCommandHint)) return hint
  return `${hint} ${destructiveCommandHint}`
}

/** @internal Formats examples into `{ command, description }` objects. `command` is the args/options suffix only. */
export function formatExamples(
  examples: Example<any, any>[] | undefined,
): { command: string; description?: string }[] | undefined {
  if (!examples || examples.length === 0) return undefined
  return examples.map((ex) => {
    const parts: string[] = []
    if (ex.args) for (const value of Object.values(ex.args)) parts.push(String(value))
    if (ex.options)
      for (const [key, value] of Object.entries(ex.options)) parts.push(`--${key} ${value}`)
    const result: { command: string; description?: string } = { command: parts.join(' ') }
    if (ex.description) result.description = ex.description
    return result
  })
}

/** @internal Parses YAML frontmatter from generated skill Markdown. */
export function parseSkillFrontmatter(content: string): {
  description?: string | undefined
  name?: string | undefined
} {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!match) return {}
  const meta = Yaml.loadSync().parse(match[1]!)
  if (!meta || typeof meta !== 'object') return {}
  return meta as { description?: string | undefined; name?: string | undefined }
}

/** @internal Builds separate args, env, and options JSON Schemas. */
function buildInputSchema(
  args: z.ZodObject<any> | undefined,
  env: z.ZodObject<any> | undefined,
  options: z.ZodObject<any> | undefined,
):
  | {
      args?: Record<string, unknown> | undefined
      env?: Record<string, unknown> | undefined
      options?: Record<string, unknown> | undefined
    }
  | undefined {
  if (!args && !env && !options) return undefined
  const result: {
    args?: Record<string, unknown> | undefined
    env?: Record<string, unknown> | undefined
    options?: Record<string, unknown> | undefined
  } = {}
  if (args) result.args = Schema.toJsonSchema(args)
  if (env) result.env = Schema.toJsonSchema(env)
  if (options) result.options = Schema.toJsonSchema(options)
  return result
}

/** @internal A usage example for a command, typed against its args and options schemas. */
type Example<
  args extends z.ZodObject<any> | undefined,
  options extends z.ZodObject<any> | undefined,
> = {
  /** Positional arguments for this example. */
  args?: args extends z.ZodObject<any> ? Partial<z.output<args>> | undefined : undefined
  /** A short description of what this example demonstrates. */
  description?: string | undefined
  /** Named options for this example. */
  options?: options extends z.ZodObject<any> ? Partial<z.output<options>> | undefined : undefined
}

/** @internal A usage pattern shown in help output. */
type Usage<
  args extends z.ZodObject<any> | undefined,
  options extends z.ZodObject<any> | undefined,
> = {
  /** Positional arguments to include. Use `true` to show as `<name>`. */
  args?: args extends z.ZodObject<any>
    ? Partial<Record<keyof z.output<args>, true>> | undefined
    : undefined
  /** Named options to include. Use `true` to show as `--name <name>`. */
  options?: options extends z.ZodObject<any>
    ? Partial<Record<keyof z.output<options>, true>> | undefined
    : undefined
  /** Text prepended before the command (e.g. `"cat file.txt |"`). */
  prefix?: string | undefined
  /** Text appended after the command (e.g. `"| head"`). */
  suffix?: string | undefined
}

/** @internal Inferred output type of a Zod schema, or `{}` when the schema is not provided. */
type InferOutput<schema extends z.ZodObject<any> | undefined> =
  schema extends z.ZodObject<any> ? z.output<schema> : {}

/** @internal Inferred return type for a command handler. */
type InferReturn<output extends z.ZodType | undefined> = output extends z.ZodType
  ? z.output<output>
  : unknown

/** @internal Inferred vars type from a Zod schema, or `{}` when no schema is provided. */
type InferVars<vars extends z.ZodObject<any> | undefined> =
  vars extends z.ZodObject<any> ? z.output<vars> : {}

/** @internal The output envelope written to stdout. */
type Output = OneOf<
  | {
      /** The command's return data. */
      data: unknown
      /** Request metadata. */
      meta: Output.Meta
      /** Whether the command succeeded. */
      ok: true
    }
  | {
      /** Error details. */
      error: {
        /** Machine-readable error code. */
        code: string
        /** Per-field validation errors. */
        fieldErrors?: FieldError[] | undefined
        /** Actionable hint for the user. */
        hint?: string | undefined
        /** Human-readable error message. */
        message: string
        /** Whether the operation can be retried. */
        retryable?: boolean | undefined
      }
      /** Request metadata. */
      meta: Output.Meta
      /** Whether the command succeeded. */
      ok: false
    }
>

/** @internal */
declare namespace Output {
  /** Shared metadata included in every envelope. */
  type Meta = {
    /** The command that was invoked. */
    command: string
    /** Suggested next commands. */
    cta?: FormattedCtaBlock | undefined
    /** Wall-clock duration of the command. */
    duration: string
    /** Offset to pass as `--token-offset` to fetch the next page of truncated output. */
    nextOffset?: number | undefined
  }
}

/** @internal Defines a command's schema, handler, and metadata. */
type CommandDefinition<
  args extends z.ZodObject<any> | undefined = undefined,
  env extends z.ZodObject<any> | undefined = undefined,
  options extends z.ZodObject<any> | undefined = undefined,
  output extends z.ZodType | undefined = undefined,
  vars extends z.ZodObject<any> | undefined = undefined,
  cliEnv extends z.ZodObject<any> | undefined = undefined,
  globals extends z.ZodObject<any> | undefined = undefined,
> = CommandMeta<options> & {
  /** Alternative names for this command (e.g. `['extensions', 'ext']` for an `extension` command). */
  aliases?: string[] | undefined
  /** Zod schema for positional arguments. */
  args?: args | undefined
  /** Zod schema for environment variables. Keys are the variable names (e.g. `NPM_TOKEN`). */
  env?: env | undefined
  /** Marks this command as destructive when generating agent skills. */
  destructive?: boolean | undefined
  /** Usage examples for this command. */
  examples?: Example<args, options>[] | undefined
  /** Default output format. Overridden by `--format` or `--json`. */
  format?: Formatter.Format | undefined
  /** Plain text hint displayed after examples and before global options. */
  hint?: string | undefined
  /** MCP-specific metadata exposed when this command is served as a tool. */
  mcp?:
    /** Set to `false` to hide this command from MCP clients. */
    | false
    | {
        /** Override the command name exposed to MCP clients. */
        name?: string | undefined
        /** Override the command description exposed to MCP clients. */
        description?: string | undefined
        /** MCP tool annotations that describe tool behavior to clients. */
        annotations?: Mcp.ToolAnnotations | undefined
        /** Name of an app registered with `cli.app()`, which hosts render the tool's results in. Applies to directly listed tools. */
        app?: string | undefined
        /** HTTP headers 2026-07-28 clients mirror arguments into, keyed by argument or option name. `{ region: 'Region' }` sends `region` as `Mcp-Param-Region`. Applies to directly listed tools. */
        headers?:
          | Partial<Record<keyof z.output<args> | keyof z.output<options>, string>>
          | undefined
        /** Icons clients may show for the tool. */
        icons?: Mcp.Icon[] | undefined
        /** Tool-specific instructions surfaced to MCP clients. */
        instructions?: string | undefined
        /** Human-readable tool title. */
        title?: string | undefined
      }
    | undefined
  /** Zod schema for the command's return value. */
  output?: output | undefined
  /**
   * Controls when output data is displayed. Inherited by child commands when set on a group.
   *
   * - `'all'` — displays to both humans and agents.
   * - `'agent-only'` — suppresses data output in human/TTY mode while still returning it to agents.
   *
   * @default 'all'
   */
  outputPolicy?: OutputPolicy | undefined
  /**
   * Renders the data for a person at a terminal, in place of the default format. incur calls it
   * only in human mode, when stdout is a TTY and no `--format`, `--json`, or `--filter-output`
   * applies. Agents, MCP clients, and explicit formats receive the data itself. Return
   * `undefined` to fall back to the default format. Streaming commands do not call it.
   */
  render?: ((data: InferReturn<output>) => string | undefined) | undefined
  /** Middleware that runs only for this command, after root and group middleware. */
  middleware?: MiddlewareHandler<vars, cliEnv, globals>[] | undefined
  /** Alternative usage patterns shown in help output. */
  usage?: Usage<args, options>[] | undefined
  /** The command handler. Return a value for single-return, or use `async *run` to stream chunks. */
  run(context: {
    /** Whether the consumer is an agent (stdout is not a TTY). */
    agent: boolean
    /** Positional arguments. */
    args: InferOutput<args>
    /** The binary name the user invoked (e.g. an alias). Falls back to `name` when not resolvable. */
    displayName: string
    /** Asks the MCP client's user for input while the command runs as a 2026-07-28 tool. */
    elicit: Mcp.Elicit
    /** Parsed environment variables. */
    env: InferOutput<env>
    /** Return an error result with optional CTAs. */
    error: (options: {
      code: string
      cta?: CtaBlock | undefined
      exitCode?: number | undefined
      hint?: string | undefined
      message: string
      retryable?: boolean | undefined
    }) => never
    /** The resolved output format (e.g. `'toon'`, `'json'`, `'jsonl'`). */
    format: Formatter.Format
    /** Whether the user explicitly passed `--format` or `--json`. */
    formatExplicit: boolean
    /** Parsed global options from the CLI-level globals schema. */
    globals: InferOutput<globals>
    /** The `_meta` of the MCP `tools/call` request the command runs for, without the protocol's own `io.modelcontextprotocol/*` envelope keys; undefined elsewhere. */
    meta?: Record<string, unknown> | undefined
    /** The CLI name. */
    name: string
    /** Return a success result with optional metadata (e.g. CTAs). */
    ok: (data: InferReturn<output>, meta?: { cta?: CtaBlock | undefined }) => never
    /** The inbound HTTP request when invoked via HTTP or HTTP MCP; undefined for CLI/stdio invocations. */
    request?: Request | undefined
    options: InferOutput<options>
    /** Variables set by middleware. */
    var: InferVars<vars>
    /** The CLI version string. */
    version: string | undefined
  }):
    | InferReturn<output>
    | Promise<InferReturn<output>>
    | AsyncGenerator<InferReturn<output>, unknown, unknown>
}

/** @internal Scans argv for deprecated flags and writes warnings to stderr. */
function emitDeprecationWarnings(
  argv: string[],
  optionsSchema: z.ZodObject<any> | undefined,
  alias?: Record<string, string> | undefined,
) {
  if (!optionsSchema) return
  const shape = optionsSchema.shape as Record<string, any>
  const deprecatedFlags = new Set<string>()
  const deprecatedShorts = new Map<string, string>()
  for (const key of Object.keys(shape)) {
    const meta = shape[key]?.meta?.()
    if (meta?.deprecated) {
      const kebab = key.replace(/[A-Z]/g, (c: string) => `-${c.toLowerCase()}`)
      deprecatedFlags.add(kebab)
      if (alias?.[key]) deprecatedShorts.set(alias[key]!, kebab)
    }
  }
  if (deprecatedFlags.size === 0) return
  for (const token of argv) {
    if (token.startsWith('--')) {
      const stripped = token.split('=')[0]!.slice(2)
      const raw =
        !deprecatedFlags.has(stripped) && stripped.startsWith('no-') ? stripped.slice(3) : stripped
      if (deprecatedFlags.has(raw)) process.stderr.write(`Warning: --${raw} is deprecated\n`)
    } else if (token.startsWith('-') && token.length >= 2) {
      for (const ch of token.slice(1))
        if (deprecatedShorts.has(ch))
          process.stderr.write(`Warning: --${deprecatedShorts.get(ch)} is deprecated\n`)
    }
  }
}

/** @internal Resolves the display name from `process.argv[1]` basename. Returns the basename if it matches `name` or one of the `aliases`, otherwise falls back to `name`. */
function resolveDisplayName(name: string, aliases?: string[]): string {
  const bin = process.argv[1]
  if (!bin) return name
  const basename = path.basename(bin)
  if (basename === name) return name
  if (aliases?.includes(basename)) return basename
  return name
}
