import * as fs from 'node:fs/promises'
import * as path from 'node:path'

import type { Target } from './binaryBuild.js'
import { type Language, manifestDirectory, unixTargets } from './binaryLanguage.js'

/** Zig targets by canonical target. Static Linux programs run with glibc and with musl. */
const zigTargets: Partial<Record<Target, string>> = {
  'darwin-arm64': 'aarch64-macos',
  'darwin-x64': 'x86_64-macos',
  'linux-arm64-glibc': 'aarch64-linux-musl',
  'linux-arm64-musl': 'aarch64-linux-musl',
  'linux-x64-glibc-baseline': 'x86_64-linux-musl',
  'linux-x64-musl-baseline': 'x86_64-linux-musl',
}

/** Zig CLIs, named by the directory of their `build.zig`. */
export const zig: Language = {
  name: 'Zig',
  async detect(options) {
    const directory = await manifestDirectory(options, 'build.zig')
    if (!directory) return undefined
    const manifest = await fs
      .readFile(path.join(directory, 'build.zig.zon'), 'utf8')
      .catch(() => '')
    return {
      directory,
      entry: path.join(directory, 'build.zig'),
      manifest: 'build.zig.zon',
      name: manifest.match(/^\s*\.name = \.@?"?([^",\s]+)"?,/m)?.[1],
      targets: unixTargets,
      version: manifest.match(/^\s*\.version = "([^"]+)",/m)?.[1],
      versionHint: 'Zig cannot embed a version, so set the one in the source to match.',
      async prepare({ execute }) {
        try {
          await execute('zig', ['version'], { cwd: directory })
        } catch (error) {
          throw new Error(
            'Zig is required to build standalone binaries. Install Zig and try again.',
            { cause: error },
          )
        }
      },
      async compile({ execute, file, name, staging, target }) {
        const prefix = path.join(staging, 'zig', target)
        const args = ['build', '--release=safe', `-Dtarget=${zigTargets[target]}`]
        await execute('zig', [...args, '--prefix', prefix], { cwd: directory, target })
        const programs = await fs.readdir(path.join(prefix, 'bin')).catch((): string[] => [])
        if (!programs.includes(name))
          throw new Error(
            `build.zig does not install a program named ${name}. ${programs.length > 0 ? `Pass --name with one of: ${programs.join(', ')}.` : 'Install one with b.installArtifact.'}`,
          )
        await fs.copyFile(path.join(prefix, 'bin', name), file)
      },
    }
  },
}
