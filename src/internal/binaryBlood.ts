import * as fs from 'node:fs/promises'
import * as path from 'node:path'

import type { Target } from './binaryBuild.js'
import { type Language, type Project, requireTool, unixTargets, usesZig } from './binaryLanguage.js'
import { zigTargets } from './binaryZig.js'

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
      async prepare({ execute, host, targets }) {
        const context = { cwd: directory, execute }
        await requireTool('Blood', ['blood', '--version'], context)
        await requireTool('Zig', ['zig', 'version'], {
          ...context,
          targets: targets.filter((target) => usesZig(target, host)),
        })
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
      async compile(options) {
        const { execute, file, host, target } = options
        const zig = usesZig(target, host)
        // Zig cannot link macOS programs with link-time optimization.
        const lto = zig && target.startsWith('darwin-') ? 'off' : 'thin'
        const flags = ['--release', '--opt', 's', '--lto', lto]
        await execute(
          'blood',
          ['build', entry, ...flags, '--target', bloodTargets[target]!, '-o', file],
          {
            cwd: directory,
            env: {
              // Blood needs AVX2 by default, and the asset names promise baseline CPUs.
              BLOOD_CPU: process.env.BLOOD_CPU ?? 'generic',
              ...(zig ? await writeToolchain(options) : {}),
            },
            target,
          },
        )
      },
    }
  },
}

/**
 * Writes a C compiler for Blood that runs Zig, and returns the variables that select it. Zig carries
 * Clang, a linker, and the system libraries of every target.
 */
async function writeToolchain(options: Project.CompileOptions): Promise<Record<string, string>> {
  const { cwd, execute, staging, target } = options
  const triple = zigTargets[target]!
  const directory = path.join(staging, 'blood', triple)
  const compiler = path.join(directory, 'clang')
  const sysroot = path.join(directory, 'sysroot')
  const env = { BLOOD_CC: compiler, BLOOD_MUSL_SYSROOT: sysroot }
  // Two targets share each static program.
  if (await fs.stat(compiler).catch(() => undefined)) return env

  await fs.mkdir(directory, { recursive: true })
  await fs.writeFile(
    path.join(directory, 'entitlements.plist'),
    '<plist version="1.0"><dict/></plist>\n',
  )
  // Zig's macOS linker aligns the first section of thread-local data only for its own variables, so
  // later ones can lie at an address that crashes an Intel Mac. This variable aligns it for them.
  await fs.writeFile(
    path.join(directory, 'align.c'),
    '__attribute__((used)) static _Thread_local _Alignas(16) char blood_tls_align[16] = {1};\n',
  )
  if (target.startsWith('linux-')) {
    // Blood looks for musl before it links. Zig has its own, so these files only have to exist.
    const headers = path.join(sysroot, 'usr/include', triple)
    const libraries = path.join(sysroot, 'usr/lib', triple)
    const source = path.join(directory, 'empty.c')
    await fs.mkdir(path.join(headers, 'bits'), { recursive: true })
    await fs.mkdir(libraries, { recursive: true })
    for (const file of [
      source,
      path.join(headers, 'stdlib.h'),
      path.join(headers, 'bits/alltypes.h'),
    ])
      await fs.writeFile(file, '')
    const object = path.join(libraries, 'crt1.o')
    await execute('zig', ['cc', '-target', triple, '-c', source, '-o', object], { cwd })
    for (const file of ['crti.o', 'crtn.o']) await fs.copyFile(object, path.join(libraries, file))
    for (const file of ['libc.a', 'libm.a'])
      await execute('zig', ['ar', 'rcs', path.join(libraries, file), object], { cwd })
  }
  await fs.writeFile(compiler, compilerScript(triple, directory), { mode: 0o755 })
  return env
}

/** Returns a script that takes the arguments of Clang from Blood, and runs Zig for one target. */
function compilerScript(triple: string, directory: string): string {
  return `#!/bin/sh
target=${triple}
case " $* " in
  # Zig passes these to its Clang unchanged, except for one symbol of macOS programs. Blood finds the
  # program's header through it, but Zig's linker adds a second __TEXT segment for it, and no Mac
  # starts such a program. The other name has the same address.
  *' -c '*.ll' '*)
    case $target in *-linux-*) exec zig clang "$@" ;; esac
    for arg do
      shift
      case $arg in
        *.ll) input=$arg ;;
        --) ;;
        *) set -- "$@" "$arg" ;;
      esac
    done
    sed 's/segment\\$start\\$__TEXT/__mh_execute_header/g' "$input" | exec zig clang "$@" -x ir -
    exit ;;
  *' -c '*) command=compile ;;
  *' -o '*) command=link ;;
  *) exec zig clang "$@" ;;
esac

next=
for arg do
  shift
  if [ -n "$next" ]; then
    if [ "$next" = output ]; then output=$arg; fi
    next=
    continue
  fi
  case $arg in
    -o) next=output ;;
    --target=*macosx*) target="$target.\${arg##*macosx}" ;;
    # Zig brings its own system libraries and linker.
    -isystem | -Xlinker) next=skipped ;;
    -- | --target=* | --sysroot=* | --gcc-toolchain=* | -B* | -fuse-ld=* | -nostdlibinc) ;;
    -L"$BLOOD_MUSL_SYSROOT"* | -F/System/* | -F/Library/*) ;;
    # Zig does not have these options, or sets them itself.
    -Wl,--no-dependent-libraries | -Wl,--icf=* | -Wl,-mllvm,* | -Wl,-z,*) ;;
    -Wl,--no-warn-symbol-ordering) ;;
    -Wl,--push-state | -Wl,--pop-state | -Wl,-dead_strip | -Wl,-x) ;;
    *) set -- "$@" "$arg" ;;
  esac
done

case $command-$target in
  link-*-macos*)
    # Blood signs only a program that has room for a signature. For Intel Macs, Zig adds one only
    # to a program with entitlements, and only this command accepts those.
    exec zig build-exe -target "$target" -lc -dead_strip -fstrip --entitlements '${directory}/entitlements.plist' \\
      -femit-bin="$output" '${directory}/align.c' "$@" ;;
esac
exec zig cc -target "$target" -o "$output" "$@"
`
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
