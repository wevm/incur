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
  /** Targets this computer can build, or `undefined` when it can build all of them. */
  limit?(options: Project.LimitOptions): Project.Limit | undefined
  /** File that declares the name and version, shown in errors. */
  manifest?: string | undefined
  /** CLI name from the project. */
  name?: string | undefined
  /** Checks the compiler and writes shared files to `options.staging` before the first target. */
  prepare?(options: Project.PrepareOptions): Promise<void>
  /** GitHub repository from the project. */
  repository?: { url?: string | undefined } | string | undefined
  /** Every target the language supports, on any computer. */
  targets: Target[]
  /**
   * Whether programs update themselves with `Binary.github`, which finds only stable versions and
   * expects every target in a release.
   */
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
  type CompileOptions = PrepareOptions & {
    /** Ahead-of-time override. */
    aot?: boolean | undefined
    /** Absolute path of the executable to write. */
    file: string
    /** Target of this computer. */
    host?: Target | undefined
    /** CLI name. */
    name: string
    /** Target to compile. */
    target: Target
    /** CLI version. */
    version: string
  }

  /** The targets this computer can build, and what to do about the rest. */
  type Limit = {
    /** Added to the error, such as another option to use. */
    alternative?: string | undefined
    /** Whether a build without `--target` selects only these targets instead of failing. */
    default?: boolean | undefined
    /** Sentence that starts the error for any other target. */
    reason: string
    /** Targets this computer can build. */
    targets: Target[]
  }

  /** Options for resolving the limit. */
  type LimitOptions = {
    /** Ahead-of-time override. */
    aot?: boolean | undefined
    /** Target of this computer. */
    host?: Target | undefined
  }

  /** Options for preparing a build. */
  type PrepareOptions = {
    /** Bun executable name or path. */
    bun: string
    /** Absolute working directory. */
    cwd: string
    /** Runs a command and returns its standard output. */
    execute: Language.Execute
    /** Temporary directory shared by every target. */
    staging: string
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

/** Limits a language whose compiler links only for the operating system it runs on. */
export function sameSystem(
  language: string,
  targets: Target[],
  host: Target | undefined,
): Project.Limit {
  const system = host?.split('-')[0]
  return {
    default: true,
    reason: `${language} only builds for the operating system of this computer`,
    targets: targets.filter((target) => target.split('-')[0] === system),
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
