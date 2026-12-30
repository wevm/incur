import * as fs from 'node:fs/promises'
import * as path from 'node:path'

import type { Target } from './binaryBuild.js'
import { type Language, manifestDirectory, unixTargets } from './binaryLanguage.js'

/** Platform names by canonical target: of wheels in uv, and of interpreters in pex. */
const pythonTargets: Partial<Record<Target, { pex: string; uv: string }>> = {
  'darwin-arm64': { pex: 'macos-aarch64', uv: 'aarch64-apple-darwin' },
  'darwin-x64': { pex: 'macos-x86_64', uv: 'x86_64-apple-darwin' },
  'linux-arm64-glibc': { pex: 'linux-aarch64', uv: 'aarch64-manylinux_2_28' },
  'linux-arm64-musl': { pex: 'musl-linux-aarch64', uv: 'aarch64-unknown-linux-musl' },
  'linux-x64-glibc-baseline': { pex: 'linux-x86_64', uv: 'x86_64-manylinux_2_28' },
  'linux-x64-musl-baseline': { pex: 'musl-linux-x86_64', uv: 'x86_64-unknown-linux-musl' },
}

/** Packages the interpreter and the CLI into one program. Pinned, so that builds are repeatable. */
const pex = 'pex==2.109.6'

/** Release of the interpreters at https://github.com/astral-sh/python-build-standalone. */
const interpreters = '20261215'

/** Interpreter of a project without a `.python-version` file. */
const defaultPython = '3.13'

/** Prints the parts of `pyproject.toml` that a build needs. */
const readProject = `import json, tomllib
project = tomllib.load(open("pyproject.toml", "rb")).get("project", {})
print(json.dumps({key: project.get(key) for key in ("scripts", "urls", "version")}))`

type Metadata = {
  scripts?: Record<string, string> | null | undefined
  urls?: Record<string, string> | null | undefined
  version?: string | null | undefined
}

/** Python CLIs, named by the directory of their `pyproject.toml`. Programs carry an interpreter. */
export const python: Language = {
  name: 'Python',
  async detect(options) {
    const directory = await manifestDirectory(options, 'pyproject.toml')
    if (!directory) return undefined
    const manifest = path.join(directory, 'pyproject.toml')
    const uv = (args: string[], target?: Target) =>
      options.execute('uv', args, { cwd: directory, target })
    try {
      await uv(['--version'])
    } catch (error) {
      throw new Error('uv is required to build standalone binaries. Install uv and try again.', {
        cause: error,
      })
    }
    const metadata = JSON.parse(
      (await uv(['run', '--no-project', '--python', defaultPython, 'python', '-c', readProject])) ||
        '{}',
    ) as Metadata

    const scripts = Object.entries(metadata.scripts ?? {})
    const script =
      // An explicit matching name selects a script.
      scripts.find(([name]) => name === options.name) ??
      // A single script is unambiguous, and an explicit name renames its release assets.
      (scripts.length === 1 ? scripts[0] : undefined)
    if (!script)
      throw new Error(
        scripts.length === 0
          ? `Python project has no program in [project.scripts]: ${manifest}`
          : `Python project has multiple programs. Select one with --name: ${scripts.map(([name]) => name).join(', ')}`,
      )
    const pinned = await fs
      .readFile(path.join(directory, '.python-version'), 'utf8')
      .catch(() => '')
    const version = pinned.match(/^\s*(\d+\.\d+)/)?.[1] ?? defaultPython
    let requirements: string[] = []

    return {
      directory,
      entry: manifest,
      manifest: 'pyproject.toml',
      name: script[0],
      repository: Object.entries(metadata.urls ?? {}).find(([label]) =>
        /^(repository|source)$/i.test(label),
      )?.[1],
      targets: unixTargets,
      version: metadata.version ?? undefined,
      versionHint: 'Python cannot embed a version, so set the one in the source to match.',
      async prepare({ staging }) {
        if (!(await hasLock(directory))) return
        const file = path.join(staging, 'requirements.txt')
        const flags = ['--frozen', '--no-dev', '--no-editable', '--no-emit-project', '--quiet']
        await uv(['export', ...flags, '--output-file', file])
        requirements = ['--requirements', file]
      },
      async compile({ file, staging, target }) {
        const platform = pythonTargets[target]!
        const packages = path.join(staging, 'python', target)
        const program = path.join(staging, 'program')
        // uv takes the wheels of the target, and fails for a package that only builds elsewhere.
        const install = ['pip', 'install', '--quiet', '--target', packages, '--python', version]
        const platformFlags = ['--python-version', version, '--python-platform', platform.uv]
        await uv([...install, ...platformFlags, ...requirements, '.'], target)
        await uv(
          [
            'tool',
            'run',
            '--from',
            pex,
            'pex',
            '--venv',
            '--sources-directory',
            packages,
            '--entry-point',
            script[1],
            '--scie',
            'eager',
            '--scie-only',
            '--scie-pbs-release',
            interpreters,
            '--scie-pbs-stripped',
            '--scie-python-version',
            version,
            '--scie-platform',
            platform.pex,
            // The other styles are ambiguous, or give every platform the program of this computer.
            '--scie-name-style',
            'platform-file-suffix',
            // Environment variables must not turn the program into a plain interpreter.
            '--no-scie-pex-entrypoint-env-passthrough',
            '--output-file',
            program,
          ],
          target,
        )
        await fs.rename(`${program}-${platform.pex}`, file)
      },
    }
  },
}

/** Returns whether the project or its workspace has a `uv.lock`. */
async function hasLock(directory: string): Promise<boolean> {
  const stat = await fs.stat(path.join(directory, 'uv.lock')).catch(() => undefined)
  if (stat) return true
  const parent = path.dirname(directory)
  return parent !== directory && hasLock(parent)
}
