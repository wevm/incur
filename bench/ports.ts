/**
 * Benchmarks the npm example of the TypeScript package and every language port: time to the first
 * byte of output, time to exit, CPU time, peak memory, and size.
 *
 * Usage: `node --import tsx bench/ports.ts [--runs 100] [--json <file>]` on Linux, from the
 * repository root, with `cc`, Cargo, Zig, uv, and Blood on `PATH`. It builds each port in release
 * mode under `bench/.ports`, checks that all of them print the same bytes, and then runs them in
 * random order so that drift on the machine affects every port alike.
 */
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: { json: { type: 'string' }, runs: { type: 'string', default: '100' } },
})
const runs = Number(values.runs)
const root = path.resolve(import.meta.dirname, '..')
const out = path.join(root, 'bench/.ports')
const home = path.join(out, 'home')
const node = process.execPath

/** A program to measure. */
type Port = {
  /** The command that starts it. */
  command: string[]
  /** What a user installs besides a language runtime, in bytes. */
  size: number
}

/** One invocation every port runs. */
type Scenario = {
  /** The arguments. */
  argv: string[]
  /** The number of runs. */
  runs: number
  /** Standard input. */
  stdin?: string | undefined
}

/** One measured run. */
type Sample = { cpu: number; exit: number; first: number; rss: number }

const calls = 1_000
const scenarios: Record<string, Scenario> = {
  '--version': { argv: ['--version'], runs },
  'install express -D': { argv: ['install', 'express', '-D'], runs },
  '--help': { argv: ['--help'], runs },
  '--llms-full': { argv: ['--llms-full'], runs },
  [`--mcp, ${calls} tool calls`]: {
    argv: ['--mcp'],
    runs: Math.ceil(runs / 5),
    stdin: session(calls),
  },
}

fs.mkdirSync(home, { recursive: true })
const launcher = path.join(out, 'spawn')
sh('cc', ['-O2', '-o', launcher, 'bench/spawn.c'])
const ports = build()
const results: Record<string, Record<string, Sample[]>> = {}

for (const [name, scenario] of Object.entries(scenarios)) {
  const stdin = path.join(out, 'stdin')
  fs.writeFileSync(stdin, scenario.stdin ?? '')
  const samples: Record<string, Sample[]> = {}
  let expected: string | undefined
  for (const [port, { command }] of Object.entries(ports)) {
    // The first run warms the page cache and is not counted.
    measure(command, scenario.argv, stdin)
    samples[port] = []
    const text = fs.readFileSync(path.join(out, 'stdout'), 'utf8')
    expected ??= text
    if (text !== expected || !text) throw new Error(`${port} prints something else for ${name}`)
    // Matching errors would pass the comparison, so check that every call ran the command.
    if (scenario.stdin && text.split('"structuredContent":{"added":1').length !== calls + 1)
      throw new Error(`${port} fails tool calls`)
  }
  for (let i = 0; i < scenario.runs; i++)
    for (const port of shuffle(Object.keys(ports)))
      samples[port]!.push(measure(ports[port]!.command, scenario.argv, stdin))
  results[name] = samples
}

const cpu = os.cpus()[0]!.model.trim()
console.log(`${cpu}, ${os.cpus().length} CPUs, ${os.type()} ${os.release()}`)
console.log(`Medians, with the 10th to 90th percentile of the time to exit.\n`)
for (const [name, samples] of Object.entries(results)) {
  console.log(`### \`${name}\`\n`)
  console.log('| Port | First output | Exit | CPU | Peak memory |')
  console.log('| --- | ---: | ---: | ---: | ---: |')
  for (const [port, list] of Object.entries(samples)) {
    const at = (key: keyof Sample, q = 0.5) =>
      quantile(
        list.map((s) => s[key]),
        q,
      )
    const spread = `${ms(at('exit', 0.1))}–${ms(at('exit', 0.9))}`
    console.log(
      `| ${port} | ${ms(at('first'))} ms | ${ms(at('exit'))} ms (${spread}) | ${ms(at('cpu'))} ms | ${mb(at('rss') * 1024)} MB |`,
    )
  }
  console.log()
}
console.log('### Size\n\n| Port | Installed |\n| --- | ---: |')
for (const [port, { size }] of Object.entries(ports)) console.log(`| ${port} | ${mb(size)} MB |`)

if (values.json) {
  const sizes = Object.fromEntries(Object.entries(ports).map(([k, v]) => [k, v.size]))
  fs.writeFileSync(values.json, JSON.stringify({ cpu, results, sizes }))
}

/** Builds every port in release mode. */
function build(): Record<string, Port> {
  // TypeScript runs as published: compiled JavaScript next to its dependencies.
  const ts = path.join(out, 'typescript')
  fs.rmSync(ts, { force: true, recursive: true })
  const options = ['--noEmit', 'false', '--declaration', 'false', '--declarationMap', 'false']
  const dist = path.join(ts, 'node_modules/incur/dist')
  sh('pnpm', [
    'exec',
    'tsc',
    '-p',
    'tsconfig.json',
    '--outDir',
    dist,
    '--sourceMap',
    'false',
    ...options,
  ])
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  fs.copyFileSync(path.join(root, 'package.json'), path.join(ts, 'node_modules/incur/package.json'))
  const { dependencies } = manifest as { dependencies: Record<string, string> }
  fs.writeFileSync(
    path.join(ts, 'package.json'),
    JSON.stringify({ dependencies, private: true, type: 'module' }),
  )
  const incur = path.join(out, 'incur')
  fs.rmSync(incur, { force: true, recursive: true })
  fs.renameSync(path.join(ts, 'node_modules/incur'), incur)
  sh('npm', ['install', '--silent', '--no-audit', '--no-fund', '--no-package-lock'], ts)
  fs.renameSync(incur, path.join(ts, 'node_modules/incur'))
  fs.copyFileSync(path.join(root, 'examples/npm/cli.ts'), path.join(ts, 'cli.js'))
  // `incur build` makes the standalone binary, compiled ahead of time.
  const target = process.arch === 'arm64' ? 'linux-arm64-glibc' : 'linux-x64-glibc-baseline'
  const bun = path.join(out, `bun/npm-${target}`)
  const cli = path.join(ts, 'node_modules/incur/dist/cli/index.js')
  const flags = ['--name', 'npm', '--version', '10.9.2', '--target', target]
  const build = [node, cli, 'build', 'cli.js', '--output', path.dirname(bun), ...flags]
  // The binary's builder runs `bun`, a development dependency of this repository.
  const bin = path.join(root, 'node_modules/.bin')
  sh('env', [`PATH=${bin}:${process.env.PATH}`, ...build], ts)

  const python = path.join(out, 'python')
  sh('uv', ['venv', '--quiet', '--clear', python])
  const interpreter = path.join(python, 'bin/python')
  sh('uv', [
    'pip',
    'install',
    '--quiet',
    '--compile-bytecode',
    '--python',
    interpreter,
    'langs/python',
  ])
  // Installed scripts import their module, whose bytecode Python caches.
  const site = execFileSync(interpreter, ['-c', 'import site; print(site.getsitepackages()[0])'])
  const packages = site.toString().trim()
  fs.copyFileSync(path.join(root, 'langs/python/examples/npm.py'), path.join(packages, 'npm.py'))
  const script = path.join(python, 'bin/npm')
  fs.writeFileSync(script, `#!${interpreter}\nfrom npm import main\nmain()\n`, { mode: 0o755 })

  const rust = path.join(root, 'langs/rust')
  sh('cargo', ['build', '--quiet', '--release', '--package', 'incur', '--example', 'npm'], rust)
  const zig = path.join(out, 'npm-zig')
  const modules = ['--dep', 'incur', '-Mroot=examples/npm.zig', '-Mincur=src/root.zig']
  sh(
    'zig',
    ['build-exe', '-O', 'ReleaseFast', ...modules, `-femit-bin=${zig}`],
    path.join(root, 'langs/zig'),
  )
  // The static build the README recommends. It needs `musl-dev`.
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
  const blood = path.join(out, 'npm-blood')
  sh(
    'blood',
    [
      'build',
      'examples.npm.main',
      '--release',
      '--opt',
      's',
      '--lto',
      'thin',
      '--target',
      `${arch}-unknown-linux-musl`,
      '-o',
      blood,
    ],
    path.join(root, 'langs/blood'),
  )

  const cargo = path.join(
    process.env.CARGO_TARGET_DIR ?? path.join(rust, 'target'),
    'release/examples/npm',
  )
  return {
    'TypeScript (Node.js)': { command: [node, path.join(ts, 'cli.js')], size: size(ts) },
    'TypeScript (Bun binary)': { command: [bun], size: size(bun) },
    Python: { command: [interpreter, script], size: size(path.join(packages, 'incur')) },
    Rust: native('npm-rust', cargo),
    Zig: native('npm-zig', zig),
    Blood: native('npm-blood', blood),
  }
}

/** Strips a native binary, so that every port ships without debug information. */
function native(name: string, file: string): Port {
  const target = path.join(out, `${name}-stripped`)
  sh('strip', ['-o', target, file])
  return { command: [target], size: size(target) }
}

/** Runs a command once. */
function measure(command: string[], argv: string[], stdin: string): Sample {
  const stdout = path.join(out, 'stdout')
  const text = execFileSync(launcher, [stdin, stdout, ...command, ...argv], {
    encoding: 'utf8',
    env: { HOME: home, PATH: process.env.PATH },
  })
  const [first, exit, cpu, rss, code] = text.split(' ').map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ]
  if (code !== 0) throw new Error(`${command.join(' ')} ${argv.join(' ')} exited with ${code}`)
  return { cpu, exit, first, rss }
}

/** The input of an MCP client that initializes and then calls a tool `count` times. */
function session(count: number) {
  const initialize = {
    capabilities: {},
    clientInfo: { name: 'bench', version: '1.0.0' },
    protocolVersion: '2025-06-18',
  }
  const messages: object[] = [
    { id: 0, jsonrpc: '2.0', method: 'initialize', params: initialize },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
  ]
  for (let id = 1; id <= count; id++) {
    // Clients reach commands through this tool unless a CLI lists its tools directly.
    const args = { arguments: { package: 'express', saveDev: true }, name: 'install' }
    const params = { arguments: args, name: 'call_write_tool' }
    messages.push({ id, jsonrpc: '2.0', method: 'tools/call', params })
  }
  return messages.map((message) => `${JSON.stringify(message)}\n`).join('')
}

/** The bytes in a file or directory. */
function size(file: string): number {
  const stat = fs.lstatSync(file)
  if (!stat.isDirectory()) return stat.size
  return fs.readdirSync(file).reduce((sum, name) => sum + size(path.join(file, name)), 0)
}

/** Interpolates a quantile. */
function quantile(list: number[], q: number) {
  const sorted = list.toSorted((a, b) => a - b)
  const at = (sorted.length - 1) * q
  const low = sorted[Math.floor(at)]!
  return low + (sorted[Math.ceil(at)]! - low) * (at % 1)
}

/** Returns a list in random order. */
function shuffle<item>(list: item[]) {
  return list
    .map((item) => [Math.random(), item] as const)
    .toSorted((a, b) => a[0] - b[0])
    .map((pair) => pair[1])
}

/** Formats nanoseconds as milliseconds. */
function ms(value: number) {
  return (value / 1e6).toFixed(value < 1e7 ? 2 : 1)
}

/** Formats bytes as megabytes. */
function mb(value: number) {
  return (value / 1e6).toFixed(1)
}

/** Runs a build command. */
function sh(command: string, args: string[], cwd = root) {
  execFileSync(command, args, { cwd, stdio: ['ignore', 'ignore', 'inherit'] })
}
