/**
 * Compares a port with the TypeScript reference: runs every case with both through `run.ts`,
 * normalizes durations, prints the cases that differ, and exits with 1 when any does.
 *
 * Usage: `node --import tsx langs/_differential/compare.ts <program> [cases-file]`. The program
 * serves one case per process, as `run.ts` describes under `INCUR_PORT`.
 */
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as url from 'node:url'

const dir = path.dirname(url.fileURLToPath(import.meta.url))
const [program, file = path.join(dir, 'cases.json')] = process.argv.slice(2)
if (!program) throw new Error('Usage: compare.ts <program> [cases-file]')

const cases = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown[]
const reference = run({})
const port = run({ INCUR_PORT: path.resolve(program) })

let failed = 0
for (const [index, c] of cases.entries()) {
  if (reference[index] === port[index]) continue
  failed++
  console.log(`case ${index}: ${JSON.stringify(c)}`)
  console.log(`  expected ${reference[index]}\n  received ${port[index]}\n`)
}
console.log(`${cases.length - failed} of ${cases.length} cases match`)
if (failed > 0) process.exitCode = 1

/** Runs every case and returns each result as text with durations normalized. */
function run(env: Record<string, string>) {
  const args = ['--import', 'tsx', path.join(dir, 'run.ts'), path.resolve(file)]
  const { status, stdout } = spawnSync(process.execPath, args, {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    maxBuffer: 1 << 30,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  if (status !== 0) throw new Error(`run.ts exited with ${status}`)
  return (JSON.parse(stdout) as unknown[]).map((result) =>
    JSON.stringify(result).replace(/(?<![A-Za-z0-9])\d+ms(?![A-Za-z0-9])/g, '<n>ms'),
  )
}
