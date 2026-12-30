/**
 * Compares the standalone build of a language with the TypeScript reference. The same small CLI in
 * both languages goes through `incur build --installer`, and this script compares the release
 * files, the installer, the installed programs, and the errors of the build. It prints each check
 * that fails and exits with 1 when any does.
 *
 * Usage: `node --import tsx langs/_binaries/compare.ts <language> [--alpine]` from any directory,
 * with Bun and the compiler of the language on `PATH`. `--alpine` also installs and runs the
 * program in Alpine Linux, with Docker.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as url from 'node:url'
import { parseArgs } from 'node:util'
import { gunzipSync } from 'node:zlib'

import { hostTarget, targets } from '../../src/internal/binaryBuild.js'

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

type Build = {
  artifacts: { asset: string; executable: string; sha256: string; target: string }[]
  checksums: string
  installers: { shell: string }
  output: string
}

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
  options: { alpine: { type: 'boolean', default: false } },
})
const language = positionals[0] ?? ''
const fixture = fixtures[language]
if (!fixture) throw new Error(`Usage: compare.ts <${Object.keys(fixtures).join('|')}> [--alpine]`)

const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'incur-binaries-')))
const home = path.join(work, 'home')
fs.mkdirSync(home)
const host = hostTarget()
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
  // The reference compiles the program of this computer. Placeholders stand for the others, so
  // that it does not download a Bun runtime for each.
  const reference = path.join(dir, 'typescript')
  const placeholders = path.join(work, 'placeholders')
  fs.mkdirSync(placeholders)
  for (const target of targets) {
    if (target === host) continue
    const extension = target.startsWith('windows-') ? '.exe' : ''
    fs.writeFileSync(path.join(placeholders, `frog-${target}${extension}`), target)
  }
  const expected = build(reference, fixtures.typescript!.entry, 'reference', [
    '--prebuilt',
    placeholders,
  ])

  const directory = fixture.setup?.(path.join(work, 'project')) ?? path.join(dir, language)
  const received = build(directory, fixture.entry, 'release', [])
  const held = received.artifacts.map(({ target }) => target)
  console.log(`${language}: built ${held.join(', ')} on ${host}`)

  // Release files.
  const names = (value: Build) =>
    value.artifacts
      .filter(({ target }) => held.includes(target))
      .map(({ asset, target }) => `${target} ${path.basename(asset)}`)
      .sort()
  equal('asset names', names(expected), names(received))
  equal('program for this computer', true, held.includes(host!))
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
  }

  // Installer.
  const script = (value: Build) => fs.readFileSync(value.installers.shell, 'utf8')
  const guard = /^case "\$target" in\n[^]*?\nesac\n\n/m
  equal('install.sh', script(expected), script(received).replace(guard, ''))
  const missing = ['darwin-arm64', 'linux-x64-musl-baseline'].find((item) => !held.includes(item))
  if (missing)
    equal(
      'installer without a program for the computer',
      { exit: 1, stderr: `error: frog 1.2.3 has no program for ${missing}\n`, stdout: '' },
      installAs(received, missing),
    )
  const programs = [expected, received].map((value) => install(value))

  // Installed programs.
  const runInAlpine = values.alpine ? alpine(received) : undefined
  for (const argv of cases) {
    const [reference, port] = programs.map((program) => run(program, argv, { env: { HOME: home } }))
    equal(`frog ${argv.join(' ')}`, reference, port)
    if (runInAlpine) equal(`frog ${argv.join(' ')} in Alpine`, reference, runInAlpine(argv))
  }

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
      // The reason and the alternative belong to the language.
      .replace(/^.* only builds for .*?this computer/, '<reason>')
      .replace(', or pass --no-aot', '')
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
  const other = host?.startsWith('darwin-') ? 'linux-arm64-musl' : 'darwin-arm64'
  if (language !== 'typescript' && !held.includes(other))
    equal(
      'target of another computer',
      error(reference, fixtures.typescript!.entry, ['--aot', '--target', other]),
      error(directory, fixture.entry, ['--version', '1.2.3', '--target', other]),
    )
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
function build(cwd: string, entry: string, output: string, args: string[]): Build {
  const result = incur(cwd, [
    'build',
    entry,
    '--json',
    '--version',
    '1.2.3',
    '--output',
    path.join(work, output),
    ...flags,
    ...args,
  ])
  if (result.exit !== 0) throw new Error(`incur build failed: ${result.stdout}${result.stderr}`)
  return JSON.parse(result.stdout) as Build
}

function incur(cwd: string, args: string[]) {
  const cli = ['--import', import.meta.resolve('tsx'), path.join(root, 'src/cli/index.ts')]
  return run(process.execPath, [...cli, ...args], { cwd })
}

/** Runs the installer from local files, and returns the installed program. */
function install(value: Build) {
  const directory = `${value.output}-installed`
  const script = path.join(root, 'release/scripts/test-installer.sh')
  const { exit, stderr } = run('sh', [script, value.output, directory], {
    env: { ...release, HOME: home },
  })
  equal(`installer of ${path.basename(value.output)}`, { exit: 0, stderr: '' }, { exit, stderr })
  return path.join(directory, 'frog')
}

/** Runs the installer as a computer of another target would. */
function installAs(value: Build, target: string) {
  const bin = fs.mkdtempSync(path.join(work, 'bin-'))
  const [system, machine] = target.split('-') as [string, string]
  const names = { arm64: 'arm64', darwin: 'Darwin', linux: 'Linux', x64: 'x86_64' }
  const print = (text: string) => `printf '%s\\n' '${text}'`
  const uname = `#!/bin/sh\nif [ "$1" = -s ]; then ${print(names[system as 'linux'])}; else ${print(names[machine as 'x64'])}; fi\n`
  fs.writeFileSync(path.join(bin, 'uname'), uname, { mode: 0o755 })
  fs.writeFileSync(path.join(bin, 'ldd'), `#!/bin/sh\n${print('musl libc')}\n`, { mode: 0o755 })
  return run('sh', [value.installers.shell], {
    env: { HOME: home, PATH: `${bin}:${process.env.PATH}` },
  })
}

/** Installs a program in an Alpine Linux container, and returns a function that runs it there. */
function alpine(value: Build) {
  const scripts = path.join(root, 'release/scripts')
  const volumes = [`${scripts}:/scripts:ro`, `${value.output}:/release:ro`]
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
