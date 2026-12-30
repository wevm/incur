/**
 * Writes `incur/startup.order`: the functions common commands run, those of `--version` first. The
 * wevm fork of Blood places them first in a release binary, so a starting CLI touches few pages of
 * code.
 *
 * It records the npm example under Valgrind and leaves out the example's own functions. Run it after
 * a change that adds or renames functions; a name the file misses only costs startup time.
 *
 * Usage: `node scripts/order.ts` from `langs/blood` on x86-64 Linux, with Blood, Valgrind, and
 * `musl-dev`.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'incur-order-'))
const binary = path.join(dir, 'npm')
const target = ['--target', 'x86_64-unknown-linux-musl', '--symbols', '-o', binary]
execFileSync(
  'blood',
  ['build', 'examples.npm.main', '--release', '--opt', 's', '--lto', 'thin', ...target],
  {
    stdio: 'inherit',
  },
)

// Names by address: functions the linker folded share one, and Valgrind may print only the address.
const names = new Map<string, string[]>()
const addresses = new Map<string, string>()
for (const line of execFileSync('nm', [binary], { encoding: 'utf8', maxBuffer: 2 ** 28 }).split(
  '\n',
)) {
  const [address, , name] = line.split(' ')
  if (!name) continue
  names.set(address!, [...(names.get(address!) ?? []), name])
  addresses.set(name, address!)
}

const requests = [
  [
    'initialize',
    {
      capabilities: {},
      clientInfo: { name: 'order', version: '1.0.0' },
      protocolVersion: '2025-06-18',
    },
  ],
  ['tools/list', {}],
  [
    'tools/call',
    { arguments: { arguments: { package: 'express' }, name: 'install' }, name: 'call_write_tool' },
  ],
].map(([method, params], id) => `${JSON.stringify({ id, jsonrpc: '2.0', method, params })}\n`)

const order = new Set<string>()
for (const argv of [
  ['--version'],
  ['install', 'express', '-D'],
  ['--help'],
  ['--llms-full'],
  ['install', '--help'],
  ['install'],
  ['--mcp'],
  ['install', 'express', '--format', 'json'],
  ['unknown'],
]) {
  const profile = path.join(dir, 'profile')
  const valgrind = ['--tool=callgrind', `--callgrind-out-file=${profile}`, binary, ...argv]
  const { error } = spawnSync('valgrind', valgrind, {
    env: { HOME: dir, PATH: process.env.PATH },
    input: requests.join(''),
  })
  if (error) throw error
  for (const [, found] of fs.readFileSync(profile, 'utf8').matchAll(/^c?fn=\(\d+\) (.+)$/gm)) {
    const name = found!.replace(/'\d+$/, '')
    const address = name.startsWith('0x') ? name.slice(2).padStart(16, '0') : addresses.get(name)
    for (const alias of names.get(address ?? '') ?? [])
      if (!alias.includes('examples')) order.add(alias)
  }
}
fs.rmSync(dir, { recursive: true })
if (order.size === 0) throw new Error('Valgrind recorded no functions')
fs.writeFileSync('incur/startup.order', `${[...order].join('\n')}\n`)
console.log(`${order.size} functions`)
