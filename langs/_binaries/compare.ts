/**
 * Compares the standalone build of a language with the TypeScript reference. The same small CLI in
 * both languages goes through `incur build --installer`, and this script compares the release
 * files, the installer, the installed programs, and the errors of the build. It prints each check
 * that fails and exits with 1 when any does.
 *
 * Usage: `node --import tsx langs/_binaries/compare.ts <language> [options]` from any directory,
 * with Bun and the compiler of the language on `PATH`. `--alpine` also installs and runs the
 * program in Alpine Linux, with Docker. `--output <directory>` keeps the release files, and
 * `--release <directory>` installs and runs those from another computer instead of building.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as url from 'node:url'
import { parseArgs } from 'node:util'
import { gunzipSync } from 'node:zlib'

import * as BinaryBuild from '../../src/internal/binaryBuild.js'

/** How the fixture of a language is built. */
type Fixture = {
  /** The argument of `incur build`. */
  entry: string
  /** An argument for a CLI that does not exist. */
  missing: string
  /** Alpine packages that the programs of this language need. */
  packages?: string[] | undefined
  /** Copies what the fixture needs beside it, and returns the directory to build in. */
  setup?: ((directory: string) => string) | undefined
}

type Result = { exit: number; stderr: string; stdout: string }

type Build = Pick<BinaryBuild.build.Result, 'artifacts' | 'checksums' | 'output'>

const dir = path.dirname(url.fileURLToPath(import.meta.url))
const root = path.resolve(dir, '../..')

const fixtures: Record<string, Fixture> = {
  // A Blood workspace cannot reach outside its directory, so it holds a copy of the library.
  blood: {
    entry: 'frog.main',
    missing: 'frog.missing',
    setup(directory) {
      fs.cpSync(path.join(dir, 'blood'), directory, { recursive: true })
      fs.cpSync(path.join(root, 'langs/blood/incur'), path.join(directory, 'incur'), {
        recursive: true,
      })
      const { exit, stderr } = run('blood', ['pkg', 'lock'], { cwd: directory })
      if (exit !== 0) throw new Error(stderr)
      return directory
    },
  },
  python: { entry: '.', missing: './missing' },
  rust: { entry: '.', missing: './missing' },
  // Bun links the C++ runtime dynamically.
  typescript: {
    entry: './cli.ts',
    missing: './missing.ts',
    packages: ['libstdc++', 'libgcc'],
  },
  zig: { entry: '.', missing: './missing' },
}

const cases = [
  ['--version'],
  ['--help'],
  ['jump', 'lily', '--high'],
  ['jump', 'lily', '--json'],
  ['sink'],
  ['jump'],
]

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    alpine: { type: 'boolean', default: false },
    output: { type: 'string' },
    release: { type: 'string' },
  },
})
const language = positionals[0] ?? ''
const fixture = fixtures[language]
if (!fixture) throw new Error(`Usage: compare.ts <${Object.keys(fixtures).join('|')}>`)

const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'incur-binaries-')))
const home = path.join(work, 'home')
fs.mkdirSync(home)
const host = BinaryBuild.hostTarget()
const release = {
  BINARY_NAME: 'frog',
  EXPECTED_VERSION: '1.2.3',
  GITHUB_REPOSITORY: 'example/frog',
  RELEASE_TAG: 'frog@1.2.3',
}
const containers: string[] = []
const flags = ['--installer', '--repository', 'example/frog', '--tag', 'frog@1.2.3']

let checks = 0
let failed = 0
try {
  await main(fixture)
} finally {
  if (containers.length > 0) docker(['rm', '--force', ...containers])
  fs.rmSync(work, { recursive: true, force: true })
}
console.log(`${language}: ${checks - failed} of ${checks} checks match`)
if (failed > 0) process.exitCode = 1

async function main(fixture: Fixture) {
  // The reference compiles only the program of this computer, so that it does not download a Bun
  // runtime for each of the others.
  const reference = path.join(dir, 'typescript')
  const expected = await BinaryBuild.build({
    cwd: reference,
    entry: fixtures.typescript!.entry,
    async execute(command, args, { cwd, target }) {
      const file = args.find((arg) => arg.startsWith('--outfile='))?.slice('--outfile='.length)
      if (file && target !== host) return fs.writeFileSync(file, target!)
      const { exit, stderr, stdout } = run(command, args, { cwd })
      if (exit !== 0) throw new Error(stderr)
      return stdout
    },
    installer: true,
    output: path.join(work, 'reference'),
    repository: release.GITHUB_REPOSITORY,
    tag: release.RELEASE_TAG,
    version: release.EXPECTED_VERSION,
  })
  if (values.release) return compareProgram(expected.output, path.resolve(values.release))

  const directory = fixture.setup?.(path.join(work, 'project')) ?? path.join(dir, language)
  const received = build(directory, fixture.entry, path.resolve(values.output ?? `${work}/release`))
  const held = received.artifacts.map(({ target }) => target)
  console.log(`${language}: built ${held.join(', ')} on ${host}`)

  // Release files.
  const names = (value: Build) =>
    value.artifacts
      .filter(({ target }) => held.includes(target))
      .map(({ asset, target }) => `${target} ${path.basename(asset)}`)
      .sort()
  equal('asset names', names(expected), names(received))
  equal(
    'SHA256SUMS',
    received.artifacts.map(({ asset }) => `${sha256(asset)}  ${path.basename(asset)}`),
    fs.readFileSync(received.checksums, 'utf8').trimEnd().split('\n'),
  )
  for (const { asset, executable, target } of received.artifacts) {
    const program = fs.readFileSync(executable)
    equal(`archive for ${target}`, true, gunzipSync(fs.readFileSync(asset)).equals(program))
    equal(`program for ${target}`, target.split('-').slice(0, 2).join('-'), platform(program))
    if (target.startsWith('linux-'))
      equal(
        `C library of ${target}`,
        false,
        loads(program, target.includes('musl') ? 'glibc' : 'musl'),
      )
    if (target === 'darwin-x64')
      equal(`thread-local data of ${target}`, true, alignsThreadData(program))
  }

  compareProgram(expected.output, received.output)

  // Errors.
  const error = (cwd: string, entry: string, args: string[]) => {
    const output = path.join(work, 'none')
    const { exit, stderr, stdout } = incur(cwd, [
      'build',
      entry,
      '--json',
      '--output',
      output,
      ...args,
    ])
    const message = String((JSON.parse(stdout) as { message?: string }).message)
      .replaceAll(path.resolve(cwd, entry), '<entry>')
      .replace(`: ${entry}`, ': <entry>')
      // Each language supports its own targets.
      .replace(/(?<=Supported targets: ).*/, '<targets>')
    return { exit, message, stderr }
  }
  const both = (name: string, args: string[], entry: 'entry' | 'missing' = 'entry') =>
    equal(
      name,
      error(reference, fixtures.typescript![entry], args),
      error(directory, fixture[entry], args),
    )
  both('missing entry', ['--version', '1.2.3'], 'missing')
  both('invalid version', ['--version', 'nope', ...flags])
  both('unknown target', ['--version', '1.2.3', '--target', 'freebsd-x64'])
  both('installer for some targets', ['--version', '1.2.3', '--target', 'darwin-arm64', ...flags])
}

/** Compares the installers in two release directories, and what the installed programs print. */
function compareProgram(expected: string, received: string) {
  const releases = [expected, received]
  const [reference, script] = releases.map((directory) =>
    fs.readFileSync(path.join(directory, 'install.sh'), 'utf8'),
  )
  equal('install.sh', reference, script)
  const programs = releases.map(install)
  const runInAlpine = values.alpine ? alpine(received) : undefined
  for (const argv of cases) {
    const [reference, port] = programs.map((program) => run(program, argv, { env: { HOME: home } }))
    equal(`frog ${argv.join(' ')}`, reference, port)
    if (runInAlpine) equal(`frog ${argv.join(' ')} in Alpine`, reference, runInAlpine(argv))
  }
}

/** Counts a check, and prints both values when they differ. */
function equal(name: string, expected: unknown, received: unknown) {
  checks++
  const [a, b] = [expected, received].map((value) => JSON.stringify(value, null, 2))
  if (a === b) return
  failed++
  console.log(`${name}:\n  expected ${a}\n  received ${b}\n`)
}

/** Builds a fixture with the CLI of this repository. */
function build(cwd: string, entry: string, output: string): Build {
  const result = incur(cwd, [
    'build',
    entry,
    '--json',
    '--version',
    '1.2.3',
    '--output',
    output,
    ...flags,
  ])
  if (result.exit !== 0) throw new Error(`incur build failed: ${result.stdout}${result.stderr}`)
  return JSON.parse(result.stdout) as Build
}

function incur(cwd: string, args: string[]) {
  const cli = ['--import', import.meta.resolve('tsx'), path.join(root, 'src/cli/index.ts')]
  return run(process.execPath, [...cli, ...args], { cwd })
}

/** Runs the installer from local files, and returns the installed program. */
function install(output: string) {
  const directory = fs.mkdtempSync(path.join(work, 'installed-'))
  const { exit, stderr } = run('sh', [path.join(dir, 'test-installer.sh'), output, directory], {
    env: { ...release, HOME: home },
  })
  equal(`installer of ${path.basename(output)}`, { exit: 0, stderr: '' }, { exit, stderr })
  return path.join(directory, 'frog')
}

/** Installs a program in an Alpine Linux container, and returns a function that runs it there. */
function alpine(output: string) {
  const volumes = [`${dir}:/scripts:ro`, `${output}:/release:ro`]
  const env = Object.entries(release).map(([key, value]) => `${key}=${value}`)
  const container = docker([
    'run',
    '--detach',
    '--rm',
    ...volumes.flatMap((volume) => ['--volume', volume]),
    ...env.flatMap((pair) => ['--env', pair]),
    'alpine:3.22',
    'sleep',
    '1800',
  ])
  containers.push(container)
  const { packages } = fixture!
  if (packages) docker(['exec', container, 'apk', 'add', '--no-cache', ...packages])
  docker(['exec', container, 'sh', '/scripts/test-installer.sh', '/release', '/tmp/bin'])
  return (argv: string[]) => run('docker', ['exec', container, '/tmp/bin/frog', ...argv])
}

/** Runs a Docker command that must succeed. */
function docker(args: string[]) {
  const { exit, stderr, stdout } = run('docker', args)
  if (exit !== 0) throw new Error(`docker ${args.join(' ')} failed: ${stdout}${stderr}`)
  return stdout.trim()
}

/** Returns the operating system and architecture that a program is compiled for. */
function platform(program: Buffer) {
  const machines: Record<number, string> = {
    0x3e: 'x64',
    0xb7: 'arm64',
    0x8664: 'x64',
    0xaa64: 'arm64',
    0x0100_0007: 'x64',
    0x0100_000c: 'arm64',
  }
  if (program.readUInt32BE(0) === 0x7f45_4c46) return `linux-${machines[program.readUInt16LE(18)]}`
  if (program.readUInt32LE(0) === 0xfeed_facf) return `darwin-${machines[program.readUInt32LE(4)]}`
  const header = program.readUInt32LE(0x3c)
  if (program.toString('latin1', header, header + 2) === 'PE')
    return `windows-${machines[program.readUInt16LE(header + 4)]}`
  return undefined
}

/** Returns whether a Linux program names the dynamic loader of a C library in its first page. */
function loads(program: Buffer, library: 'glibc' | 'musl') {
  return program.subarray(0, 4096).includes(library === 'glibc' ? '/ld-linux-' : '/ld-musl-')
}

/**
 * Returns whether each thread of a macOS program gets aligned variables. A thread's copy starts at the
 * first section, so the second must lie a multiple of its 16-byte alignment later. An Intel Mac
 * crashes on others, and only for some programs, since the linker's gap changes with their size.
 */
function alignsThreadData(program: Buffer) {
  const addresses = ['__thread_data', '__thread_bss'].map((name) => {
    const header = program.indexOf(`${name.padEnd(16, '\0')}__DATA`)
    return header === -1 ? undefined : program.readBigUInt64LE(header + 32)
  })
  const [data, zeros] = addresses
  return data === undefined || zeros === undefined || (zeros - data) % 16n === 0n
}

function sha256(file: string) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function run(
  command: string,
  args: string[],
  options: { cwd?: string; env?: Record<string, string> } = {},
): Result {
  const { error, status, stderr, stdout } = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: 'utf8',
    env: { ...process.env, ...options.env },
    maxBuffer: 1 << 26,
  })
  if (error) throw error
  return { exit: status ?? -1, stderr, stdout }
}
