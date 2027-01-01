import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'

import { build, hostTarget, type Target, targets } from './binaryBuild.js'
import { marker as installerMarker } from './binaryInstaller.js'

const decompress = promisify(gunzip)
const exec = promisify(execFile)

let directory: string
let entry: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'incur-binary-build-'))
  entry = join(directory, 'cli.ts')
  await writeFile(entry, 'console.log("fixture")\n')
})

afterEach(async () => {
  await rm(directory, { force: true, recursive: true })
})

describe('build', () => {
  test('builds the default target matrix with stable assets and embedded metadata', async () => {
    await writeFile(
      join(directory, 'package.json'),
      JSON.stringify({ name: '@example/frog', version: '1.2.3' }),
    )
    const calls: { args: string[]; target?: Target | undefined }[] = []
    const execute: build.Execute = async (_command, args, context) => {
      calls.push({ args, target: context.target })
      if (args[0] === '--version') return
      const output = args.find((arg) => arg.startsWith('--outfile='))!.slice('--outfile='.length)
      await writeFile(output, `${context.target}\n${args.join('\n')}\n`)
    }

    const result = await build({ entry, execute, host: 'linux-x64-glibc-baseline' })

    expect(result).toMatchObject({
      entry,
      name: 'frog',
      output: join(directory, 'dist', 'binaries'),
      version: '1.2.3',
    })
    expect(result.artifacts.map((artifact) => basename(artifact.executable))).toEqual([
      'frog-darwin-arm64',
      'frog-darwin-x64',
      'frog-linux-arm64-glibc',
      'frog-linux-x64-glibc-baseline',
      'frog-linux-arm64-musl',
      'frog-linux-x64-musl-baseline',
      'frog-windows-arm64.exe',
      'frog-windows-x64-baseline.exe',
    ])
    expect(result.artifacts.map((artifact) => basename(artifact.asset))).toEqual([
      'frog-darwin-arm64.gz',
      'frog-darwin-x64.gz',
      'frog-linux-arm64-glibc.gz',
      'frog-linux-x64-glibc-baseline.gz',
      'frog-linux-arm64-musl.gz',
      'frog-linux-x64-musl-baseline.gz',
      'frog-windows-arm64.exe.gz',
      'frog-windows-x64-baseline.exe.gz',
    ])
    expect(
      calls.slice(1).map(({ args, target }) => ({ aotFlag: args[3], target, targetFlag: args[4] })),
    ).toMatchInlineSnapshot(`
        [
          {
            "aotFlag": "--no-aot",
            "target": "darwin-arm64",
            "targetFlag": "--target=bun-darwin-arm64",
          },
          {
            "aotFlag": "--no-aot",
            "target": "darwin-x64",
            "targetFlag": "--target=bun-darwin-x64-baseline",
          },
          {
            "aotFlag": "--no-aot",
            "target": "linux-arm64-glibc",
            "targetFlag": "--target=bun-linux-arm64",
          },
          {
            "aotFlag": "--aot",
            "target": "linux-x64-glibc-baseline",
            "targetFlag": "--target=bun-linux-x64-baseline",
          },
          {
            "aotFlag": "--no-aot",
            "target": "linux-arm64-musl",
            "targetFlag": "--target=bun-linux-arm64-musl",
          },
          {
            "aotFlag": "--no-aot",
            "target": "linux-x64-musl-baseline",
            "targetFlag": "--target=bun-linux-x64-musl-baseline",
          },
          {
            "aotFlag": "--no-aot",
            "target": "windows-arm64",
            "targetFlag": "--target=bun-windows-arm64",
          },
          {
            "aotFlag": "--no-aot",
            "target": "windows-x64-baseline",
            "targetFlag": "--target=bun-windows-x64-baseline",
          },
        ]
      `)
    expect(
      result.artifacts.filter((artifact) => artifact.aot).map((artifact) => artifact.target),
    ).toEqual(['linux-x64-glibc-baseline'])

    for (const artifact of result.artifacts) {
      const compressed = await readFile(artifact.asset)
      const contents = (await decompress(compressed)).toString()
      expect(contents).toContain(`__INCUR_BINARY_NAME__="frog"`)
      expect(contents).toContain(`__INCUR_BINARY_TARGET__="${artifact.target}"`)
      expect(contents).toContain('__INCUR_BINARY_VERSION__="1.2.3"')
      expect(artifact.sha256).toBe(createHash('sha256').update(compressed).digest('hex'))
      // Windows has no executable mode bits.
      if (process.platform !== 'win32' && !artifact.target.startsWith('windows-'))
        expect((await stat(artifact.executable)).mode & 0o111).not.toBe(0)
    }

    const checksums = await readFile(result.checksums, 'utf8')
    expect(checksums.split('\n').filter(Boolean)).toHaveLength(targets.length)
    for (const artifact of result.artifacts)
      expect(checksums).toContain(`${artifact.sha256}  ${basename(artifact.asset)}`)
  })

  test('supports entry, name, version, output, and target overrides', async () => {
    const output = join(directory, 'release')
    const execute: build.Execute = async (_command, args) => {
      if (args[0] === '--version') return
      const file = args.find((arg) => arg.startsWith('--outfile='))!.slice('--outfile='.length)
      await writeFile(file, args.join('\n'))
    }

    const result = await build({
      entry: 'cli.ts',
      execute,
      name: 'toad',
      output: 'release',
      targets: ['darwin-arm64,windows-x64-baseline', 'darwin-arm64'],
      version: '4.5.6',
      cwd: directory,
    })

    expect(result).toMatchObject({
      entry,
      name: 'toad',
      output,
      version: '4.5.6',
    })
    expect(result.artifacts.map((artifact) => artifact.target)).toEqual([
      'darwin-arm64',
      'windows-x64-baseline',
    ])
  })

  test('embeds adjacent filesystem commands in the standalone entrypoint', async () => {
    await writeFile(entry, 'await cli.fs().serve()\n')
    await mkdir(join(directory, 'project'), { recursive: true })
    await writeFile(join(directory, 'status.ts'), 'export default {}\n')
    await writeFile(join(directory, 'project', 'index.ts'), 'export default {}\n')
    await writeFile(join(directory, 'project', 'list.ts'), 'export default {}\n')
    let compiledEntry = ''
    const execute: build.Execute = async (_command, args) => {
      if (args[0] === '--version') return
      compiledEntry = await readFile(args[1]!, 'utf8')
      const file = args.find((arg) => arg.startsWith('--outfile='))!.slice('--outfile='.length)
      await writeFile(file, args.join('\n'))
    }

    await build({ entry, execute, name: 'frog', targets: ['darwin-arm64'], version: '1.0.0' })

    expect(compiledEntry).toContain('Symbol.for("incur.fs.manifests")')
    expect(compiledEntry).toContain('status.ts')
    expect(compiledEntry).toContain('segments: ["project"]')
    expect(compiledEntry).toContain('segments: ["project","list"]')
    expect(compiledEntry).toContain('load: () => import(')
    expect(compiledEntry).not.toContain('import __incurCommand')
  })

  test('embeds every filesystem command directory in source order', async () => {
    await writeFile(
      entry,
      "await cli.fs(new URL('./routes-a/', import.meta.url)).fs(new URL('./routes-b/', import.meta.url)).serve()\n",
    )
    await mkdir(join(directory, 'routes-a'))
    await mkdir(join(directory, 'routes-b'))
    await writeFile(join(directory, 'routes-a', 'alpha.ts'), 'export default {}\n')
    await writeFile(join(directory, 'routes-b', 'beta.ts'), 'export default {}\n')
    let compiledEntry = ''
    const execute: build.Execute = async (_command, args) => {
      if (args[0] === '--version') return
      compiledEntry = await readFile(args[1]!, 'utf8')
      const file = args.find((arg) => arg.startsWith('--outfile='))!.slice('--outfile='.length)
      await writeFile(file, args.join('\n'))
    }

    await build({ entry, execute, name: 'frog', targets: ['darwin-arm64'], version: '1.0.0' })

    expect(compiledEntry).toContain('routes-a/alpha.ts')
    expect(compiledEntry).toContain('routes-b/beta.ts')
    expect(compiledEntry.indexOf('routes-a/alpha.ts')).toBeLessThan(
      compiledEntry.indexOf('routes-b/beta.ts'),
    )
    expect(compiledEntry).toContain('segments: ["alpha"] }], [{ load: () => import(')
    expect(compiledEntry.match(/load: \(\) => import\(/g)).toHaveLength(2)
  })

  test('does not inspect adjacent commands unless the entrypoint enables filesystem routing', async () => {
    await writeFile(join(directory, 'badName.ts'), 'throw new Error()\n')
    let compiledEntry = ''
    const execute: build.Execute = async (_command, args) => {
      if (args[0] === '--version') return
      compiledEntry = await readFile(args[1]!, 'utf8')
      const file = args.find((arg) => arg.startsWith('--outfile='))!.slice('--outfile='.length)
      await writeFile(file, args.join('\n'))
    }

    await build({ entry, execute, name: 'frog', targets: ['darwin-arm64'], version: '1.0.0' })

    expect(compiledEntry).not.toContain('incur.fs.manifests')
  })

  test('ignores filesystem routing examples in comments and strings', async () => {
    await writeFile(
      entry,
      [
        '// cli.fs(routes)',
        '/* cli.fs() */',
        'const quoted = "cli.fs(routes)"',
        'const template = `cli.fs()`',
      ].join('\n'),
    )
    await writeFile(join(directory, 'badName.ts'), 'throw new Error()\n')
    let compiledEntry = ''
    const execute: build.Execute = async (_command, args) => {
      if (args[0] === '--version') return
      compiledEntry = await readFile(args[1]!, 'utf8')
      const file = args.find((arg) => arg.startsWith('--outfile='))!.slice('--outfile='.length)
      await writeFile(file, args.join('\n'))
    }

    await build({ entry, execute, name: 'frog', targets: ['darwin-arm64'], version: '1.0.0' })

    expect(compiledEntry).not.toContain('incur.fs.manifests')
  })

  test('embeds a static directory URL passed to filesystem routing', async () => {
    await writeFile(entry, "await cli.fs(new URL('./routes/', import.meta.url)).serve()\n")
    await mkdir(join(directory, 'routes'))
    await writeFile(join(directory, 'routes', 'status.ts'), 'export default {}\n')
    let compiledEntry = ''
    const execute: build.Execute = async (_command, args) => {
      if (args[0] === '--version') return
      compiledEntry = await readFile(args[1]!, 'utf8')
      const file = args.find((arg) => arg.startsWith('--outfile='))!.slice('--outfile='.length)
      await writeFile(file, args.join('\n'))
    }

    await build({ entry, execute, name: 'frog', targets: ['darwin-arm64'], version: '1.0.0' })

    expect(compiledEntry).toContain('routes/status.ts')
  })

  test('embeds an empty manifest when the entrypoint has no sibling commands', async () => {
    await writeFile(entry, 'await cli.fs().serve()\n')
    let compiledEntry = ''
    const execute: build.Execute = async (_command, args) => {
      if (args[0] === '--version') return
      compiledEntry = await readFile(args[1]!, 'utf8')
      const file = args.find((arg) => arg.startsWith('--outfile='))!.slice('--outfile='.length)
      await writeFile(file, args.join('\n'))
    }

    await build({ entry, execute, name: 'frog', targets: ['darwin-arm64'], version: '1.0.0' })

    expect(compiledEntry).toContain('Symbol.for("incur.fs.manifests")] = [[]]')
  })

  test('rejects filesystem directories that cannot be inferred for a standalone build', async () => {
    await writeFile(entry, 'await cli.fs(routes).serve()\n')
    const execute = vi.fn<build.Execute>().mockResolvedValue(undefined)

    await expect(
      build({ entry, execute, name: 'frog', targets: ['darwin-arm64'], version: '1.0.0' }),
    ).rejects.toThrow('Standalone builds require `fs()`')
  })

  test('generates release-pinned installers from package metadata', async () => {
    await writeFile(
      join(directory, 'package.json'),
      JSON.stringify({
        name: 'frog',
        repository: { type: 'git', url: 'git+https://github.com/wevm/frog.git' },
        version: '1.2.3',
      }),
    )
    const execute: build.Execute = async (_command, args) => {
      if (args[0] === '--version') return
      const file = args.find((arg) => arg.startsWith('--outfile='))!.slice('--outfile='.length)
      await writeFile(file, args.join('\n'))
    }

    const result = await build({
      entry,
      execute,
      installer: true,
      tag: 'frog@1.2.3',
    })

    expect(result.installers).toEqual({
      powershell: join(directory, 'dist', 'binaries', 'install.ps1'),
      shell: join(directory, 'dist', 'binaries', 'install.sh'),
    })
    await expect(readFile(result.installers!.shell, 'utf8')).resolves.toContain(
      'base_url="https://github.com/$repository/releases/download/$tag"',
    )
    await expect(readFile(result.installers!.powershell!, 'utf8')).resolves.toContain(
      '$baseUrl = "https://github.com/$repository/releases/download/$tag"',
    )
    await expect(readFile(result.installers!.shell, 'utf8')).resolves.toContain(
      "repository='wevm/frog'",
    )
    await expect(readFile(result.installers!.shell, 'utf8')).resolves.toContain("tag='frog@1.2.3'")
    if (process.platform !== 'win32')
      expect((await stat(result.installers!.shell)).mode & 0o111).not.toBe(0)
  })

  test('removes stale managed artifacts and preserves unrelated output files', async () => {
    const execute: build.Execute = async (_command, args) => {
      if (args[0] === '--version') return
      const file = args.find((arg) => arg.startsWith('--outfile='))!.slice('--outfile='.length)
      await writeFile(file, args.join('\n'))
    }
    const options = {
      cwd: directory,
      entry,
      execute,
      name: 'frog',
      output: 'release',
    }

    await build({
      ...options,
      targets: ['darwin-arm64', 'windows-arm64'],
      version: '1.0.0',
    })
    const output = join(directory, 'release')
    await writeFile(join(output, 'install.ps1'), `# ${installerMarker}\nstale`)
    await writeFile(join(output, 'install.sh'), `#!/bin/sh\n# ${installerMarker}\nstale`)
    await writeFile(join(output, 'notes.txt'), 'keep')

    await build({
      ...options,
      targets: ['windows-arm64'],
      version: '2.0.0',
    })

    expect((await readdir(output)).sort()).toEqual([
      'SHA256SUMS',
      'frog-windows-arm64.exe',
      'frog-windows-arm64.exe.gz',
      'notes.txt',
    ])
    await expect(readFile(join(output, 'notes.txt'), 'utf8')).resolves.toBe('keep')
    await expect(readFile(join(output, 'SHA256SUMS'), 'utf8')).resolves.not.toContain(
      'darwin-arm64',
    )
    await expect(readFile(join(output, 'install.sh'))).rejects.toThrow()
    await expect(readFile(join(output, 'install.ps1'))).rejects.toThrow()
  })

  test('preserves unmanaged installer files and refuses to overwrite them', async () => {
    const output = join(directory, 'release')
    await mkdir(output)
    await writeFile(join(output, 'install.ps1'), 'user PowerShell installer')
    await writeFile(join(output, 'install.sh'), 'user shell installer')
    const execute: build.Execute = async (_command, args) => {
      if (args[0] === '--version') return
      const file = args.find((arg) => arg.startsWith('--outfile='))!.slice('--outfile='.length)
      await writeFile(file, args.join('\n'))
    }

    await build({
      entry,
      execute,
      name: 'frog',
      output,
      targets: ['darwin-arm64'],
      version: '1.0.0',
    })

    await expect(readFile(join(output, 'install.ps1'), 'utf8')).resolves.toBe(
      'user PowerShell installer',
    )
    await expect(readFile(join(output, 'install.sh'), 'utf8')).resolves.toBe('user shell installer')

    const compile = vi.fn<build.Execute>()
    await expect(
      build({
        entry,
        execute: compile,
        installer: true,
        name: 'frog',
        output,
        repository: 'wevm/frog',
        version: '1.0.0',
      }),
    ).rejects.toThrow('Refusing to replace unmanaged installer file')
    expect(compile).not.toHaveBeenCalled()
  })

  test('resolves a package binary from a project directory', async () => {
    await writeFile(
      join(directory, 'package.json'),
      JSON.stringify({
        bin: { frog: './src/frog.ts' },
        name: '@example/frog-package',
        version: '1.0.0',
      }),
    )
    const selected = join(directory, 'src', 'frog.ts')
    await mkdir(join(directory, 'src'))
    await writeFile(selected, 'console.log("frog")\n')
    const execute: build.Execute = async (_command, args) => {
      if (args[0] === '--version') return
      const file = args.find((arg) => arg.startsWith('--outfile='))!.slice('--outfile='.length)
      await writeFile(file, args.join('\n'))
    }

    const result = await build({
      entry: directory,
      execute,
      targets: ['darwin-arm64'],
    })

    expect(result.entry).toBe(selected)
    expect(result.name).toBe('frog')
  })

  test('reports input and target errors before compiling', async () => {
    const execute = vi.fn<build.Execute>()

    await expect(build({ entry: 'missing.ts', execute, cwd: directory })).rejects.toThrow(
      `Entrypoint does not exist: ${join(directory, 'missing.ts')}`,
    )
    await expect(build({ entry, execute })).rejects.toThrow(
      'Could not resolve a CLI name. Add package.json `name` or pass --name.',
    )
    await expect(build({ entry, execute, name: 'frog' })).rejects.toThrow(
      'Could not resolve a CLI version. Add package.json `version` or pass --version.',
    )
    await expect(
      build({
        entry,
        execute,
        targets: ['freebsd-x64'],
        name: 'frog',
        version: '1.0.0',
      }),
    ).rejects.toThrow('Unsupported target: freebsd-x64')
    await expect(
      build({
        entry,
        execute,
        installer: true,
        name: 'frog',
        repository: 'wevm/frog',
        targets: ['darwin-arm64'],
        version: '1.0.0',
      }),
    ).rejects.toThrow('Installers require the full target matrix')
    await expect(
      build({
        entry,
        execute,
        installer: true,
        name: 'frog',
        version: '1.0.0',
      }),
    ).rejects.toThrow('Could not resolve a public GitHub repository')
    await expect(
      build({
        entry,
        execute,
        installer: true,
        name: 'frog',
        repository: 'wevm/frog',
        version: '1.0.0-beta.1',
      }),
    ).rejects.toThrow('Invalid stable version')
    expect(execute).not.toHaveBeenCalled()
  })

  test('compiles ahead of time on request and rejects targets of other platforms', async () => {
    const calls: string[][] = []
    const execute: build.Execute = async (_command, args) => {
      calls.push(args)
      if (args[0] === '--version') return
      const output = args.find((arg) => arg.startsWith('--outfile='))!.slice('--outfile='.length)
      await writeFile(output, 'binary\n')
    }
    const options = {
      entry,
      execute,
      host: 'darwin-arm64',
      name: 'frog',
      version: '1.0.0',
    } as const

    await expect(build({ ...options, aot: true })).rejects.toThrow(
      'Ahead-of-time compilation only builds for this computer (darwin-arm64). Build darwin-x64, linux-arm64-glibc, linux-x64-glibc-baseline, linux-arm64-musl, linux-x64-musl-baseline, windows-arm64, windows-x64-baseline on their own platform, or pass --no-aot.',
    )
    await expect(
      build({ ...options, aot: true, host: undefined, targets: ['linux-arm64-musl'] }),
    ).rejects.toThrow(
      'Ahead-of-time compilation only builds for this computer (unsupported platform). Build linux-arm64-musl on its own platform, or pass --no-aot.',
    )
    expect(calls).toEqual([])

    const native = await build({ ...options, aot: true, targets: ['darwin-arm64'] })
    expect(native.artifacts.map(({ aot, target }) => ({ aot, target }))).toEqual([
      { aot: true, target: 'darwin-arm64' },
    ])
    const jit = await build({
      ...options,
      aot: false,
      targets: ['darwin-arm64', 'linux-arm64-musl'],
    })
    expect(jit.artifacts.map(({ aot }) => aot)).toEqual([false, false])
    const unsupported = await build({ ...options, host: undefined, targets: ['darwin-arm64'] })
    expect(unsupported.artifacts.map(({ aot }) => aot)).toEqual([false])
    expect(calls.filter((args) => args[0] === 'build').map((args) => args[3])).toEqual([
      '--aot',
      '--no-aot',
      '--no-aot',
      '--no-aot',
    ])
  })

  test('detects the target of this computer', () => {
    expect(hostTarget()).toBe(nativeTarget())
  })

  test('detects the target of a computer that also has the musl loader', () => {
    const readdir = vi.spyOn(fs, 'readdirSync').mockReturnValue(['ld-musl-x86_64.so.1'] as never)
    syncBuiltinESMExports()
    try {
      expect(hostTarget()).toBe(nativeTarget())
    } finally {
      readdir.mockRestore()
      syncBuiltinESMExports()
    }
  })

  test('reports missing Bun and target-specific compilation failures', async () => {
    const missing = vi.fn<build.Execute>().mockRejectedValue(new Error('ENOENT'))
    await expect(
      build({ entry, execute: missing, name: 'frog', version: '1.0.0' }),
    ).rejects.toThrow('Bun is required to build standalone binaries')

    const failing: build.Execute = async (_command, args, context) => {
      if (args[0] === '--version') return
      throw new Error(`compiler failed for ${context.target}`)
    }
    await expect(
      build({
        entry,
        execute: failing,
        name: 'frog',
        targets: ['windows-arm64'],
        version: '1.0.0',
      }),
    ).rejects.toThrow('Failed to build target windows-arm64: compiler failed for windows-arm64')
  })

  const target = nativeTarget()
  test.runIf(target)(
    'creates and runs a real native Incur CLI',
    async () => {
      const source = `
import { Binary, Cli } from ${JSON.stringify(join(import.meta.dirname, '..', 'index.ts'))}

const cli = Cli.create('frog', { description: 'Compiled fixture.' })
cli.command('metadata', {
  description: 'Show embedded metadata.',
  run() {
    return {
      name: Binary.name,
      target: Binary.target,
      version: Binary.version,
    }
  },
})
cli.serve()
export default cli
`
      await writeFile(entry, source)

      const result = await build({
        entry,
        name: 'frog',
        targets: [target!],
        version: '1.2.3',
      })
      expect(result.artifacts[0]!.aot).toBe(true)
      const executable = result.artifacts[0]!.executable
      const [{ stdout: help }, { stdout: metadata }, { stdout: version }] = await Promise.all([
        exec(executable, ['--help']),
        exec(executable, ['metadata', '--format', 'json']),
        exec(executable, ['--version']),
      ])

      expect(help).toContain('Usage: frog <command>')
      expect(JSON.parse(metadata)).toEqual({ name: 'frog', target, version: '1.2.3' })
      expect(version.trim()).toBe('1.2.3')
    },
    60_000,
  )

  test.runIf(target)(
    'runs embedded filesystem commands without runtime command files',
    async () => {
      const incur = JSON.stringify(join(import.meta.dirname, '..', 'index.ts'))
      await writeFile(
        join(directory, 'status.ts'),
        `import { Cli } from ${incur}\nconst initialized = (globalThis as any)[Symbol.for('incur.test.initialized')]\nexport default Cli.command({ run: () => ({ initialized, status: 'ok' }) })\n`,
      )
      await writeFile(
        entry,
        `import { Cli } from ${incur}\n;(globalThis as any)[Symbol.for('incur.test.initialized')] = true\nconst cli = Cli.create('frog')\nawait cli.fs().serve()\nexport default cli\n`,
      )

      const result = await build({
        entry,
        name: 'frog',
        targets: [target!],
        version: '1.2.3',
      })
      const executable = result.artifacts[0]!.executable
      const { stdout } = await exec(executable, ['status', '--format', 'json'])

      expect(JSON.parse(stdout)).toEqual({ initialized: true, status: 'ok' })
    },
    60_000,
  )
})

describe('Blood', () => {
  const host = 'linux-x64-glibc-baseline'
  let calls: { args: string[]; cwd: string; env?: Record<string, string> | undefined }[]
  let reported: string
  let script: string

  const execute: build.Execute = async (command, args, { cwd, env }) => {
    if (command === 'zig') {
      if (args[0] === 'cc') await writeFile(args.at(-1)!, 'object')
      return
    }
    if (command !== 'blood') return `${reported}\n`
    if (env?.BLOOD_CC) script = await readFile(env.BLOOD_CC, 'utf8')
    calls.push({ args, cwd, env })
    if (args[0] === 'show' && args[1] === 'app.missing')
      throw new Error('error: not found: definition `app.missing`')
    const file = args[args.indexOf('-o') + 1]!
    if (args[0] === 'build') await writeFile(file, args[args.indexOf('--target') + 1]!)
    return
  }

  beforeEach(async () => {
    calls = []
    reported = '1.2.3-20261230055553'
    await writeFile(join(directory, 'workspace.blood'), 'Workspace { members: ["src"] }\n')
    await mkdir(join(directory, 'src'))
    await writeFile(join(directory, 'src', 'package.blood'), 'Package { name: "app" }\n')
    await writeFile(join(directory, 'package.lock'), 'Lock {}\n')
  })

  test('builds every target with Zig on Linux', async () => {
    const result = await build({
      cwd: join(directory, 'src'),
      entry: 'app.main',
      execute,
      host,
      installer: true,
      repository: 'wevm/app',
      tag: 'cli@1.2.3-20261230055553',
      version: '1.2.3-20261230055553',
    })

    expect(result).toMatchObject({
      entry: 'app.main',
      name: 'app',
      output: join(directory, 'dist', 'binaries'),
    })
    expect(result.installers).toEqual({ shell: join(result.output, 'install.sh') })
    expect(result.artifacts.map(({ asset }) => basename(asset))).toEqual([
      'app-darwin-arm64.gz',
      'app-darwin-x64.gz',
      'app-linux-arm64-glibc.gz',
      'app-linux-x64-glibc-baseline.gz',
      'app-linux-arm64-musl.gz',
      'app-linux-x64-musl-baseline.gz',
    ])
    const contents = await Promise.all(
      result.artifacts.map(({ executable }) => readFile(executable, 'utf8')),
    )
    expect(contents).toEqual([
      'macos-arm64',
      'macos-x64',
      'aarch64-unknown-linux-musl',
      'x86_64-unknown-linux-musl',
      'aarch64-unknown-linux-musl',
      'x86_64-unknown-linux-musl',
    ])
    expect(calls.map(({ args }) => args.slice(0, 2).join(' ')).slice(0, 4)).toEqual([
      '--version',
      'pkg fetch',
      'show app.main',
      'build app.main',
    ])
    expect(calls.at(-1)).toMatchObject({ cwd: directory, env: { BLOOD_CPU: 'generic' } })
    const builds = calls.filter(({ args }) => args[0] === 'build')
    // Zig links macOS programs without link-time optimization.
    expect(builds.map(({ args }) => args[args.indexOf('--lto') + 1])).toEqual([
      'off',
      'off',
      'thin',
      'thin',
      'thin',
      'thin',
    ])
    expect(builds.every(({ env }) => env?.BLOOD_CC && env.BLOOD_MUSL_SYSROOT)).toBe(true)
  })

  test('builds macOS programs with the compiler of a Mac', async () => {
    await build({
      cwd: directory,
      entry: 'app.main',
      execute,
      host: 'darwin-arm64',
      targets: ['darwin-arm64', 'linux-arm64-musl'],
      version: reported,
    })
    const builds = calls.filter(({ args }) => args[0] === 'build')
    expect(builds.map(({ env }) => typeof env?.BLOOD_CC)).toEqual(['undefined', 'string'])
    expect(builds[0]!.args).toContain('thin')
  })

  test.skipIf(process.platform === 'win32')('translates Clang arguments for Zig', async () => {
    const bin = join(directory, 'bin')
    await mkdir(bin)
    await writeFile(join(bin, 'zig'), '#!/bin/sh\nprintf "%s\\n" "$*"\n', { mode: 0o755 })
    const options = { cwd: directory, entry: 'app.main', execute, host, version: reported } as const
    const clang = async (target: Target, args: string[]) => {
      await build({ ...options, targets: [target] })
      const { stdout } = await exec('sh', ['-c', script, 'clang', ...args], {
        env: { ...process.env, BLOOD_MUSL_SYSROOT: '/musl', PATH: `${bin}:${process.env.PATH}` },
      })
      return stdout
        .trim()
        .replace(/\/\S*entitlements\.plist/, '<entitlements>')
        .replace(/\/\S*align\.c/, '<align>')
    }

    const linux = ['--target=x86_64-unknown-linux-musl', '-static', '-L/musl/usr/lib']
    const mac = ['-o', 'app', '--target=x86_64-apple-macosx15.0', '-Wl,-dead_strip']
    await expect(clang('linux-x64-musl-baseline', ['--version'])).resolves.toBe('clang --version')
    await expect(
      clang('linux-x64-musl-baseline', [...linux, '-c', '-o', 'a.o', '--', 'a.ll']),
    ).resolves.toBe(`clang ${linux.join(' ')} -c -o a.o -- a.ll`)
    await expect(
      clang('linux-x64-musl-baseline', [...linux, '-c', '-o', 'a.o', '--', 'a.c']),
    ).resolves.toBe('cc -target x86_64-linux-musl -o a.o -static -c a.c')
    await expect(
      clang('linux-x64-musl-baseline', [...linux, '@app.rsp', '-Xlinker', 'x', '-lm', '-o', 'app']),
    ).resolves.toBe('cc -target x86_64-linux-musl -o app -static @app.rsp -lm')
    // macOS refuses a program with the second __TEXT segment that Zig adds for the first symbol.
    await writeFile(join(bin, 'zig'), '#!/bin/sh\nprintf "%s\\n" "$*"\ncat\n', { mode: 0o755 })
    const ir = join(directory, 'a.ll')
    await writeFile(ir, '@"\\01segment$start$__TEXT" = external hidden global i8\n')
    await expect(clang('darwin-arm64', ['-c', '-o', 'a.o', '--', ir])).resolves.toBe(
      'clang -c -o a.o -x ir -\n@"\\01__mh_execute_header" = external hidden global i8',
    )
    await writeFile(join(bin, 'zig'), '#!/bin/sh\nprintf "%s\\n" "$*"\n', { mode: 0o755 })
    await expect(clang('darwin-x64', [...mac, '@app.rsp'])).resolves.toBe(
      'build-exe -target x86_64-macos.15.0 -lc -dead_strip -fstrip --entitlements <entitlements> -femit-bin=app <align> @app.rsp',
    )
  })

  test('reports what this computer cannot build', async () => {
    const options = { cwd: directory, entry: 'app.main', execute, host, version: '1.2.3' } as const

    const withoutZig: build.Execute = async (command, ...rest) => {
      if (command === 'zig') throw new Error('ENOENT')
      return execute(command, ...rest)
    }
    await expect(
      build({ ...options, execute: withoutZig, targets: ['darwin-arm64', 'darwin-x64'] }),
    ).rejects.toThrow(
      'Zig is required to build darwin-arm64, darwin-x64 on this computer. Install Zig, or select other targets with --target.',
    )
    await expect(
      build({ ...options, execute: withoutZig, host: 'darwin-arm64', version: reported }),
    ).rejects.toThrow('Zig is required to build linux-arm64-glibc, linux-x64-glibc-baseline')
    calls = []
    await expect(build({ ...options, targets: ['windows-arm64'] })).rejects.toThrow(
      'Unsupported target: windows-arm64. Supported targets: darwin-arm64, darwin-x64, linux-arm64-glibc',
    )
    await expect(build({ ...options, aot: true })).rejects.toThrow('--aot and --no-aot apply only')
    await expect(build({ ...options, version: undefined })).rejects.toThrow(
      'Could not resolve a CLI version. Pass --version.',
    )
    await expect(build({ ...options, installer: true })).rejects.toThrow(
      'Could not resolve a public GitHub repository. Pass --repository owner/name.',
    )
    expect(calls).toEqual([])
    await expect(build({ ...options, entry: 'app.missing' })).rejects.toThrow(
      'Entrypoint does not exist: app.missing',
    )
    await expect(build(options)).rejects.toThrow(
      'The program reports version 1.2.3-20261230055553, expected 1.2.3.',
    )
    const missing = vi.fn<build.Execute>().mockRejectedValue(new Error('ENOENT'))
    await expect(build({ ...options, execute: missing })).rejects.toThrow('Blood is required')
  })

  test('claims an entry only inside a Blood project', async () => {
    for (const options of [
      { cwd: directory, entry: 'cli.missing.ts' },
      { cwd: tmpdir(), entry: 'app.main' },
    ])
      await expect(build({ ...options, execute, version: '1.2.3' })).rejects.toThrow(
        'Entrypoint does not exist',
      )
    await rm(join(directory, 'workspace.blood'))
    const result = await build({
      cwd: join(directory, 'src'),
      entry: 'app.main',
      execute,
      host,
      version: reported,
    })
    expect(result.output).toBe(join(directory, 'src', 'dist', 'binaries'))
  })
})

describe('Zig', () => {
  let installed: string

  const execute: build.Execute = async (command, args) => {
    if (command !== 'zig') return '1.2.3\n'
    if (args[0] !== 'build') return
    const bin = join(args[args.indexOf('--prefix') + 1]!, 'bin')
    await mkdir(bin, { recursive: true })
    await writeFile(join(bin, installed), args.slice(0, 3).join(' '))
  }

  beforeEach(async () => {
    installed = 'frog'
    await rm(entry)
    await writeFile(
      join(directory, 'build.zig'),
      'pub fn build(_: *@import("std").Build) void {}\n',
    )
    await writeFile(
      join(directory, 'build.zig.zon'),
      '.{\n    .name = .frog,\n    .version = "1.2.3",\n    .minimum_zig_version = "0.17.1",\n}\n',
    )
  })

  test('builds every target on any computer', async () => {
    for (const cli of ['.', 'build.zig']) {
      const result = await build({
        cwd: directory,
        entry: cli,
        execute,
        host: 'linux-x64-glibc-baseline',
      })
      expect(result).toMatchObject({
        entry: join(directory, 'build.zig'),
        name: 'frog',
        output: join(directory, 'dist', 'binaries'),
        version: '1.2.3',
      })
      const contents = await Promise.all(
        result.artifacts.map(({ executable }) => readFile(executable, 'utf8')),
      )
      expect(contents).toEqual(
        [
          'aarch64-macos',
          'x86_64-macos',
          'aarch64-linux-musl',
          'x86_64-linux-musl',
          'aarch64-linux-musl',
          'x86_64-linux-musl',
        ].map((target) => `build --release=safe -Dtarget=${target}`),
      )
    }
  })

  test('reports a missing program, manifest, and compiler', async () => {
    const options = { cwd: directory, entry: '.', execute, host: undefined }
    installed = 'toad'
    await expect(build(options)).rejects.toThrow(
      'build.zig does not install a program named frog. Pass --name with one of: toad.',
    )
    await expect(build({ ...options, name: 'toad' })).resolves.toMatchObject({ name: 'toad' })
    await rm(join(directory, 'build.zig.zon'))
    await expect(build({ ...options, name: 'toad' })).rejects.toThrow(
      'Could not resolve a CLI version. Add build.zig.zon `version` or pass --version.',
    )
    const missing = vi.fn<build.Execute>().mockRejectedValue(new Error('ENOENT'))
    await expect(
      build({ ...options, execute: missing, name: 'toad', version: '1.0.0' }),
    ).rejects.toThrow('Zig is required')
  })

  test('leaves a directory with a TypeScript CLI to TypeScript', async () => {
    await writeFile(entry, 'console.log(1)\n')
    const bun = vi.fn<build.Execute>().mockRejectedValue(new Error('ENOENT'))
    await expect(
      build({ cwd: directory, entry: '.', execute: bun, name: 'frog', version: '1.0.0' }),
    ).rejects.toThrow('Bun is required')
  })
})

describe('Rust', () => {
  let builds: string[][]
  let metadata: Record<string, unknown>
  const execute: build.Execute = async (command, args) => {
    if (command !== 'cargo') return '1.2.3\n'
    if (args[0] === 'metadata') return JSON.stringify(metadata)
    if (args[0] === '--version') return
    builds.push(args)
    const triple = args[args.indexOf('--target') + 1]!
    const program = args[args.indexOf('--bin') + 1]!
    const output = join(directory, 'custom', triple, 'release')
    await mkdir(output, { recursive: true })
    await writeFile(join(output, program), triple)
  }
  const member = (name: string, manifest: string, bins: string[], options = {}) => ({
    default_run: null,
    id: name,
    manifest_path: manifest,
    name,
    repository: 'https://github.com/wevm/frog',
    targets: [{ kind: ['lib'], name }, ...bins.map((bin) => ({ kind: ['bin'], name: bin }))],
    version: '1.2.3',
    ...options,
  })

  beforeEach(async () => {
    builds = []
    await rm(entry)
    const manifest = join(directory, 'Cargo.toml')
    await writeFile(manifest, '[package]\n')
    metadata = {
      packages: [member('frog-cli', await realpath(manifest), ['frog'])],
      target_directory: join(directory, 'custom'),
    }
  })

  test('builds with the package metadata', async () => {
    const options = { cwd: directory, entry: '.', execute }
    const result = await build({ ...options, host: 'linux-x64-glibc-baseline', installer: true })
    expect(result).toMatchObject({
      entry: join(directory, 'Cargo.toml'),
      name: 'frog',
      version: '1.2.3',
    })
    expect(result.artifacts).toHaveLength(6)
    await expect(readFile(result.installers!.shell, 'utf8')).resolves.toContain(
      "repository='wevm/frog'",
    )
    await expect(readFile(result.artifacts[0]!.executable, 'utf8')).resolves.toBe(
      'aarch64-apple-darwin',
    )
    expect(builds[0]).toEqual([
      'zigbuild',
      '--release',
      '--manifest-path',
      join(directory, 'Cargo.toml'),
      '--target',
      'aarch64-apple-darwin',
      '--package',
      'frog-cli',
      '--bin',
      'frog',
    ])

    builds = []
    const mac = { ...options, host: 'darwin-arm64', name: 'toad' } as const
    await build({ ...mac, targets: ['darwin-x64', 'linux-x64-musl-baseline'] })
    expect(builds.map((args) => args[0])).toEqual(['build', 'zigbuild'])
    await expect(
      build({
        ...mac,
        execute: async (command, args, context) => {
          if (command === 'cargo-zigbuild') throw new Error('ENOENT')
          return execute(command, args, context)
        },
      }),
    ).rejects.toThrow('cargo-zigbuild is required to build linux-arm64-glibc')
  })

  test('selects one of several programs', async () => {
    const options = { cwd: directory, entry: 'Cargo.toml', execute, host: undefined }
    const targets = ['linux-arm64-musl']
    const workspace = [
      member('frog', join(directory, 'frog', 'Cargo.toml'), ['frog', 'frog-dev'], {
        default_run: 'frog',
      }),
      member('toad', join(directory, 'toad', 'Cargo.toml'), ['toad']),
    ]
    metadata.packages = workspace
    metadata.workspace_default_members = ['frog', 'toad']
    const run = (name?: string) =>
      build({ ...options, host: 'linux-x64-musl-baseline', name, targets }).then(
        (result) => result.name,
      )
    await expect(run()).resolves.toBe('frog')
    await expect(run('toad')).resolves.toBe('toad')
    await expect(run('newt')).rejects.toThrow(
      'Cargo project has multiple programs. Select one with --name: frog, frog-dev, toad',
    )
    metadata.workspace_default_members = []
    await expect(run()).rejects.toThrow('Cargo project has no program')
    const missing = vi.fn<build.Execute>().mockRejectedValue(new Error('ENOENT'))
    await expect(build({ ...options, execute: missing })).rejects.toThrow('Cargo is required')
  })
})

describe('Python', () => {
  let calls: string[][]
  let metadata: Record<string, unknown>
  const execute: build.Execute = async (command, args) => {
    if (command !== 'uv') return '1.2.3\n'
    if (args[0] === 'run') return JSON.stringify(metadata)
    if (args[0] === '--version') return
    calls.push(args)
    const option = (name: string) => args[args.indexOf(name) + 1]!
    // pex adds the platform to the name.
    if (args.includes('pex'))
      await writeFile(
        `${option('--output-file')}-${option('--scie-platform')}`,
        `${option('--scie-platform')} ${option('--entry-point')} ${option('--scie-python-version')}`,
      )
  }

  beforeEach(async () => {
    calls = []
    metadata = {
      scripts: { frog: 'frog.cli:main' },
      urls: { Homepage: 'https://frog.dev', Repository: 'https://github.com/wevm/frog' },
      version: '1.2.3',
    }
    await rm(entry)
    await writeFile(join(directory, 'pyproject.toml'), '[project]\n')
  })

  test('builds every target on any computer with its own wheels', async () => {
    const result = await build({
      cwd: directory,
      entry: '.',
      execute,
      host: 'linux-x64-musl-baseline',
      installer: true,
    })
    expect(result).toMatchObject({ name: 'frog', version: '1.2.3' })
    await expect(readFile(result.installers!.shell, 'utf8')).resolves.toContain(
      "repository='wevm/frog'",
    )
    const contents = await Promise.all(
      result.artifacts.map(({ executable }) => readFile(executable, 'utf8')),
    )
    expect(contents).toEqual(
      [
        'macos-aarch64',
        'macos-x86_64',
        'linux-aarch64',
        'linux-x86_64',
        'musl-linux-aarch64',
        'musl-linux-x86_64',
      ].map((platform) => `${platform} frog.cli:main 3.13`),
    )
    const installs = calls.filter((args) => args[0] === 'pip')
    expect(installs.map((args) => args[args.indexOf('--python-platform') + 1])).toEqual([
      'aarch64-apple-darwin',
      'x86_64-apple-darwin',
      'aarch64-manylinux_2_28',
      'x86_64-manylinux_2_28',
      'aarch64-unknown-linux-musl',
      'x86_64-unknown-linux-musl',
    ])
    expect(calls.some((args) => args[0] === 'export')).toBe(false)
  })

  test('uses the lockfile and the Python version of the project', async () => {
    await writeFile(join(directory, 'uv.lock'), '')
    await mkdir(join(directory, 'cli'))
    await writeFile(join(directory, 'cli', 'pyproject.toml'), '[project]\n')
    await writeFile(join(directory, 'cli', '.python-version'), '3.12.4\n')
    const result = await build({
      cwd: join(directory, 'cli'),
      entry: 'pyproject.toml',
      execute,
      host: undefined,
      targets: ['linux-arm64-musl'],
    })
    await expect(readFile(result.artifacts[0]!.executable, 'utf8')).resolves.toBe(
      'musl-linux-aarch64 frog.cli:main 3.12',
    )
    const requirements = calls[0]![calls[0]!.indexOf('--output-file') + 1]!
    expect(calls[0]!.slice(0, 2)).toEqual(['export', '--frozen'])
    expect(calls[1]).toEqual(expect.arrayContaining(['--requirements', requirements]))
  })

  test('selects one of several programs', async () => {
    const options = {
      cwd: directory,
      entry: '.',
      execute,
      host: undefined,
      targets: ['darwin-arm64'],
    }
    metadata.scripts = { frog: 'frog:main', toad: 'toad:main' }
    await expect(build({ ...options, name: 'toad' })).resolves.toMatchObject({ name: 'toad' })
    await expect(build(options)).rejects.toThrow(
      'Python project has multiple programs. Select one with --name: frog, toad',
    )
    metadata = {}
    await expect(build(options)).rejects.toThrow(
      'Python project has no program in [project.scripts]',
    )
    metadata = { scripts: { frog: 'frog:main' } }
    await expect(build(options)).rejects.toThrow(
      'Could not resolve a CLI version. Add pyproject.toml `version` or pass --version.',
    )
    const missing = vi.fn<build.Execute>().mockRejectedValue(new Error('ENOENT'))
    await expect(build({ ...options, execute: missing })).rejects.toThrow('uv is required')
  })
})

function nativeTarget(): Target | undefined {
  if (process.platform === 'darwin') return process.arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64'
  if (process.platform === 'win32')
    return process.arch === 'arm64' ? 'windows-arm64' : 'windows-x64-baseline'
  if (process.platform === 'linux') {
    type Report = { header?: { glibcVersionRuntime?: string | undefined } | undefined }
    const report = process.report?.getReport() as Report | undefined
    const musl = !report?.header?.glibcVersionRuntime
    if (process.arch === 'arm64') return musl ? 'linux-arm64-musl' : 'linux-arm64-glibc'
    if (process.arch === 'x64') return musl ? 'linux-x64-musl-baseline' : 'linux-x64-glibc-baseline'
  }
  return undefined
}
