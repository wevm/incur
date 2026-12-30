import * as fs from 'node:fs/promises'
import * as path from 'node:path'

import type { Target } from './binaryBuild.js'
import {
  type Language,
  manifestDirectory,
  requireTool,
  unixTargets,
  usesZig,
} from './binaryLanguage.js'

/** Rust targets by canonical target. Static Linux programs run with glibc and with musl. */
const rustTargets: Partial<Record<Target, string>> = {
  'darwin-arm64': 'aarch64-apple-darwin',
  'darwin-x64': 'x86_64-apple-darwin',
  'linux-arm64-glibc': 'aarch64-unknown-linux-musl',
  'linux-arm64-musl': 'aarch64-unknown-linux-musl',
  'linux-x64-glibc-baseline': 'x86_64-unknown-linux-musl',
  'linux-x64-musl-baseline': 'x86_64-unknown-linux-musl',
}

type Metadata = {
  packages: {
    default_run: string | null
    id: string
    manifest_path: string
    name: string
    repository: string | null
    targets: { kind: string[]; name: string }[]
    version: string
  }[]
  target_directory: string
  workspace_default_members?: string[] | undefined
}

/** Rust CLIs, named by the directory of their `Cargo.toml`. */
export const rust: Language = {
  name: 'Rust',
  async detect(options) {
    const directory = await manifestDirectory(options, 'Cargo.toml')
    if (!directory) return undefined
    const manifest = path.join(directory, 'Cargo.toml')
    const metadata = await readMetadata(options, directory)

    // A virtual workspace has no package of its own, so its default members count.
    const root = await fs.realpath(manifest)
    const own = metadata.packages.filter((item) => item.manifest_path === root)
    const packages =
      own.length > 0
        ? own
        : metadata.packages.filter((item) => metadata.workspace_default_members?.includes(item.id))
    const programs = packages.flatMap((item) =>
      item.targets
        .filter((target) => target.kind.includes('bin'))
        .map((target) => ({ name: target.name, package: item })),
    )
    const program =
      // An explicit matching name selects a program.
      programs.find((item) => item.name === options.name) ??
      // A single program is unambiguous, and an explicit name renames its release assets.
      (programs.length === 1 ? programs[0] : undefined) ??
      // The program that `cargo run` starts.
      (options.name ? undefined : programs.find((item) => item.name === item.package.default_run))
    if (!program)
      throw new Error(
        programs.length === 0
          ? `Cargo project has no program: ${manifest}`
          : `Cargo project has multiple programs. Select one with --name: ${programs.map((item) => item.name).join(', ')}`,
      )

    return {
      directory,
      entry: manifest,
      manifest: 'Cargo.toml',
      name: program.name,
      repository: program.package.repository ?? undefined,
      targets: unixTargets,
      version: program.package.version,
      versionHint: 'Rust cannot embed a version, so set the one in the source to match.',
      async prepare({ execute, host, targets }) {
        const context = {
          cwd: directory,
          execute,
          targets: targets.filter((target) => usesZig(target, host)),
        }
        await requireTool('Zig', ['zig', 'version'], context)
        await requireTool('cargo-zigbuild', ['cargo-zigbuild', '--version'], context)
      },
      async compile({ execute, file, host, target }) {
        const triple = rustTargets[target]!
        // Finds Zig, and compiles and links the C code of dependencies with it.
        const command = usesZig(target, host) ? 'zigbuild' : 'build'
        const args = [command, '--release', '--manifest-path', manifest, '--target', triple]
        args.push('--package', program.package.name, '--bin', program.name)
        // Zig asks for a newer macOS than Rust does.
        const env = { MACOSX_DEPLOYMENT_TARGET: process.env.MACOSX_DEPLOYMENT_TARGET ?? '11.0' }
        await execute('cargo', args, { cwd: directory, env, target })
        await fs.copyFile(
          path.join(metadata.target_directory, triple, 'release', program.name),
          file,
        )
      },
    }
  },
}

/** Reads the packages of a Cargo project. */
async function readMetadata(options: Language.DetectOptions, cwd: string): Promise<Metadata> {
  const args = ['metadata', '--no-deps', '--format-version', '1']
  await requireTool('Cargo', ['cargo', '--version'], { cwd, execute: options.execute })
  return JSON.parse((await options.execute('cargo', args, { cwd })) || '{}') as Metadata
}
