import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const scripts = join(import.meta.dirname, '..', '..', 'release', 'scripts')

let commit: string
let directory: string
let repository: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'incur-release-workflow-'))
  repository = join(directory, 'repository')
  await mkdir(join(directory, 'bin'))
  await mkdir(repository)
  await writeFile(join(repository, 'version.blood'), 'pub const VERSION: str = "1.2.3"\n')
  const git = (...args: string[]) => exec('git', args, { cwd: repository })
  await git('init', '--quiet')
  await git('add', '.')
  await git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    'commit',
    '--quiet',
    '--message',
    'fixture',
  )
  commit = (await git('rev-parse', 'HEAD')).stdout.trim()
  await writeFile(join(directory, 'bin', 'gh'), fakeGh)
  await chmod(join(directory, 'bin', 'gh'), 0o755)
  await writeState({ releases: [], tags: {} })
})

afterEach(async () => {
  await rm(directory, { force: true, recursive: true })
})

describe.skipIf(process.platform === 'win32')('plan.sh', () => {
  test('releases the declared version', async () => {
    await expect(plan()).resolves.toEqual({
      commit,
      release: 'true',
      tag: 'v1.2.3',
      version: '1.2.3',
      version_file: 'version.blood',
    })
  })

  test.each([
    ['2026-12-30T05:55:53Z', '1.2.3-20261230055553'],
    ['1798610153', '1.2.3-20261230055553'],
  ])('appends the time of the push %s', async (PUSHED_AT, version) => {
    await expect(plan({ PUSHED_AT, TAG_PREFIX: 'cli@', TIMESTAMP: 'true' })).resolves.toMatchObject(
      {
        tag: `cli@${version}`,
        version,
      },
    )
  })

  test('skips a version that is already released', async () => {
    await writeState({ releases: [release('v1.2.3')], tags: { 'v1.2.3': 'a'.repeat(40) } })
    await expect(plan()).resolves.toEqual({ release: 'false' })
  })

  test('skips workflow runs that are not a successful push to the repository', async () => {
    const run = {
      EVENT_NAME: 'workflow_run',
      RUN_CONCLUSION: 'success',
      RUN_EVENT: 'push',
      RUN_REPOSITORY: 'wevm/demo',
    }
    await expect(plan(run)).resolves.toMatchObject({ release: 'true' })
    for (const override of [
      { RUN_CONCLUSION: 'failure' },
      { RUN_EVENT: 'pull_request' },
      { RUN_REPOSITORY: 'someone/demo' },
    ])
      await expect(plan({ ...run, ...override })).resolves.toEqual({ release: 'false' })
  })

  test('refuses a tag of another commit, pull requests, and unusable input', async () => {
    await writeState({ releases: [], tags: { 'v1.2.3': 'a'.repeat(40) } })
    await expect(plan()).rejects.toThrow('Release tag v1.2.3 identifies commit aaaa')
    await expect(plan({ SOURCE_REF: 'refs/pull/12/merge' })).rejects.toThrow('not a pull request')
    await expect(plan({ EVENT_NAME: 'pull_request_target' })).rejects.toThrow('not a pull request')
    await expect(plan({ TAG_PREFIX: 'cli' })).rejects.toThrow('Invalid release tag: cli1.2.3')
    await expect(plan({ VERSION_FILE: '' })).rejects.toThrow('Set version_file')
    await expect(plan({ VERSION_FILE: 'missing' })).rejects.toThrow('does not exist: missing')
  })

  test('does not call GitHub for a run that only builds', async () => {
    await rm(join(directory, 'state.json'))
    await expect(
      plan({ PUBLISH: 'false', SOURCE_REF: 'refs/pull/12/merge' }),
    ).resolves.toMatchObject({ release: 'true' })
  })

  test('does not treat GitHub failures as a missing release', async () => {
    await rm(join(directory, 'state.json'))
    await expect(plan()).rejects.toThrow('gh: Service Unavailable')
  })
})

describe.skipIf(process.platform !== 'linux')('create-release.sh', () => {
  test('publishes a draft that holds every asset', async () => {
    await writeRelease()
    await create()

    const { calls, releases } = await readState()
    expect(calls).toEqual([
      `create v1.2.3 ${commit}`,
      'upload v1.2.3 demo-linux-x64-musl-baseline.gz SHA256SUMS install.sh',
      'publish v1.2.3 latest=true',
    ])
    expect(releases).toMatchObject([{ draft: false, tag_name: 'v1.2.3' }])
  })

  test.each([
    { latest: true, tags: ['v1.2.2', 'v1.2.3-20261230055553', 'other@9.0.0'] },
    { latest: false, tags: ['v1.10.0'] },
  ])('marks the highest version as the latest: $tags', async ({ latest, tags }) => {
    await writeState({ releases: tags.map((tag) => release(tag)), tags: {} })
    await writeRelease()
    await create()
    expect((await readState()).calls.at(-1)).toBe(`publish v1.2.3 latest=${latest}`)
  })

  test('orders the times of pushes', async () => {
    await writeState({ releases: [release('cli@1.2.3-20261230055553')], tags: {} })
    await writeRelease()
    const env = (version: string) => ({ RELEASE_TAG: `cli@${version}`, VERSION: version })
    await create(env('1.2.3-20261229000000'))
    await create(env('1.2.3-20261231000000'))
    expect((await readState()).calls.filter((call) => call.startsWith('publish'))).toEqual([
      'publish cli@1.2.3-20261229000000 latest=false',
      'publish cli@1.2.3-20261231000000 latest=true',
    ])
  })

  test('deletes its draft when the upload fails', async () => {
    await writeState({ fail: 'upload', releases: [], tags: {} })
    await writeRelease()
    await expect(create()).rejects.toThrow('gh: upload failed')
    expect(await readState()).toMatchObject({ calls: [`create v1.2.3 ${commit}`], releases: [] })
  })

  test('changes nothing when a release, a draft, or another tag exists', async () => {
    await writeRelease()
    for (const draft of [true, false]) {
      await writeState({ releases: [{ ...release('v1.2.3'), draft }], tags: {} })
      await expect(create()).rejects.toThrow('A release or a draft for v1.2.3 already exists.')
      expect((await readState()).calls).toEqual([])
    }
    await writeState({ releases: [], tags: { 'v1.2.3': 'a'.repeat(40) } })
    await expect(create()).rejects.toThrow('identifies commit aaaa')
    expect((await readState()).calls).toEqual([])
  })

  test('changes nothing when the files do not match the checksums', async () => {
    const files = await writeRelease()
    await writeFile(join(files, 'extra.gz'), 'extra')
    await expect(create()).rejects.toThrow('holds a file that SHA256SUMS does not list')
    await rm(join(files, 'extra.gz'))
    await writeFile(join(files, 'demo-linux-x64-musl-baseline.gz'), 'damaged')
    await expect(create()).rejects.toThrow('checksum')
    await rm(join(files, 'demo-linux-x64-musl-baseline.gz'))
    await expect(create()).rejects.toThrow('is not a regular file')
    expect((await readState()).calls).toEqual([])
  })
})

describe.skipIf(process.platform === 'win32')('version.sh', () => {
  test.each([
    'pub const VERSION: str = "1.2.3"',
    'version = "1.2.3" # comment',
    '    .version = "1.2.3",',
  ])('replaces only the version in %s', async (line) => {
    const file = join(directory, 'manifest')
    const rest = 'rust-version = "1.97.0"\n.minimum_zig_version = "0.17.1"\n'
    await writeFile(file, `${rest}${line}\nversion = "4.5.6"\n`)
    const script = join(scripts, 'version.sh')
    await expect(exec('bash', [script, file])).resolves.toMatchObject({ stdout: '1.2.3\n' })
    await exec('bash', [script, file, '1.2.3-7'])
    await expect(readFile(file, 'utf8')).resolves.toBe(
      `${rest}${line.replace('1.2.3', '1.2.3-7')}\nversion = "4.5.6"\n`,
    )
    await expect(exec('bash', [script, file, '1/2'])).rejects.toThrow('Invalid version')
  })
})

type State = {
  calls?: string[] | undefined
  fail?: string | undefined
  releases: { draft: boolean; id: number; tag_name: string }[]
  tags: Record<string, string>
}

function release(tag: string) {
  return { draft: false, id: 1, tag_name: tag }
}

function writeState(state: State) {
  return writeFile(join(directory, 'state.json'), JSON.stringify({ calls: [], ...state }))
}

async function readState() {
  const state = JSON.parse(await readFile(join(directory, 'state.json'), 'utf8')) as State
  return { ...state, calls: state.calls ?? [] }
}

async function plan(env: NodeJS.ProcessEnv = {}) {
  const output = join(directory, 'output')
  await writeFile(output, '')
  await run('plan.sh', {
    EVENT_NAME: 'push',
    GITHUB_OUTPUT: output,
    LANGUAGE: 'blood',
    PUBLISH: 'true',
    TAG_PREFIX: 'v',
    TIMESTAMP: 'false',
    VERSION_FILE: 'version.blood',
    ...env,
  })
  const lines = (await readFile(output, 'utf8')).trim().split('\n')
  return Object.fromEntries(lines.map((line) => line.split('=', 2)))
}

function create(env: NodeJS.ProcessEnv = {}) {
  return run('create-release.sh', {
    EXPECTED_COMMIT: commit,
    RELEASE_DIRECTORY: join(directory, 'release'),
    RELEASE_TAG: 'v1.2.3',
    VERSION: '1.2.3',
    ...env,
  })
}

function run(script: string, env: NodeJS.ProcessEnv) {
  return exec('bash', [join(scripts, script)], {
    cwd: repository,
    env: {
      ...process.env,
      FAKE_GH_STATE: join(directory, 'state.json'),
      GH_TOKEN: 'test',
      GITHUB_REPOSITORY: 'wevm/demo',
      PATH: `${join(directory, 'bin')}${delimiter}${process.env.PATH}`,
      ...env,
    },
  })
}

async function writeRelease() {
  const files = join(directory, 'release')
  const asset = 'demo-linux-x64-musl-baseline.gz'
  await mkdir(files)
  await writeFile(join(files, asset), 'program')
  await writeFile(join(files, 'install.sh'), 'installer')
  const digest = createHash('sha256').update('program').digest('hex')
  await writeFile(join(files, 'SHA256SUMS'), `${digest}  ${asset}\n`)
  return files
}

/** Keeps releases and tags in a file, and applies the jq filters of the scripts with jq. */
const fakeGh = `#!/usr/bin/env node
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')

const args = process.argv.slice(2)
const file = process.env.FAKE_GH_STATE
const fail = (message) => {
  process.stderr.write('gh: ' + message + '\\n')
  process.exit(1)
}
if (!fs.existsSync(file)) fail('Service Unavailable (HTTP 503)')
const state = JSON.parse(fs.readFileSync(file, 'utf8'))
const save = (call) => {
  if (call) state.calls.push(call)
  fs.writeFileSync(file, JSON.stringify(state))
}
const option = (name) => {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}
const fields = Object.fromEntries(
  args
    .filter((_, index) => ['--field', '--raw-field'].includes(args[index - 1]))
    .map((field) => field.split('=')),
)
const print = (value) => {
  const text = JSON.stringify(value)
  const filter = option('--jq')
  process.stdout.write(filter ? execFileSync('jq', ['-r', filter], { input: text }) : text)
}

if (args[0] === 'release' && args[1] === 'upload') {
  if (state.fail === 'upload') fail('upload failed')
  save(['upload', args[2], ...args.slice(3, args.indexOf('--repo'))].join(' '))
  process.exit(0)
}
if (args[0] !== 'api') fail('unexpected call ' + args.join(' '))
const route = args.find((arg) => arg.startsWith('repos/')).slice('repos/wevm/demo'.length)
const method = option('--method')
const id = Number(route.split('/')[2])
const release = state.releases.find((item) => item.id === id && item.draft)
if (route === '') print({ visibility: 'public' })
else if (route === '/releases' && method === 'POST') {
  const created = { draft: true, id: 100 + state.releases.length, tag_name: fields.tag_name }
  state.releases.push(created)
  state.commit = fields.target_commitish
  save(['create', fields.tag_name, fields.target_commitish].join(' '))
  print(created)
} else if (route === '/releases') print(state.releases)
else if (method === 'DELETE') {
  state.releases = state.releases.filter((item) => item !== release)
  save()
} else if (method === 'PATCH') {
  release.draft = false
  state.tags[release.tag_name] ??= state.commit
  save('publish ' + release.tag_name + ' latest=' + fields.make_latest)
} else if (route.startsWith('/git/matching-refs/tags/'))
  print(
    Object.keys(state.tags)
      .filter((tag) => tag.startsWith(route.slice('/git/matching-refs/tags/'.length)))
      .map((tag) => ({ ref: 'refs/tags/' + tag })),
  )
else if (route.startsWith('/commits/')) print({ sha: state.tags[route.slice('/commits/'.length)] })
else fail('unexpected call ' + args.join(' '))
`
