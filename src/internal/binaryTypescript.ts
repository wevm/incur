import * as fsPromises from 'node:fs/promises'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { Target } from './binaryBuild.js'
import type { Language, Project } from './binaryLanguage.js'
import { discover as discoverFsCommands, manifestKey } from './fsCommands.js'

/** Bun compile targets by canonical target. */
const bunTargets: Record<Target, string> = {
  'darwin-arm64': 'bun-darwin-arm64',
  'darwin-x64': 'bun-darwin-x64-baseline',
  'linux-arm64-glibc': 'bun-linux-arm64',
  'linux-x64-glibc-baseline': 'bun-linux-x64-baseline',
  'linux-arm64-musl': 'bun-linux-arm64-musl',
  'linux-x64-musl-baseline': 'bun-linux-x64-musl-baseline',
  'windows-arm64': 'bun-windows-arm64',
  'windows-x64-baseline': 'bun-windows-x64-baseline',
}

/** TypeScript and JavaScript CLIs, which Bun compiles. */
export const typescript: Language = {
  name: 'TypeScript',
  async detect(options) {
    const entry = path.resolve(options.cwd, options.entry)
    const stat = await fsPromises.stat(entry).catch(() => undefined)
    // `build.zig` and TOML manifests name projects of other languages.
    if (stat?.isFile()) return /\.(toml|zig)$/.test(entry) ? undefined : resolve(options)
    if (!stat?.isDirectory()) return undefined
    // A directory without a package binary or `cli.ts` can hold a project of another language.
    const cli = await fsPromises.stat(path.join(entry, 'cli.ts')).catch(() => undefined)
    if (!cli && !(await readPackage(entry))?.bin) return undefined
    return resolve(options)
  },
}

/** Resolves an entrypoint file or package directory, and explains why when it cannot. */
export async function resolve(options: Language.DetectOptions): Promise<Project> {
  const resolved = await resolveEntry(options.entry, options.cwd, options.name)
  const metadata = await findPackage(path.dirname(resolved.entry))
  let entry = ''
  return {
    aot: true,
    directory: metadata?.directory ?? path.dirname(resolved.entry),
    entry: resolved.entry,
    manifest: 'package.json',
    name: resolveName(metadata?.value, resolved.binName),
    repository: metadata?.value.repository,
    targets: Object.keys(bunTargets) as Target[],
    updates: true,
    version: metadata?.value.version,
    limit({ aot, host }) {
      if (!aot) return undefined
      return {
        alternative: 'pass --no-aot',
        reason: 'Ahead-of-time compilation only builds for this computer',
        targets: host ? [host] : [],
      }
    },
    async prepare({ bun, cwd, execute, staging }) {
      try {
        await execute(bun, ['--version'], { cwd })
      } catch (error) {
        throw new Error(
          'Bun is required to build standalone binaries. Install Bun and try again.',
          {
            cause: error,
          },
        )
      }
      entry = await writeEntry(resolved.entry, staging)
    },
    async compile({ aot, bun, cwd, execute, file, host, name, target, version }) {
      // Bun compiles ahead of time only for the platform it runs on.
      const native = aot ?? target === host
      await execute(
        bun,
        [
          'build',
          entry,
          '--compile',
          native ? '--aot' : '--no-aot',
          `--target=${bunTargets[target]}`,
          `--outfile=${file}`,
          '--define',
          `__INCUR_BINARY_NAME__=${JSON.stringify(name)}`,
          '--define',
          `__INCUR_BINARY_TARGET__=${JSON.stringify(target)}`,
          '--define',
          `__INCUR_BINARY_VERSION__=${JSON.stringify(version)}`,
        ],
        { cwd, target },
      )
      return { aot: native }
    },
  }
}

/** Writes the entrypoint that Bun compiles, with an embedded manifest of filesystem commands. */
async function writeEntry(file: string, staging: string): Promise<string> {
  // Prevent Bun from treating a CLI's default export as an auto-started server.
  const entry = path.join(staging, 'entry.ts')
  const source = file.replaceAll(path.sep, '/')
  const entrySource = await fsPromises.readFile(file, 'utf8')
  // Compiled executables cannot scan source modules, so the route directory must be statically inferable.
  const fsCommandsRoots = resolveFsCommandsRoots(file, entrySource)
  const fsCommands = await Promise.all(
    fsCommandsRoots.map((root) => discoverFsCommands(root.directory, { exclude: root.exclude })),
  )
  const manifest =
    fsCommands.length > 0
      ? `globalThis[Symbol.for(${JSON.stringify(manifestKey)})] = [${fsCommands
          .map(
            (routes) =>
              `[${routes
                .map(
                  (route) =>
                    `{ load: () => import(${JSON.stringify(route.file.replaceAll(path.sep, '/'))}).then((module) => module.default), file: ${JSON.stringify(route.file)}, segments: ${JSON.stringify(route.segments)} }`,
                )
                .join(', ')}]`,
          )
          .join(', ')}]\n`
      : ''
  await fsPromises.writeFile(entry, `${manifest}await import(${JSON.stringify(source)})\n`)
  return entry
}

type FsCommandsRoot = {
  directory: string
  exclude?: string | undefined
}

function resolveFsCommandsRoots(entry: string, source: string): FsCommandsRoot[] {
  return findFsCalls(source).map(({ end, start }) => {
    const args = source.slice(start, end)
    if (args.trim() === '') return { directory: path.dirname(entry), exclude: entry }

    const match = args.match(
      /^\s*new\s+URL\s*\(\s*(['"])([^'"]+)\1\s*,\s*import\.meta\.url\s*\)\s*$/,
    )
    if (match?.[2]) return { directory: fileURLToPath(new URL(match[2], pathToFileURL(entry))) }
    throw new Error(
      'Standalone builds require `fs()` or `fs(new URL("./path/", import.meta.url))` so routes can be embedded.',
    )
  })
}

function findFsCalls(source: string): { end: number; start: number }[] {
  const code = maskNonCode(source)
  const calls: { end: number; start: number }[] = []
  const pattern = /\.fs\s*\(/g
  for (let match = pattern.exec(code); match; match = pattern.exec(code)) {
    const open = code.indexOf('(', match.index)
    let depth = 1
    let index = open + 1
    for (; index < code.length && depth > 0; index++) {
      if (code[index] === '(') depth++
      else if (code[index] === ')') depth--
    }
    if (depth > 0) break
    calls.push({ end: index - 1, start: open + 1 })
    pattern.lastIndex = index
  }
  return calls
}

function maskNonCode(source: string): string {
  const result = [...source]
  const mask = (index: number) => {
    if (source[index] !== '\n' && source[index] !== '\r') result[index] = ' '
  }

  for (let index = 0; index < source.length; index++) {
    const char = source[index]
    const next = source[index + 1]
    if (char === '/' && next === '/') {
      mask(index++)
      mask(index)
      while (index + 1 < source.length && source[index + 1] !== '\n') mask(++index)
      continue
    }
    if (char === '/' && next === '*') {
      mask(index++)
      mask(index)
      while (index + 1 < source.length) {
        mask(++index)
        if (source[index - 1] === '*' && source[index] === '/') break
      }
      continue
    }
    if (char !== "'" && char !== '"' && char !== '`') continue

    const quote = char
    mask(index)
    while (index + 1 < source.length) {
      const current = source[++index]
      mask(index)
      if (current === '\\') {
        if (index + 1 < source.length) mask(++index)
        continue
      }
      if (current === quote) break
    }
  }
  return result.join('')
}

type Package = {
  bin?: Record<string, string> | string | undefined
  name?: string | undefined
  repository?: { url?: string | undefined } | string | undefined
  version?: string | undefined
}

type ResolvedEntry = {
  binName?: string | undefined
  entry: string
}

async function resolveEntry(
  input: string,
  cwd: string,
  name: string | undefined,
): Promise<ResolvedEntry> {
  const resolved = path.resolve(cwd, input)
  const stat = await fsPromises.stat(resolved).catch(() => undefined)
  if (!stat) throw new Error(`Entrypoint does not exist: ${resolved}`)
  if (stat.isFile()) return { entry: resolved }
  if (!stat.isDirectory()) throw new Error(`Entrypoint is not a file or directory: ${resolved}`)

  const metadata = await readPackage(resolved)
  const bin = metadata?.bin
  if (typeof bin === 'string') return resolveFile(path.resolve(resolved, bin))
  if (bin && typeof bin === 'object') {
    const entries = Object.entries(bin)
    const selected = (() => {
      // An explicit matching name selects its package binary.
      if (name && bin[name]) return [name, bin[name]] as const
      // A single package binary is unambiguous.
      if (entries.length === 1) return entries[0]
      // Multiple package binaries require the caller to choose.
      return undefined
    })()
    if (!selected)
      throw new Error(
        `Project has multiple package binaries. Pass an entry file or select one with --name: ${resolved}`,
      )
    const result = await resolveFile(path.resolve(resolved, selected[1]))
    return { ...result, binName: selected[0] }
  }

  return resolveFile(path.join(resolved, 'cli.ts'))
}

async function resolveFile(entry: string): Promise<ResolvedEntry> {
  const stat = await fsPromises.stat(entry).catch(() => undefined)
  if (!stat?.isFile()) throw new Error(`Entrypoint does not exist: ${entry}`)
  return { entry }
}

async function findPackage(
  directory: string,
): Promise<{ directory: string; value: Package } | undefined> {
  let current = directory
  while (true) {
    const value = await readPackage(current)
    if (value) return { directory: current, value }
    const parent = path.dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

async function readPackage(directory: string): Promise<Package | undefined> {
  const file = path.join(directory, 'package.json')
  const contents = await fsPromises.readFile(file, 'utf8').catch((error: unknown) => {
    if (isNodeError(error) && error.code === 'ENOENT') return undefined
    throw new Error(`Could not read package metadata: ${file}`, { cause: error })
  })
  if (contents === undefined) return undefined
  try {
    return JSON.parse(contents)
  } catch (error) {
    throw new Error(`Invalid package metadata: ${file}`, { cause: error })
  }
}

function resolveName(
  metadata: Package | undefined,
  binName: string | undefined,
): string | undefined {
  if (binName) return binName
  if (!metadata?.name) return undefined
  return metadata.name.includes('/')
    ? metadata.name.slice(metadata.name.lastIndexOf('/') + 1)
    : metadata.name
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error
}
