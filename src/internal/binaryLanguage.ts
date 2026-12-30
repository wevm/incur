import * as fs from 'node:fs/promises'
import * as path from 'node:path'

import type { Target } from './binaryBuild.js'

/**
 * Finds and compiles the CLIs of one language. `binaryBuild.ts` does everything else, such as asset
 * names, compression, checksums, and installers, and does not know the language.
 */
export type Language = {
  /** Returns the project an entry names, or `undefined` when it belongs to another language. */
  detect(options: Language.DetectOptions): Promise<Project | undefined>
  /** Name shown in errors. */
  name: string
}

export declare namespace Language {
  /** Options for finding a project. */
  type DetectOptions = {
    /** Absolute working directory. */
    cwd: string
    /** Entry as the user wrote it. */
    entry: string
    /** Runs a command and returns its standard output. */
    execute: Execute
    /** CLI name override, which selects one of several programs. */
    name?: string | undefined
  }

  /** Context of a command. */
  type ExecuteContext = {
    /** Working directory. */
    cwd: string
    /** Variables added to the environment. */
    env?: Record<string, string> | undefined
    /** Target being compiled, when applicable. */
    target?: Target | undefined
  }

  /** Runs a command and returns its standard output. */
  type Execute = (
    command: string,
    args: string[],
    context: Language.ExecuteContext,
  ) => Promise<string | void>
}

/** A CLI that can become standalone programs. */
export type Project = {
  /** Whether `--aot` and `--no-aot` apply. */
  aot?: boolean | undefined
  /** Compiles one target into `options.file`. */
  compile(options: Project.CompileOptions): Promise<Project.Compiled | void>
  /** Project directory. The default output is `dist/binaries` inside it. */
  directory: string
  /** Resolved entry, shown in the result. */
  entry: string
  /** File that declares the name and version, shown in errors. */
  manifest?: string | undefined
  /** CLI name from the project. */
  name?: string | undefined
  /** Checks the compilers and writes shared files to `options.staging` before the first target. */
  prepare?(options: Project.PrepareOptions): Promise<void>
  /** GitHub repository from the project. */
  repository?: { url?: string | undefined } | string | undefined
  /** Every target the language supports, on any computer. */
  targets: Target[]
  /** Whether programs update themselves with `Binary.github`, which finds only stable versions. */
  updates?: boolean | undefined
  /** CLI version from the project. */
  version?: string | undefined
  /**
   * How to change the version a program reports, for a compiler that cannot embed one. The build
   * then runs the program of this computer and checks its version.
   */
  versionHint?: string | undefined
}

export declare namespace Project {
  /** Result of compiling one target. */
  type Compiled = {
    /** Whether Bun compiled the executable ahead of time. */
    aot: boolean
  }

  /** Options for compiling one target. */
  type CompileOptions = Omit<PrepareOptions, 'targets'> & {
    /** Ahead-of-time override. */
    aot?: boolean | undefined
    /** Absolute path of the executable to write. */
    file: string
    /** CLI name. */
    name: string
    /** Target to compile. */
    target: Target
    /** CLI version. */
    version: string
  }

  /** Options for preparing a build. */
  type PrepareOptions = {
    /** Bun executable name or path. */
    bun: string
    /** Absolute working directory. */
    cwd: string
    /** Runs a command and returns its standard output. */
    execute: Language.Execute
    /** Target of this computer. */
    host?: Target | undefined
    /** Temporary directory shared by every target. */
    staging: string
    /** Targets to compile. */
    targets: Target[]
  }
}

/** Targets of languages whose standalone programs run on macOS and Linux. */
export const unixTargets: Target[] = [
  'darwin-arm64',
  'darwin-x64',
  'linux-arm64-glibc',
  'linux-x64-glibc-baseline',
  'linux-arm64-musl',
  'linux-x64-musl-baseline',
]

/**
 * Returns whether Zig links a target. Only a Mac has the libraries of macOS, and Zig carries those
 * of every other combination.
 */
export function usesZig(target: Target, host: Target | undefined): boolean {
  return !target.startsWith('darwin-') || !host?.startsWith('darwin-')
}

/** Fails when a tool does not run. `targets` are those that need it, when others do not. */
export async function requireTool(
  name: string,
  [command, ...args]: [string, ...string[]],
  options: { cwd: string; execute: Language.Execute; targets?: Target[] | undefined },
): Promise<void> {
  const { cwd, execute, targets } = options
  if (targets?.length === 0) return
  try {
    await execute(command, args, { cwd })
  } catch (error) {
    throw new Error(
      targets
        ? `${name} is required to build ${targets.join(', ')} on this computer. Install ${name}, or select other targets with --target.`
        : `${name} is required to build standalone binaries. Install ${name} and try again.`,
      { cause: error },
    )
  }
}

/** Returns the directory a project file entry names, given its directory or its own path. */
export async function manifestDirectory(
  options: Language.DetectOptions,
  manifest: string,
): Promise<string | undefined> {
  const entry = path.resolve(options.cwd, options.entry)
  const directory = path.basename(entry) === manifest ? path.dirname(entry) : entry
  const stat = await fs.stat(path.join(directory, manifest)).catch(() => undefined)
  return stat?.isFile() ? directory : undefined
}
