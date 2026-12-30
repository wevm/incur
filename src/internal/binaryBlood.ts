import * as fs from 'node:fs/promises'
import * as path from 'node:path'

import type { Target } from './binaryBuild.js'
import { type Language, sameSystem, unixTargets } from './binaryLanguage.js'

/** Blood targets by canonical target. Static Linux programs run with glibc and with musl. */
const bloodTargets: Partial<Record<Target, string>> = {
  'darwin-arm64': 'macos-arm64',
  'darwin-x64': 'macos-x64',
  'linux-arm64-glibc': 'aarch64-unknown-linux-musl',
  'linux-arm64-musl': 'aarch64-unknown-linux-musl',
  'linux-x64-glibc-baseline': 'x86_64-unknown-linux-musl',
  'linux-x64-musl-baseline': 'x86_64-unknown-linux-musl',
}

/** Blood CLIs, named by their main function, such as `app.main`. */
export const blood: Language = {
  name: 'Blood',
  async detect({ cwd, entry }) {
    if (!/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)+$/.test(entry) || /\.[cm]?[jt]sx?$/.test(entry))
      return undefined
    const directory = await findRoot(cwd)
    if (!directory) return undefined
    return {
      directory,
      entry,
      name: entry.split('.')[0],
      targets: unixTargets,
      versionHint: 'Blood cannot embed a version, so set the one in the source to match.',
      limit: ({ host }) => sameSystem('Blood', unixTargets, host),
      async prepare({ execute }) {
        try {
          await execute('blood', ['--version'], { cwd: directory })
        } catch (error) {
          throw new Error(
            'Blood is required to build standalone binaries. Install Blood and try again.',
            { cause: error },
          )
        }
        // `blood show` needs the dependencies, and only a build downloads them by itself.
        const locked = await fs.stat(path.join(directory, 'package.lock')).catch(() => undefined)
        if (locked) await execute('blood', ['pkg', 'fetch'], { cwd: directory })
        try {
          await execute('blood', ['show', entry, '--sig'], { cwd: directory })
        } catch (error) {
          if (!String(error).includes('error: not found')) throw error
          throw new Error(`Entrypoint does not exist: ${entry}`, { cause: error })
        }
      },
      async compile({ execute, file, target }) {
        const flags = ['--release', '--opt', 's', '--lto', 'thin']
        await execute(
          'blood',
          ['build', entry, ...flags, '--target', bloodTargets[target]!, '-o', file],
          // Blood needs AVX2 by default, and the asset names promise baseline CPUs.
          { cwd: directory, env: { BLOOD_CPU: process.env.BLOOD_CPU ?? 'generic' }, target },
        )
      },
    }
  },
}

/** Returns the closest workspace, or the closest package outside a workspace. */
async function findRoot(directory: string): Promise<string | undefined> {
  let root: string | undefined
  for (let current = directory; ; current = path.dirname(current)) {
    const files = await fs.readdir(current).catch((): string[] => [])
    if (files.includes('workspace.blood')) return current
    if (files.includes('package.blood')) root ??= current
    if (path.dirname(current) === current) return root
  }
}
