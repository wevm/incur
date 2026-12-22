import { Cli, Errors, Fetch, middleware, z } from 'incur'
import type { MiddlewareHandler } from 'incur'
import { expectTypeOf, test } from 'vitest'

test('args in run() infers from args schema', () => {
  const cli = Cli.create('test')
  cli.command('greet', {
    args: z.object({ name: z.string() }),
    run(c) {
      expectTypeOf(c.args).toEqualTypeOf<{ name: string }>()
      return {}
    },
  })
})

test('options in run() infers from options schema', () => {
  const cli = Cli.create('test')
  cli.command('list', {
    options: z.object({
      state: z.enum(['open', 'closed']).default('open'),
      limit: z.number().default(30),
    }),
    run(c) {
      expectTypeOf(c.options).toEqualTypeOf<{ state: 'open' | 'closed'; limit: number }>()
      return {}
    },
  })
})

test('without schemas, run receives empty objects', () => {
  const cli = Cli.create('test')
  cli.command('ping', {
    run(c) {
      expectTypeOf(c.args).toEqualTypeOf<{}>()
      expectTypeOf(c.options).toEqualTypeOf<{}>()
      expectTypeOf(c.request).toEqualTypeOf<Request | undefined>()
      expectTypeOf(c.meta).toEqualTypeOf<Record<string, unknown> | undefined>()
      return { pong: true }
    },
  })
})

test('file commands infer args, options, and output', () => {
  const fileCommand = Cli.command({
    args: z.object({ id: z.string() }),
    options: z.object({ verbose: z.boolean() }),
    output: z.object({ id: z.string() }),
    run(c) {
      expectTypeOf(c.args).toEqualTypeOf<{ id: string }>()
      expectTypeOf(c.options).toEqualTypeOf<{ verbose: boolean }>()
      return { id: c.args.id }
    },
  })

  expectTypeOf(fileCommand.run).toBeFunction()
  expectTypeOf(Cli.create('test').fs()).toMatchTypeOf<Cli.Cli>()
})

test('fetch command accepts OpenAPI object and URL sources', () => {
  const cli = Cli.create('test')
  const fetch = () => new Response()

  cli.command('apiJson', {
    fetch,
    openapi: { paths: {} },
  })

  cli.command('apiString', {
    fetch,
    openapi: 'https://api.example.com/openapi.json',
  })

  cli.command('apiUrl', {
    fetch,
    openapi: new URL('https://api.example.com/openapi.json'),
  })

  cli.command('hostedApi', {
    fetch: Fetch.fromRequest('https://api.example.com'),
    openapi: 'openapi.json',
    openapiConfig: { mode: 'namespace' },
  })

  cli.command('apiOperationMode', {
    fetch,
    openapi: { paths: {} },
    openapiConfig: { mode: 'operation' },
  })
})

test('command accepts MCP string URL and object sources', () => {
  const cli = Cli.create('test')
  const fetch = () => new Response()

  cli.command('docsString', {
    mcp: 'https://mcp.example.com/mcp',
  })

  cli.command('docsUrl', {
    mcp: new URL('https://mcp.example.com/mcp'),
  })

  cli.command('docsObject', {
    mcp: {
      url: new URL('https://mcp.example.com/mcp'),
      headers: { authorization: 'Bearer token' },
      fetch,
    },
    outputPolicy: 'agent-only',
  })
})

test('root fetch accepts hosted request sources with OpenAPI paths', () => {
  Cli.create('test', {
    fetch: Fetch.fromRequest('https://api.example.com'),
    openapi: '/openapi.json',
    openapiConfig: { mode: 'namespace' },
  })

  Cli.create('test', {
    fetch: Fetch.fromRequest(new URL('https://api.example.com')),
    openapi: new URL('https://api.example.com/openapi.json'),
    openapiConfig: { mode: 'operation' },
  })

  Cli.create('test', {
    // @ts-expect-error -- hosted fetches must use Fetch.fromRequest.
    fetch: 'https://api.example.com',
    openapi: '/openapi.json',
  })

  Cli.create('test', {
    fetch: Fetch.fromRequest('https://api.example.com'),
    openapi: '/openapi.json',
    openapiConfig: {
      // @ts-expect-error -- OpenAPI mode must be namespace or operation.
      mode: 'path',
    },
  })
})

test('output constrains run return type', () => {
  const cli = Cli.create('test')
  cli.command('greet', {
    output: z.object({ message: z.string() }),
    run() {
      return { message: 'hello' }
    },
  })

  // @ts-expect-error — return doesn't match output schema
  cli.command('greet', {
    output: z.object({ message: z.string() }),
    run() {
      return { wrong: 123 }
    },
  })
})

test('alias keys are constrained to option keys', () => {
  const cli = Cli.create('test')
  cli.command('list', {
    options: z.object({ state: z.string(), limit: z.number() }),
    alias: { state: 's', limit: 'l' },
    run: () => ({}),
  })

  // @ts-expect-error — 'foo' is not an option key
  cli.command('list', {
    options: z.object({ state: z.string() }),
    alias: { foo: 'f' },
    run: () => ({}),
  })
})

test('ok() data param is typed from output schema', () => {
  const cli = Cli.create('test')
  cli.command('list', {
    output: z.object({ items: z.array(z.string()) }),
    run(c) {
      return c.ok({ items: ['a', 'b'] })
    },
  })

  cli.command('list2', {
    output: z.object({ items: z.array(z.string()) }),
    run(c) {
      // @ts-expect-error — data doesn't match output schema
      return c.ok({ wrong: 123 })
    },
  })
})

test('Cta accepts string shorthand', () => {
  expectTypeOf<'auth login'>().toMatchTypeOf<Cli.Cta>()
})

test('Cta accepts object form', () => {
  expectTypeOf<{ command: 'auth login'; description: 'Log in' }>().toMatchTypeOf<Cli.Cta>()
})

test('Cta narrows strings and objects to registered commands', () => {
  type Commands = {
    get: { args: { id: number }; options: {} }
    list: { args: {}; options: { limit: number } }
  }
  type Cta = Cli.Cta<Commands>

  // string suggests registered command names but accepts any string
  expectTypeOf<'get'>().toMatchTypeOf<Cta>()
  expectTypeOf<'list'>().toMatchTypeOf<Cta>()
  expectTypeOf<'anything else'>().toMatchTypeOf<Cta>()

  // object form narrows args/options via discriminated union on command
  expectTypeOf<{ command: 'get'; args: { id: 42 } }>().toMatchTypeOf<Cta>()
  expectTypeOf<{ command: 'list'; options: { limit: 10 } }>().toMatchTypeOf<Cta>()
})

test('IncurError cta takes the same commands as error() cta', () => {
  type Commands = NonNullable<Errors.IncurError.Options['cta']>['commands']
  expectTypeOf<Commands>().toEqualTypeOf<Cli.Cta[]>()
  expectTypeOf<Errors.IncurError['cta']>().toEqualTypeOf<Errors.IncurError.CtaBlock | undefined>()
})

test('vars are typed in run context', () => {
  Cli.create('test', {
    vars: z.object({ user: z.string(), count: z.number().default(0) }),
  }).command('check', {
    run(c) {
      expectTypeOf(c.var.user).toEqualTypeOf<string>()
      expectTypeOf(c.var.count).toEqualTypeOf<number>()
      return {}
    },
  })
})

test('vars are typed in middleware set()', () => {
  Cli.create('test', {
    vars: z.object({ user: z.string() }),
  }).use((c, _next) => {
    // valid key
    c.set('user', 'alice')
    // @ts-expect-error — 'unknown' is not a declared var key
    c.set('unknown', 'value')
  })
})

test('without vars, c.var is empty object', () => {
  Cli.create('test').command('ping', {
    run(c) {
      expectTypeOf(c.var).toEqualTypeOf<{}>()
      return {}
    },
  })
})

test('command() accumulates command types through chaining', () => {
  const cli = Cli.create('test')
    .command('get', {
      args: z.object({ id: z.number() }),
      options: z.object({ verbose: z.boolean().default(false) }),
      run: (c) => ({ id: c.args.id }),
    })
    .command('list', {
      options: z.object({ limit: z.number().default(30) }),
      run: () => ({ items: [] }),
    })

  type Commands = typeof cli extends Cli.Cli<infer C> ? C : never
  expectTypeOf<Commands['get']>().toEqualTypeOf<{
    args: { id: number }
    options: { verbose: boolean }
  }>()
  expectTypeOf<Commands['list']>().toEqualTypeOf<{ args: {}; options: { limit: number } }>()
})

test('mounted callable sub-app types include the root and children', () => {
  const project = Cli.create('project', {
    args: z.object({ id: z.string() }),
    options: z.object({ verbose: z.boolean() }),
    run: () => ({}),
  }).command('list', {
    options: z.object({ limit: z.number() }),
    run: () => ({}),
  })
  const cli = Cli.create('test').command(project)

  type Commands = typeof cli extends Cli.Cli<infer commands> ? commands : never
  expectTypeOf<keyof Commands>().toEqualTypeOf<'project' | 'project list'>()
  expectTypeOf<Commands['project']>().toEqualTypeOf<{
    args: { id: string }
    options: { verbose: boolean }
  }>()
  expectTypeOf<Commands['project list']>().toEqualTypeOf<{
    args: {}
    options: { limit: number }
  }>()
})

test('middleware<typeof cli.vars>() infers vars types', () => {
  const cli = Cli.create('test', {
    vars: z.object({ user: z.string(), count: z.number() }),
  })

  const mw = middleware<typeof cli.vars>((c, _next) => {
    expectTypeOf(c.var.user).toEqualTypeOf<string>()
    expectTypeOf(c.var.count).toEqualTypeOf<number>()
    c.set('user', 'alice')
    // @ts-expect-error — 'unknown' is not a declared var key
    c.set('unknown', 'value')
  })

  expectTypeOf(mw).toEqualTypeOf<MiddlewareHandler<typeof cli.vars>>()
})

test('middleware() without generic gives empty context', () => {
  middleware((c, _next) => {
    expectTypeOf(c.var).toEqualTypeOf<{}>()
    expectTypeOf(c.env).toEqualTypeOf<{}>()
    expectTypeOf(c.format).toEqualTypeOf<'toon' | 'json' | 'yaml' | 'md' | 'jsonl'>()
    expectTypeOf(c.formatExplicit).toEqualTypeOf<boolean>()
  })
})

test('env is typed in middleware via .use()', () => {
  Cli.create('test', {
    env: z.object({
      API_TOKEN: z.string(),
      API_URL: z.string().default('https://api.example.com'),
    }),
  }).use((c, _next) => {
    expectTypeOf(c.env.API_TOKEN).toEqualTypeOf<string>()
    expectTypeOf(c.env.API_URL).toEqualTypeOf<string>()
  })
})

test('without env, c.env is empty object in middleware', () => {
  Cli.create('test').use((c, _next) => {
    expectTypeOf(c.env).toEqualTypeOf<{}>()
  })
})

test('middleware<vars, env>() infers both vars and env types', () => {
  const cli = Cli.create('test', {
    env: z.object({ API_TOKEN: z.string() }),
    vars: z.object({ user: z.string() }),
  })

  const mw = middleware<typeof cli.vars, typeof cli.env>((c, _next) => {
    expectTypeOf(c.env.API_TOKEN).toEqualTypeOf<string>()
    expectTypeOf(c.var.user).toEqualTypeOf<string>()
    c.set('user', 'alice')
  })

  expectTypeOf(mw).toEqualTypeOf<MiddlewareHandler<typeof cli.vars, typeof cli.env>>()
})

test('middleware context has error() for short-circuiting', () => {
  const vars = z.object({ session: z.custom<{ id: string } | null>() })

  const requireAuth = middleware<typeof vars>((c, next) => {
    if (!c.var.session)
      return c.error({
        code: 'NOT_AUTHENTICATED',
        message: 'You are not authenticated.',
        cta: {
          description: 'Log in:',
          commands: [{ command: 'auth login', description: 'Log in' }],
        },
      })
    return next()
  })

  Cli.create('test', { vars }).command('deploy', {
    middleware: [requireAuth],
    run: () => ({ deployed: true }),
  })
})

test('middleware error() returns never', () => {
  middleware((c, _next) => {
    expectTypeOf(c.error).returns.toEqualTypeOf<never>()
  })
})

test('c.error() accepts optional exitCode', () => {
  Cli.create('test').command('fail', {
    run(c) {
      // with exitCode
      c.error({ code: 'ERR', message: 'fail', exitCode: 10 })
      // without exitCode
      c.error({ code: 'ERR', message: 'fail' })
      return {}
    },
  })
})

test('env is typed in per-command middleware', () => {
  Cli.create('test', {
    env: z.object({ API_TOKEN: z.string() }),
  }).command('deploy', {
    middleware: [
      (c, next) => {
        expectTypeOf(c.env.API_TOKEN).toEqualTypeOf<string>()
        return next()
      },
    ],
    run: () => ({}),
  })
})

test('run() context exposes format metadata', () => {
  const cli = Cli.create('test')
  cli.command('ping', {
    run(c) {
      expectTypeOf(c.format).toEqualTypeOf<'toon' | 'json' | 'yaml' | 'md' | 'jsonl'>()
      expectTypeOf(c.formatExplicit).toEqualTypeOf<boolean>()
      return { pong: true }
    },
  })
})

test('command mcp metadata accepts instructions and annotations', () => {
  Cli.create('test').command('read', {
    mcp: {
      name: 'read_data',
      description: 'Read data through MCP',
      annotations: {
        title: 'Read data',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      instructions: 'Only pass validated input.',
    },
    run: () => ({ ok: true }),
  })

  Cli.create('test').command('hidden', {
    mcp: false,
    run: () => ({ ok: true }),
  })

  Cli.create('test').command(Cli.create('hidden', { mcp: false }))

  Cli.create('test', {
    mcp: {
      instructions: 'Use this server for test commands.',
      stateless: false,
      tools: {
        discovery: 'progressive',
        include: ['read_*'],
        exclude: ['*_secret'],
      },
      // @ts-expect-error -- annotations belong on command definitions
      annotations: { readOnlyHint: true },
    },
  })

  Cli.create('test', {
    mcp: {
      // @ts-expect-error -- discovery only accepts supported strategies
      tools: { discovery: 'lazy' },
    },
  })
})

test('command mcp headers are keyed by argument and option names', () => {
  Cli.create('test').command('get', {
    args: z.object({ id: z.string() }),
    options: z.object({ region: z.string() }),
    mcp: {
      title: 'Get item',
      icons: [{ src: 'https://example.com/get.png', theme: 'dark' }],
      headers: { id: 'Item-Id', region: 'Region' },
    },
    run: () => ({ ok: true }),
  })

  // @ts-expect-error -- headers name arguments or options
  Cli.create('test').command('get', {
    args: z.object({ id: z.string() }),
    mcp: { headers: { missing: 'Missing' } },
    run: () => ({ ok: true }),
  })

  Cli.create('test', { mcp: { cache: { ttlMs: 60_000, cacheScope: 'public' } } })
})

test('command metadata accepts destructive flag', () => {
  Cli.create('test').command('destroy', {
    destructive: true,
    run: () => ({ ok: true }),
  })

  Cli.create('destroy', {
    destructive: true,
    run: () => ({ ok: true }),
  })
})

test('root run() context exposes displayName', () => {
  Cli.create('test', {
    run(c) {
      expectTypeOf(c.displayName).toEqualTypeOf<string>()
      return { pong: true }
    },
  })
})

test('create() accepts root command hint', () => {
  Cli.create('test', {
    hint: 'Fetch immediately before sending the transaction.',
    run: () => ({ ok: true }),
  })

  Cli.create({
    name: 'test',
    hint: 'Fetch immediately before sending the transaction.',
    run: () => ({ ok: true }),
  })
})

test('create() accepts config-file defaults options', () => {
  Cli.create('test', {
    config: {},
  })

  Cli.create('test', {
    config: { flag: 'config' },
  })

  Cli.create('test', {
    config: { files: ['.myrc.json', '~/.config/my/config.json'] },
  })

  Cli.create('test', {
    config: {
      flag: 'config',
      files: ['config.toml'],
      loader: async (path) => {
        if (!path) return undefined
        return { key: 'value' }
      },
    },
  })

  Cli.create('test', {
    config: { loader: async () => ({ key: 'value' }) },
  })

  Cli.create('test', {
    // @ts-expect-error — flag must be a string
    config: { flag: true },
  })

  Cli.create('test', {
    // @ts-expect-error — files must be string[]
    config: { files: [42] },
  })
})

test('globals type flows to middleware context', () => {
  Cli.create('test', {
    globals: z.object({ apiKey: z.string().optional() }),
  }).use(async (c, next) => {
    expectTypeOf(c.globals.apiKey).toEqualTypeOf<string | undefined>()
    await next()
  })
})

test('globals type flows to command contexts', () => {
  Cli.create('test', {
    globals: z.object({ apiKey: z.string().optional() }),
  }).command('ping', {
    middleware: [
      (c, next) => {
        expectTypeOf(c.globals.apiKey).toEqualTypeOf<string | undefined>()
        return next()
      },
    ],
    run(c) {
      expectTypeOf(c.globals.apiKey).toEqualTypeOf<string | undefined>()
      return {}
    },
  })

  Cli.create('test', {
    globals: z.object({ apiKey: z.string().optional() }),
    run(c) {
      expectTypeOf(c.globals.apiKey).toEqualTypeOf<string | undefined>()
      return {}
    },
  })
})

test('globalAlias keys are constrained to globals schema keys', () => {
  Cli.create('test', {
    globals: z.object({ apiKey: z.string() }),
    globalAlias: { apiKey: 'k' },
  })

  const globals = z.object({ apiKey: z.string() })
  // @ts-expect-error — 'foo' is not a key of the globals schema
  const badAlias: Partial<Record<keyof z.output<typeof globals>, string>> = { foo: 'f' }
  void badAlias
})

test('prompt get() and complete infer from the args schema', () => {
  Cli.create('test')
    .prompt('review', {
      args: z.object({ code: z.string(), style: z.enum(['brief', 'deep']).default('brief') }),
      complete: { style: (value) => [value] },
      get(args) {
        expectTypeOf(args).toEqualTypeOf<{ code: string; style: 'brief' | 'deep' }>()
        return `Review ${args.code}`
      },
    })
    .prompt('bad', {
      args: z.object({ code: z.string() }),
      // @ts-expect-error — 'other' is not an argument
      complete: { other: () => [] },
      get: () => 'x',
    })
    .prompt('hello', {
      get(args) {
        expectTypeOf(args).toEqualTypeOf<Record<string, string>>()
        return []
      },
    })
    .resourceTemplate('docs', {
      uriTemplate: 'docs://{page}',
      read(uri, variables) {
        expectTypeOf(uri).toEqualTypeOf<string>()
        expectTypeOf(variables).toEqualTypeOf<Record<string, string>>()
        return { text: uri }
      },
    })
})

test('c.elicit content infers from the schema', () => {
  Cli.create('test').command('ask', {
    async run(c) {
      const answer = await c.elicit({
        message: 'Who?',
        schema: z.object({ name: z.string(), role: z.enum(['dev', 'ops']).default('dev') }),
      })
      if (answer.action === 'accept')
        expectTypeOf(answer.content).toEqualTypeOf<{ name: string; role: 'dev' | 'ops' }>()
      else expectTypeOf(answer.action).toEqualTypeOf<'decline' | 'cancel'>()
      const opened = await c.elicit.url({ message: 'Sign in', url: 'https://example.com' })
      expectTypeOf(opened).toEqualTypeOf<{ action: 'accept' | 'decline' | 'cancel' }>()
      return {}
    },
  })
})

test('render() infers its data from the output schema', () => {
  const cli = Cli.create('test')
  cli.command('balance', {
    output: z.object({ amount: z.string(), symbol: z.string() }),
    render(data) {
      expectTypeOf(data).toEqualTypeOf<{ amount: string; symbol: string }>()
      return `${data.amount} ${data.symbol}`
    },
    run: () => ({ amount: '1', symbol: 'USDC' }),
  })
  Cli.create('leaf', {
    output: z.object({ pong: z.boolean() }),
    render(data) {
      expectTypeOf(data).toEqualTypeOf<{ pong: boolean }>()
      return undefined
    },
    run: () => ({ pong: true }),
  })
})
