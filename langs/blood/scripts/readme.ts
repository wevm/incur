/**
 * Compiles every program in the READMEs that show Blood and checks the output they promise.
 *
 * A program is a `blood` block that starts with `namespace app`. In the `sh` block after it, each
 * `$ <cli> <args>` line runs the program and the `# →` lines below it are the expected output.
 *
 * Usage: `node scripts/readme.ts` from `langs/blood`.
 */
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'incur-readme-'))
const app = path.join(dir, 'app')
const caps = 'caps: [.Clock, .Env, .Fs, .Process, .Random, .Stdio]'
fs.cpSync('incur', path.join(dir, 'incur'), { recursive: true })
fs.mkdirSync(app)
fs.writeFileSync(path.join(dir, 'workspace.blood'), 'Workspace { members: ["incur", "app"] }\n')
fs.writeFileSync(
  path.join(app, 'package.blood'),
  `Package { name: "app", deps: [Dep { name: "incur", ${caps} }] }\n`,
)
execFileSync('blood', ['pkg', 'lock'], { cwd: dir, stdio: 'inherit' })

let programs = 0
let failed = 0
const built = new Set<string>()
for (const file of ['README.md', '../README.md', '../../README.md']) {
  const text = fs.readFileSync(file, 'utf8')
  const pattern = /```blood\n(namespace app\n[^]*?)```\n\n```sh\n([^]*?)```/g
  for (const [, source, shell] of text.matchAll(pattern) as Iterable<[string, string, string]>) {
    // The READMEs share a program, which needs compiling once.
    if (built.has(source + shell)) continue
    built.add(source + shell)
    programs++
    const binary = path.join(dir, `program-${programs}`)
    fs.writeFileSync(path.join(app, 'main.blood'), source)
    execFileSync('blood', ['build', 'app.main', '-o', binary], { cwd: dir, stdio: 'inherit' })
    for (const run of shell.trim().split('\n\n')) {
      const [command, ...lines] = run.split('\n')
      const expected = lines.map((line) => `${line.replace(/^# → ?/, '')}\n`).join('')
      const args = command!.split(' ').slice(2)
      const received = execFileSync(binary, args, { encoding: 'utf8' })
      if (received === expected) continue
      failed++
      console.error(`${file}: ${command}\nexpected:\n${expected}received:\n${received}`)
    }
  }
}
fs.rmSync(dir, { recursive: true })
console.log(`${programs} programs, ${failed} wrong outputs`)
if (programs === 0 || failed > 0) process.exitCode = 1
