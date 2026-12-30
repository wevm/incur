import * as childProcess from 'node:child_process'
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import * as path from 'node:path'
import * as stream from 'node:stream/promises'
import * as zlib from 'node:zlib'

import { blood } from './binaryBlood.js'
import * as BinaryInstaller from './binaryInstaller.js'
import type { Language, Project } from './binaryLanguage.js'
import { python } from './binaryPython.js'
import { rust } from './binaryRust.js'
import { resolve, typescript } from './binaryTypescript.js'
import { zig } from './binaryZig.js'

/** Canonical standalone-binary targets supported by Incur. */
export const targets = [
  'darwin-arm64',
  'darwin-x64',
  'linux-arm64-glibc',
  'linux-x64-glibc-baseline',
  'linux-arm64-musl',
  'linux-x64-musl-baseline',
  'windows-arm64',
  'windows-x64-baseline',
] as const

/** A canonical standalone-binary target. */
export type Target = (typeof targets)[number]

/** Languages in the order in which they may claim an entry. */
const languages: Language[] = [typescript, blood, zig, rust, python]

/** Builds compressed standalone executables, checksums, and installers for a CLI of any language. */
export async function build(options: build.Options): Promise<build.Result> {
  const cwd = path.resolve(options.cwd ?? process.cwd())
  const execute = options.execute ?? executeCommand
  const project = await detect({ cwd, entry: options.entry, execute, name: options.name })
  const { manifest } = project
  const name = normalizeName(options.name ?? project.name, manifest)
  const version = normalizeVersion(options.version ?? project.version, manifest)
  const output = options.output
    ? path.resolve(cwd, options.output)
    : path.join(project.directory, 'dist', 'binaries')
  const prebuilt = options.prebuilt ? path.resolve(cwd, options.prebuilt) : undefined
  const host = 'host' in options ? options.host : hostTarget()
  const { aot } = options
  if (aot !== undefined && !project.aot)
    throw new Error('--aot and --no-aot apply only to TypeScript and JavaScript CLIs.')
  const limit = project.limit?.({ aot, host })
  const requested = normalizeTargets(options.targets, project.targets)
  const selected = requested ?? (limit?.default && !prebuilt ? limit.targets : project.targets)
  const compiled = await withoutPrebuilt(selected, name, prebuilt)
  if (limit) {
    const rest = compiled.filter((target) => !limit.targets.includes(target))
    if (rest.length > 0 || selected.length === 0)
      throw new Error(
        `${limit.reason} (${host ?? 'unsupported platform'}). Build ${(rest.length > 0 ? rest : project.targets).join(', ')} on ${rest.length === 1 ? 'its' : 'their'} own platform${limit.alternative ? `, or ${limit.alternative}` : ''}.`,
      )
  }
  if (options.installer && project.updates && selected.length !== project.targets.length)
    throw new Error('Installers require the full target matrix. Omit --target with --installer.')
  const repository = options.installer
    ? normalizeRepository(options.repository ?? project.repository)
    : undefined
  if (options.installer && !repository)
    throw new Error(
      `Could not resolve a public GitHub repository. ${manifest ? `Add ${manifest} \`repository\` or pass` : 'Pass'} --repository owner/name.`,
    )
  const installer = repository
    ? {
        name,
        repository,
        suffix: !project.updates,
        tag: options.tag ?? `v${version}`,
        targets: selected,
        version,
      }
    : undefined
  if (installer) BinaryInstaller.generate(installer)
  if (installer) await assertInstallerOutput(output)

  await fsPromises.mkdir(path.dirname(output), { recursive: true })
  const staging = await fsPromises.mkdtemp(path.join(path.dirname(output), '.incur-build-'))

  try {
    const context = { bun: options.bun ?? 'bun', cwd, execute, staging }
    if (compiled.length > 0) await project.prepare?.(context)
    const artifacts: build.Artifact[] = []
    for (const target of selected) {
      const executableName = `${name}-${target}${isWindows(target) ? '.exe' : ''}`
      const executable = path.join(staging, executableName)
      const asset = `${executable}.gz`
      const result = await (async () => {
        // Another computer built this program.
        if (!compiled.includes(target))
          return fsPromises.copyFile(path.join(prebuilt!, executableName), executable)
        try {
          return await project.compile({
            ...context,
            aot,
            file: executable,
            host,
            name,
            target,
            version,
          })
        } catch (error) {
          throw new Error(`Failed to build target ${target}: ${errorMessage(error)}`, {
            cause: error,
          })
        }
      })()

      await assertFile(executable, target)
      if (!isWindows(target)) await fsPromises.chmod(executable, 0o755)
      if (project.versionHint && target === host) {
        const reported = (await execute(executable, ['--version'], { cwd }))?.trim()
        if (reported !== version)
          throw new Error(
            `The program reports version ${reported || 'unknown'}, expected ${version}. ${project.versionHint}`,
          )
      }
      await stream.pipeline(
        fs.createReadStream(executable),
        zlib.createGzip({ level: zlib.constants.Z_BEST_COMPRESSION }),
        fs.createWriteStream(asset),
      )

      artifacts.push({
        ...result,
        asset: path.join(output, path.basename(asset)),
        executable: path.join(output, executableName),
        sha256: await digest(asset),
        target,
      })
    }

    const checksums = path.join(output, 'SHA256SUMS')
    const checksumContents =
      artifacts
        .map((artifact) => `${artifact.sha256}  ${path.basename(artifact.asset)}`)
        .join('\n') + '\n'
    await fsPromises.writeFile(path.join(staging, 'SHA256SUMS'), checksumContents)
    const generated = installer
      ? await BinaryInstaller.write({ ...installer, output: staging })
      : undefined
    await fsPromises.mkdir(output, { recursive: true })
    await cleanOutput(output, name)

    for (const artifact of artifacts) {
      await fsPromises.copyFile(
        path.join(staging, path.basename(artifact.executable)),
        artifact.executable,
      )
      await fsPromises.copyFile(path.join(staging, path.basename(artifact.asset)), artifact.asset)
      if (!isWindows(artifact.target)) await fsPromises.chmod(artifact.executable, 0o755)
    }
    await fsPromises.copyFile(path.join(staging, 'SHA256SUMS'), checksums)
    const installers = generated
      ? {
          ...(generated.powershellPath
            ? { powershell: path.join(output, path.basename(generated.powershellPath)) }
            : {}),
          shell: path.join(output, path.basename(generated.shellPath)),
        }
      : undefined
    if (generated && installers) {
      if (generated.powershellPath && installers.powershell)
        await fsPromises.copyFile(generated.powershellPath, installers.powershell)
      await fsPromises.copyFile(generated.shellPath, installers.shell)
      await fsPromises.chmod(installers.shell, 0o755)
    }

    return {
      artifacts,
      checksums,
      entry: project.entry,
      ...(installers ? { installers } : {}),
      name,
      output,
      version,
    }
  } finally {
    await fsPromises.rm(staging, { force: true, recursive: true })
  }
}

/** Returns the project of the first language that claims the entry. */
async function detect(options: Language.DetectOptions): Promise<Project> {
  for (const language of languages) {
    const project = await language.detect(options)
    if (project) return project
  }
  // No language claims the entry, so this reports what is missing.
  return resolve(options)
}

/** Returns the targets that need compiling because `directory` does not hold their programs. */
async function withoutPrebuilt(
  selected: Target[],
  name: string,
  directory: string | undefined,
): Promise<Target[]> {
  if (!directory) return selected
  const files = await fsPromises.readdir(directory).catch((error: unknown) => {
    throw new Error(`Could not read prebuilt programs: ${directory}`, { cause: error })
  })
  return selected.filter(
    (target) => !files.includes(`${name}-${target}${isWindows(target) ? '.exe' : ''}`),
  )
}

/** Returns whether a target is an `.exe`. */
function isWindows(target: Target): boolean {
  return target.startsWith('windows-')
}

export declare namespace build {
  /** A built executable and its compressed release asset. */
  type Artifact = {
    /** Whether Bun compiled the executable ahead of time. Only TypeScript CLIs report it. */
    aot?: boolean | undefined
    /** Absolute path to the compressed release asset. */
    asset: string
    /** Absolute path to the runnable executable. */
    executable: string
    /** SHA-256 digest of the compressed release asset. */
    sha256: string
    /** Canonical target embedded in the executable. */
    target: Target
  }

  /** Command executor used for compiler discovery and compilation. */
  type Execute = Language.Execute

  /** Standalone-binary build options. */
  type Options = {
    /**
     * Ahead-of-time compilation. Defaults to the target of this computer, because Bun cannot
     * cross-compile ahead of time. `true` requires it for every selected target, and `false`
     * bundles every target with Bun's JIT runtime.
     */
    aot?: boolean | undefined
    /** Bun executable name or path. */
    bun?: string | undefined
    /** Working directory used to resolve relative paths. */
    cwd?: string | undefined
    /** CLI entrypoint file, project directory, or main function of a Blood CLI. */
    entry: string
    /** Command executor override used by tests and build integrations. */
    execute?: Execute | undefined
    /** Target of the build computer, used by tests. Defaults to the detected target. */
    host?: Target | undefined
    /** Generate release-pinned installers for the selected targets. */
    installer?: boolean | undefined
    /** CLI name override. */
    name?: string | undefined
    /** Output directory, relative to `cwd` by default. */
    output?: string | undefined
    /**
     * Directory of programs named `<name>-<target>` that other computers built. They are packaged
     * instead of compiled.
     */
    prebuilt?: string | undefined
    /** Public GitHub repository used by generated installers. */
    repository?: string | undefined
    /** Exact GitHub release tag used by generated installers. */
    tag?: string | undefined
    /**
     * Canonical targets to build. Defaults to every target of the language, or to those this
     * computer can build when its compiler links only for one operating system.
     */
    targets?: string[] | undefined
    /** CLI version override. */
    version?: string | undefined
  }

  /** Standalone-binary build result. */
  type Result = {
    /** Built executables and release assets. */
    artifacts: Artifact[]
    /** Absolute path to `SHA256SUMS`. */
    checksums: string
    /** Absolute resolved entrypoint path. */
    entry: string
    /** Generated initial-install scripts. */
    installers?:
      | {
          /** Absolute path to `install.ps1`, when a target runs on Windows. */
          powershell?: string | undefined
          /** Absolute path to `install.sh`. */
          shell: string
        }
      | undefined
    /** Resolved CLI name. */
    name: string
    /** Absolute output directory. */
    output: string
    /** Resolved CLI version. */
    version: string
  }
}

function normalizeName(value: string | undefined, manifest: string | undefined): string {
  const name = value?.trim()
  if (!name)
    throw new Error(
      `Could not resolve a CLI name. ${manifest ? `Add ${manifest} \`name\` or pass` : 'Pass'} --name.`,
    )
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name)) throw new Error(`Invalid CLI name: ${name}`)
  return name
}

function normalizeVersion(value: string | undefined, manifest: string | undefined): string {
  const version = value?.trim()
  if (!version)
    throw new Error(
      `Could not resolve a CLI version. ${manifest ? `Add ${manifest} \`version\` or pass` : 'Pass'} --version.`,
    )
  return version
}

function normalizeRepository(
  value: { url?: string | undefined } | string | undefined,
): string | undefined {
  const input = (typeof value === 'string' ? value : value?.url)?.trim()
  if (!input) return undefined
  const repository = input
    .replace(/^github:/, '')
    .replace(/^git\+https?:\/\/github\.com\//, '')
    .replace(/^https?:\/\/github\.com\//, '')
    .replace(/^git:\/\/github\.com\//, '')
    .replace(/^git\+ssh:\/\/git@github\.com[/:]/, '')
    .replace(/^ssh:\/\/git@github\.com\//, '')
    .replace(/^git@github\.com:/, '')
    .replace(/\/$/, '')
    .replace(/\.git$/, '')
  const [owner, name, extra] = repository.split('/')
  if (!owner || !name || extra) return undefined
  if (owner === '.' || owner === '..' || name === '.' || name === '..') return undefined
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(name)) return undefined
  return repository
}

/** Returns the selected targets, or `undefined` when the caller selects none. */
function normalizeTargets(values: string[] | undefined, supported: Target[]): Target[] | undefined {
  if (!values?.length) return undefined
  const selected = [
    ...new Set(values.flatMap((value) => value.split(',').map((item) => item.trim()))),
  ]
  const invalid = selected.filter((target) => !supported.includes(target as Target))
  if (invalid.length > 0)
    throw new Error(
      `Unsupported target${invalid.length === 1 ? '' : 's'}: ${invalid.join(', ')}. Supported targets: ${supported.join(', ')}`,
    )
  return selected as Target[]
}

/** Removes managed artifacts without disturbing unrelated output files. */
async function cleanOutput(directory: string, name: string): Promise<void> {
  const files = new Set(['SHA256SUMS'])
  for (const file of ['install.ps1', 'install.sh'])
    if (await installerState(path.join(directory, file))) files.add(file)
  for (const target of targets) {
    const extension = isWindows(target) ? '.exe' : ''
    const executable = `${name}-${target}${extension}`
    files.add(executable)
    files.add(`${executable}.gz`)
  }

  try {
    const checksums = await fsPromises.readFile(path.join(directory, 'SHA256SUMS'), 'utf8')
    for (const line of checksums.split('\n')) {
      const asset = line.match(/^[0-9a-f]{64} {2}(.+)$/i)?.[1]
      if (!asset || path.basename(asset) !== asset || !isBinaryAsset(asset)) continue
      files.add(asset)
      files.add(asset.slice(0, -'.gz'.length))
    }
  } catch {}

  await Promise.all(
    [...files].map((file) => fsPromises.rm(path.join(directory, file), { force: true })),
  )
}

async function assertInstallerOutput(directory: string): Promise<void> {
  for (const file of ['install.ps1', 'install.sh']) {
    const destination = path.join(directory, file)
    if ((await installerState(destination)) === false)
      throw new Error(`Refusing to replace unmanaged installer file: ${destination}`)
  }
}

async function installerState(file: string): Promise<boolean | undefined> {
  const stat = await fsPromises.lstat(file).catch((error: unknown) => {
    if (isNodeError(error) && error.code === 'ENOENT') return undefined
    throw error
  })
  if (stat === undefined) return undefined
  if (!stat.isFile() && !stat.isSymbolicLink()) return false
  const contents = await fsPromises.readFile(file, 'utf8').catch((error: unknown) => {
    if (isNodeError(error) && (error.code === 'EISDIR' || error.code === 'ENOENT')) return undefined
    throw error
  })
  if (contents === undefined) return false
  const header = `# ${BinaryInstaller.marker}\n`
  return contents.startsWith(header) || contents.startsWith(`#!/bin/sh\n${header}`)
}

function isBinaryAsset(file: string): boolean {
  return targets.some((target) => {
    const extension = isWindows(target) ? '.exe' : ''
    return file.endsWith(`-${target}${extension}.gz`)
  })
}

/** Returns the target of this computer, or `undefined` when Incur does not support it. */
export function hostTarget(): Target | undefined {
  const { arch, platform } = process
  if (arch !== 'arm64' && arch !== 'x64') return undefined
  if (platform === 'darwin') return `darwin-${arch}`
  if (platform === 'win32') return arch === 'arm64' ? 'windows-arm64' : 'windows-x64-baseline'
  if (platform !== 'linux') return undefined
  const libc = isMusl() ? 'musl' : 'glibc'
  return arch === 'arm64' ? `linux-arm64-${libc}` : `linux-x64-${libc}-baseline`
}

/**
 * Returns whether this Linux computer uses musl. glibc distributions can install musl's loader next
 * to their own, so the C library this process runs on decides.
 */
function isMusl(): boolean {
  try {
    if (!fs.readdirSync('/lib').some((file) => file.startsWith('ld-musl-'))) return false
  } catch {
    return false
  }
  const { header } = process.report.getReport() as { header: { glibcVersionRuntime?: string } }
  return !header.glibcVersionRuntime
}

async function assertFile(file: string, target: Target): Promise<void> {
  const stat = await fsPromises.stat(file).catch(() => undefined)
  if (!stat?.isFile())
    throw new Error(`The compiler did not produce an executable for target ${target}.`)
}

async function digest(file: string): Promise<string> {
  const hash = crypto.createHash('sha256')
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

function executeCommand(
  command: string,
  args: string[],
  context: Language.ExecuteContext,
): Promise<string> {
  return new Promise((resolve, reject) => {
    childProcess.execFile(
      command,
      args,
      { cwd: context.cwd, env: { ...process.env, ...context.env }, maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout)
        reject(new Error(stderr.trim() || stdout.trim() || error.message))
      },
    )
  })
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error
}
