import { describe, expect, test, vi } from 'vitest'
import { parse as yamlParse } from 'yaml'
import { z } from 'zod'

vi.mock('./SyncSkills.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./SyncSkills.js')>()
  return { ...actual, readHash: () => undefined }
})

import { app as prefixedApp } from '../test/fixtures/hono-api-prefixed.js'
import { app } from '../test/fixtures/hono-api.js'
import { app as openapiApp, spec as openapiSpec } from '../test/fixtures/hono-openapi-app.js'
import { spec } from '../test/fixtures/openapi-spec.js'
import * as Cli from './Cli.js'
import * as Fetch from './Fetch.js'
import * as Openapi from './Openapi.js'

function serve(cli: { serve: Cli.Cli['serve'] }, argv: string[]) {
  let output = ''
  let exitCode: number | undefined
  return cli
    .serve(argv, {
      stdout: (s) => (output += s),
      exit: (c) => {
        exitCode = c
      },
    })
    .then(() => ({
      output,
      exitCode,
    }))
}

function json(output: string) {
  return JSON.parse(output.replace(/"duration": "[^"]+"/g, '"duration": "<stripped>"'))
}

function openapiUrl() {
  return `data:application/json,${encodeURIComponent(JSON.stringify(spec))}`
}

function hostedApiFetch() {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const url = new URL(request.url)

    if (url.href === 'https://api.example.com/api/openapi.json') return Response.json(spec)
    if (url.pathname === '/api/users') {
      url.pathname = '/users'
      return app.fetch(new Request(url, request))
    }

    return new Response('Not Found', { status: 404 })
  })
}

describe('fromCli', () => {
  test('generates OpenAPI 3.2 paths with inferred methods', () => {
    const cli = Cli.create('api', { description: 'API', version: '1.2.3' })
      .command('users list', {
        description: 'List users',
        options: z.object({ limit: z.coerce.number().optional() }),
        output: z.object({ users: z.array(z.object({ id: z.string() })) }),
        run() {
          return { users: [] }
        },
      })
      .command('users update', {
        description: 'Update a user',
        args: z.object({ id: z.string() }),
        options: z.object({ name: z.string() }),
        run() {
          return { ok: true }
        },
      })
      .command('users delete', {
        args: z.object({ id: z.string() }),
        run() {
          return { ok: true }
        },
      })

    const spec = Openapi.fromCli(cli)
    expect(spec.openapi).toBe('3.2.0')
    expect(spec.info).toEqual({ title: 'api', version: '0.0.0', description: 'API' })
    expect(spec.paths?.['/users/list']?.get).toMatchObject({
      operationId: 'getUsersList',
      summary: 'List users',
      parameters: [{ name: 'limit', in: 'query', schema: { type: 'number' } }],
    })
    expect(spec.paths?.['/users/update/{id}']?.patch).toMatchObject({
      operationId: 'patchUsersUpdateId',
      summary: 'Update a user',
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['name'],
              properties: { name: { type: 'string' } },
            },
          },
        },
      },
    })
    expect(spec.paths?.['/users/delete/{id}']?.delete).toMatchObject({
      operationId: 'deleteUsersDeleteId',
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
    })
  })

  test('serves generated OpenAPI schema', async () => {
    const cli = Cli.create('api', { description: 'API' }).command('status', {
      run() {
        return { ok: true }
      },
    })

    const jsonResponse = await cli.fetch(new Request('http://localhost/openapi.json'))
    const json = await jsonResponse.json()
    expect(json.openapi).toBe('3.2.0')
    expect(json.paths['/status'].get.operationId).toBe('getStatus')

    const wellKnownResponse = await cli.fetch(
      new Request('http://localhost/.well-known/openapi.json'),
    )
    expect(await wellKnownResponse.json()).toMatchObject(json)

    const ymlResponse = await cli.fetch(new Request('http://localhost/openapi.yml'))
    expect(ymlResponse.headers.get('content-type')).toBe('application/yaml')
    expect(yamlParse(await ymlResponse.text()).paths['/status'].get.operationId).toBe('getStatus')

    const yamlResponse = await cli.fetch(new Request('http://localhost/openapi.yaml'))
    expect(yamlParse(await yamlResponse.text()).openapi).toBe('3.2.0')
  })

  test('describes the error envelope for failed commands', () => {
    const spec = Openapi.fromCli(Cli.create('api').command('status', { run: () => ({}) }))
    const responses = spec.paths?.['/status']?.get?.responses as Record<string, any>
    expect(responses['500'].content['application/json'].schema.properties.error)
      .toMatchInlineSnapshot(`
        {
          "properties": {
            "code": {
              "type": "string",
            },
            "hint": {
              "type": "string",
            },
            "message": {
              "type": "string",
            },
            "retryable": {
              "type": "boolean",
            },
          },
          "required": [
            "code",
            "message",
          ],
          "type": "object",
        }
      `)
    expect(responses['400']).toEqual({ ...responses['500'], description: 'Validation error.' })
  })

  test('includes callable groups and their child commands', () => {
    const project = Cli.create('project', { run: () => ({}) }).command('list', {
      run: () => ({}),
    })
    const spec = Openapi.fromCli(Cli.create('api').command(project))

    expect(spec.paths?.['/project']?.post).toBeDefined()
    expect(spec.paths?.['/project/list']?.get).toBeDefined()
  })

  test('includes globals in operation inputs', async () => {
    const cli = Cli.create('api', {
      globals: z.object({ network: z.enum(['mainnet', 'testnet']).describe('Network to use') }),
    })
      .command('users list', {
        options: z.object({ limit: z.number().optional() }),
        run: () => ({}),
      })
      .command('users create', {
        options: z.object({ name: z.string() }),
        run: () => ({}),
      })
      .command('deploy', { run: () => ({}) })

    const spec = Openapi.fromCli(cli)
    const network = { description: 'Network to use', enum: ['mainnet', 'testnet'], type: 'string' }
    expect(spec.paths?.['/users/list']?.get?.parameters).toEqual([
      { name: 'limit', in: 'query', schema: { type: 'number' } },
      { name: 'network', in: 'query', required: true, schema: network },
    ])
    expect(spec.paths?.['/users/create']?.post?.requestBody).toMatchObject({
      required: true,
      content: {
        'application/json': {
          schema: {
            properties: { name: { type: 'string' }, network },
            required: ['name', 'network'],
          },
        },
      },
    })
    expect(spec.paths?.['/deploy']?.post?.requestBody).toMatchObject({
      content: { 'application/json': { schema: { properties: { network } } } },
    })

    const served = await cli.fetch(new Request('http://localhost/openapi.json'))
    expect((await served.json()).paths).toEqual(spec.paths)
  })
})

describe('generateCommands', () => {
  test('generates command entries from spec', async () => {
    const commands = await Openapi.generateCommands(spec, app.fetch)
    expect(commands.has('listUsers')).toBe(true)
    expect(commands.has('createUser')).toBe(true)
    expect(commands.has('getUser')).toBe(true)
    expect(commands.has('deleteUser')).toBe(true)
    expect(commands.has('healthCheck')).toBe(true)
  })

  test('command has description from summary', async () => {
    const commands = await Openapi.generateCommands(spec, app.fetch)
    const cmd = commands.get('listUsers')!
    if ('_group' in cmd) throw new Error('expected listUsers command')
    expect(cmd.description).toBe('List users')
  })

  test('command concatenates summary and description for MCP', async () => {
    const commands = await Openapi.generateCommands(spec, app.fetch)
    const cmd = commands.get('listUsers')!
    if ('_group' in cmd) throw new Error('expected listUsers command')
    expect(cmd.mcp?.description).toBe(
      'List users\n\nReturns users ordered by creation date. Use `limit` to cap the page size.',
    )
    const summaryOnly = commands.get('createUser')!
    if ('_group' in summaryOnly) throw new Error('expected createUser command')
    expect(summaryOnly.mcp).toEqual({
      annotations: {
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
        readOnlyHint: false,
      },
    })
    expect(cmd.mcp?.annotations).toEqual({
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
      readOnlyHint: true,
    })
  })

  test('coerced number params preserve description', async () => {
    const commands = await Openapi.generateCommands(spec, app.fetch)
    const cmd = commands.get('listUsers')!
    if ('_group' in cmd) throw new Error('expected listUsers command')
    const limitSchema = cmd.options!.shape.limit
    expect(limitSchema.description).toBe('Max results')
  })

  test('compact strips examples and oversized patterns', async () => {
    const longPattern = `^${'(?:x|y)'.repeat(60)}$`
    const compactSpec = {
      openapi: '3.0.0',
      info: { title: 'Test API', version: '1.0.0' },
      paths: {
        '/items': {
          get: {
            operationId: 'listItems',
            parameters: [
              {
                name: 'address',
                in: 'query',
                schema: {
                  type: 'string',
                  pattern: '^0x[0-9a-fA-F]{40}$',
                  examples: ['0xbe058e1c4df8a4366a387bf595b284246a93039e'],
                },
              },
              {
                name: 'timestamp',
                in: 'query',
                schema: {
                  type: 'string',
                  description: 'ISO 8601 timestamp',
                  allOf: [{ pattern: longPattern }, { pattern: longPattern }],
                },
              },
              {
                name: 'created',
                in: 'query',
                schema: { type: 'string', format: 'date-time', description: 'Creation time' },
              },
            ],
            responses: { '200': { description: 'OK' } },
          },
        },
      },
    } as const

    const commands = await Openapi.generateCommands(compactSpec, app.fetch, {
      config: { compact: true },
    })
    const cmd = commands.get('listItems')!
    if ('_group' in cmd) throw new Error('expected listItems command')
    const schema = z.toJSONSchema(cmd.options!, { io: 'input' }) as {
      properties: Record<string, Record<string, unknown>>
    }

    // Short patterns survive; examples and oversized patterns are stripped.
    expect(schema.properties.address).toMatchObject({ pattern: '^0x[0-9a-fA-F]{40}$' })
    expect(schema.properties.address!.examples).toBeUndefined()
    expect(schema.properties.timestamp).toMatchObject({ description: 'ISO 8601 timestamp' })
    expect(JSON.stringify(schema)).not.toContain('(?:x|y)')
    // Date/time formats are dropped so zod cannot re-derive its oversized ISO regex.
    expect(schema.properties.created).toEqual({ type: 'string', description: 'Creation time' })
  })

  test('security: false skips credential options', async () => {
    const securedSpec = {
      openapi: '3.0.0',
      info: { title: 'Test API', version: '1.0.0' },
      components: {
        securitySchemes: {
          tokenAuth: { type: 'apiKey', in: 'header', name: 'x-api-key' },
          bearerAuth: { type: 'http', scheme: 'bearer' },
        },
      },
      security: [{ tokenAuth: [] }, { bearerAuth: [] }],
      paths: {
        '/secret': {
          get: {
            operationId: 'getSecret',
            responses: { '200': { description: 'OK' } },
          },
        },
      },
    } as const

    const generated = await Openapi.generateCommands(securedSpec, app.fetch)
    const secured = generated.get('getSecret')!
    if ('_group' in secured) throw new Error('expected getSecret command')
    expect(Object.keys(secured.options!.shape)).toEqual(['x-api-key', 'authorization'])

    const skipped = await Openapi.generateCommands(securedSpec, app.fetch, {
      config: { security: false },
    })
    const bare = skipped.get('getSecret')!
    if ('_group' in bare) throw new Error('expected getSecret command')
    expect(bare.options).toBeUndefined()
  })

  test('generates namespace command groups from paths', async () => {
    const commands = await Openapi.generateCommands(spec, app.fetch, {
      config: { mode: 'namespace' },
    })
    expect([...commands.keys()].sort()).toMatchInlineSnapshot(`
      [
        "health",
        "users",
      ]
    `)

    const users = commands.get('users')!
    expect('_group' in users).toMatchInlineSnapshot(`true`)
    expect('_group' in users ? users.description : undefined).toMatchInlineSnapshot(`"List users"`)
    expect('_group' in users ? [...users.commands.keys()].sort() : []).toMatchInlineSnapshot(`
      [
        "get",
        "id",
        "post",
      ]
    `)

    const id = '_group' in users ? users.commands.get('id')! : undefined
    expect(id && '_group' in id ? id.description : undefined).toMatchInlineSnapshot(`"User ID"`)
    expect(id && '_group' in id ? [...id.commands.keys()].sort() : []).toMatchInlineSnapshot(`
      [
        "delete",
        "get",
      ]
    `)
  })

  test('include generates commands only for matching operations', async () => {
    const included: string[] = []
    const commands = await Openapi.generateCommands(spec, app.fetch, {
      config: {
        include: ({ method, path }) => {
          included.push(`${method} ${path}`)
          return path.startsWith('/users') && method === 'get'
        },
        mode: 'namespace',
      },
    })
    expect(included.length).toBeGreaterThan(0)
    expect([...commands.keys()]).toMatchInlineSnapshot(`
      [
        "users",
      ]
    `)

    const users = commands.get('users')!
    expect('_group' in users ? [...users.commands.keys()].sort() : []).toMatchInlineSnapshot(`
      [
        "get",
        "id",
      ]
    `)
  })

  test('versions latest names commands without versions and calls the highest version', async () => {
    const operation = (summary: string, parameters: string[] = []) => ({
      parameters: parameters.map((name) => ({
        in: 'path',
        name,
        required: true,
        schema: { type: 'string' },
      })), // prettier-ignore
      responses: { '200': { description: 'OK' } },
      summary,
    })
    const versioned = {
      openapi: '3.0.0',
      info: { title: 'Versioned API', version: '1.0.0' },
      paths: {
        '/health': { get: operation('Unversioned health') },
        '/v1/health': { get: operation('Versioned health') },
        '/v1/users': { get: operation('List users'), post: operation('Create user (old)') },
        '/v1/users/{id}': { get: operation('Get user (old)', ['id']) },
        '/v1/users/{id}/avatar': { get: operation('Get avatar', ['id']) },
        '/v10/users/{userId}': { get: operation('Get user', ['userId']) },
        '/v2/users': { post: operation('Create user') },
        '/v2/users/{key}': { get: operation('Get user (older)', ['key']) },
      },
    }
    const requests: string[] = []
    const cli = Cli.create('test', { description: 'test' }).command('api', {
      fetch(request) {
        requests.push(`${request.method} ${new URL(request.url).pathname}`)
        return Response.json({ ok: true })
      },
      openapi: versioned,
      openapiConfig: { mode: 'namespace', versions: 'latest' },
    })

    const { output } = await serve(cli, ['api', '--help'])
    expect(output).toContain('health')
    expect(output).toContain('users')
    expect(output).not.toMatch(/\bv\d+\b/)
    for (const argv of [
      ['health'],
      ['users', 'get'],
      ['users', 'post'],
      ['users', 'userId', '42'],
      ['users', 'id', 'avatar', '42'],
    ])
      await serve(cli, ['api', ...argv])
    expect(requests).toMatchInlineSnapshot(`
      [
        "GET /v1/health",
        "GET /v1/users",
        "POST /v2/users",
        "GET /v10/users/42",
        "GET /v1/users/42/avatar",
      ]
    `)
  })

  test('groups describes generated command groups', async () => {
    const commands = await Openapi.generateCommands(spec, app.fetch, {
      config: {
        groups: { missing: 'Ignored', users: 'Manage users', 'users id': 'One user' },
        mode: 'namespace',
      },
    })
    const users = commands.get('users')!
    expect('_group' in users ? users.description : undefined).toMatchInlineSnapshot(
      `"Manage users"`,
    )
    const id = '_group' in users ? users.commands.get('id')! : undefined
    expect(id && '_group' in id ? id.description : undefined).toMatchInlineSnapshot(`"One user"`)
    expect(commands.has('missing')).toBe(false)
  })

  /** Operations whose JSON request bodies are composed with `anyOf`, `oneOf`, or `allOf`. */
  const composedSpec = {
    openapi: '3.1.0',
    info: { title: 'Composed API', version: '1.0.0' },
    paths: {
      '/events': {
        post: {
          operationId: 'createEvent',
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  oneOf: [
                    {
                      type: 'object',
                      properties: { kind: { const: 'push' }, ref: { type: 'string' } },
                      required: ['kind', 'ref'],
                    },
                    {
                      type: 'object',
                      properties: { kind: { const: 'tag' }, name: { type: 'string' } },
                      required: ['kind', 'name'],
                    },
                  ],
                },
              },
            },
          },
          responses: { '200': { description: 'OK' } },
        },
      },
      '/items': {
        post: {
          operationId: 'createItem',
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  allOf: [
                    { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
                    { type: 'object', properties: { note: { type: 'string' } } },
                  ],
                },
              },
            },
          },
          responses: { '200': { description: 'OK' } },
        },
      },
      '/policy': {
        put: {
          operationId: 'setPolicy',
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  anyOf: [
                    {
                      type: 'object',
                      properties: { enabled: { const: false } },
                      required: ['enabled'],
                    },
                    {
                      type: 'object',
                      properties: { enabled: { const: true }, limit: { type: 'string' } },
                      required: ['enabled', 'limit'],
                    },
                  ],
                },
              },
            },
          },
          responses: { '200': { description: 'OK' } },
        },
      },
      '/rpc': {
        post: {
          operationId: 'rpc',
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  anyOf: [
                    {
                      type: 'object',
                      properties: { method: { type: 'string' }, params: { type: 'array' } },
                      required: ['method'],
                    },
                    { type: 'array', items: { type: 'object' } },
                  ],
                },
              },
            },
          },
          responses: { '200': { description: 'OK' } },
        },
      },
    },
  } as const

  test('flattens composed request bodies into options', async () => {
    const commands = await Openapi.generateCommands(composedSpec, app.fetch)
    const fields = Object.fromEntries(
      ['createEvent', 'createItem', 'rpc', 'setPolicy'].map((name) => {
        const cmd = commands.get(name)!
        if ('_group' in cmd) throw new Error(`expected ${name} command`)
        const schema = z.toJSONSchema(cmd.options!, { io: 'input' }) as {
          properties: Record<string, unknown>
          required?: string[] | undefined
        }
        return [name, { properties: Object.keys(schema.properties), required: schema.required }]
      }),
    )
    // Union variants merge their fields; a field stays required only when every variant requires it.
    // `allOf` members accumulate fields and requirements. Array variants contribute no fields.
    expect(fields).toMatchInlineSnapshot(`
      {
        "createEvent": {
          "properties": [
            "kind",
            "ref",
            "name",
          ],
          "required": [
            "kind",
          ],
        },
        "createItem": {
          "properties": [
            "id",
            "note",
          ],
          "required": [
            "id",
          ],
        },
        "rpc": {
          "properties": [
            "method",
            "params",
          ],
          "required": [
            "method",
          ],
        },
        "setPolicy": {
          "properties": [
            "enabled",
            "limit",
          ],
          "required": [
            "enabled",
          ],
        },
      }
    `)
  })

  test('sends composed request bodies', async () => {
    const cli = Cli.create('test', { description: 'test' }).command('api', {
      fetch: async (request) => Response.json(await request.json()),
      openapi: composedSpec,
    })
    const { output } = await serve(cli, ['api', 'createEvent', '--kind', 'tag', '--name', 'v1'])
    expect(output).toMatchInlineSnapshot(`
      "kind: tag
      name: v1
      "
    `)
  })

  test('keeps unconditional defaults and treats `true` variants as unconstrained', async () => {
    const spec = {
      openapi: '3.1.0',
      info: { title: 'Edge API', version: '1.0.0' },
      paths: {
        '/stock': {
          put: {
            operationId: 'setStock',
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { qty: { type: 'integer', default: 5 }, note: { type: 'string' } },
                    required: ['qty'],
                    allOf: [{ properties: { qty: { type: 'integer', minimum: 1 } } }],
                    anyOf: [
                      {
                        type: 'object',
                        properties: { kind: { type: 'string' } },
                        required: ['kind'],
                      },
                      true,
                    ],
                  },
                },
              },
            },
          },
        },
      },
    } as const
    const cli = Cli.create('test', { description: 'test' }).command('api', {
      fetch: async (request) => Response.json(await request.json()),
      openapi: spec,
    })
    // `qty` keeps its default through the `allOf` refinement; `kind` is optional because of `true`.
    const { output } = await serve(cli, ['api', 'setStock', '--note', 'hi'])
    expect(output).toMatchInlineSnapshot(`
      "qty: 5
      note: hi
      "
    `)
  })
})

type OpenAPISpecInput = Openapi.OpenAPISpec & {
  components?:
    | (NonNullable<Openapi.OpenAPISpec['components']> & {
        parameters?: Record<string, unknown> | undefined
      })
    | undefined
}

describe('Path Item parameters', () => {
  function recordingCli(openapi: OpenAPISpecInput) {
    const calls: Request[] = []
    const cli = Cli.create('test', { description: 'test' }).command('api', {
      fetch(request) {
        calls.push(request)
        const url = new URL(request.url)
        return Response.json({
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          report: request.headers.get('x-report'),
        })
      },
      openapi,
    })
    return { calls, cli }
  }

  const reportSpec = {
    openapi: '3.1.0',
    info: { title: 'Reports', version: '1.0.0' },
    paths: {
      '/reports/{reportId}': {
        parameters: [
          { in: 'path', name: 'reportId', required: true, schema: { type: 'string' } },
          { in: 'query', name: 'period', required: true, schema: { type: 'string' } },
          { in: 'header', name: 'X-Report', schema: { type: 'string' } },
        ],
        get: {
          operationId: 'getReport',
          summary: 'Get a report',
          responses: { '200': { description: 'OK' } },
        },
      },
    },
  } as const

  test('inherits Path Item path, query, and header parameters', async () => {
    const { calls, cli } = recordingCli(reportSpec)
    const { output } = await serve(cli, [
      'api',
      'getReport',
      '42',
      '--period',
      'weekly',
      '--x-report',
      'abc',
      '--format',
      'json',
    ])
    expect(json(output)).toEqual({
      path: '/reports/42',
      query: { period: 'weekly' },
      report: 'abc',
    })
    expect(calls).toHaveLength(1)
  })

  test('rejects a missing inherited Path Item parameter before fetching', async () => {
    const { calls, cli } = recordingCli(reportSpec)
    const missingPath = await serve(cli, ['api', 'getReport'])
    expect(missingPath.exitCode).toBe(1)
    const missingQuery = await serve(cli, ['api', 'getReport', '42'])
    expect(missingQuery.exitCode).toBe(1)
    expect(calls).toHaveLength(0)
  })

  test('lets an operation parameter override a Path Item parameter with the same name and in', async () => {
    const { calls, cli } = recordingCli({
      openapi: '3.1.0',
      info: { title: 'Reports', version: '1.0.0' },
      paths: {
        '/reports/{reportId}': {
          parameters: [
            {
              in: 'path',
              name: 'reportId',
              required: true,
              description: 'Shared report id',
              schema: { type: 'string' },
            },
            {
              in: 'query',
              name: 'period',
              required: true,
              description: 'Shared period',
              schema: { type: 'string' },
            },
          ],
          get: {
            operationId: 'getReport',
            parameters: [
              {
                in: 'query',
                name: 'period',
                description: 'Override period',
                schema: { type: 'string' },
              },
            ],
            responses: { '200': { description: 'OK' } },
          },
        },
      },
    })
    const { output } = await serve(cli, ['api', 'getReport', '--help'])
    expect(output).toContain('--period')
    expect(output).toContain('Override period')
    expect(output).not.toContain('Shared period')

    const omitted = await serve(cli, ['api', 'getReport', '42', '--format', 'json'])
    expect(omitted.exitCode).toBeUndefined()
    expect(json(omitted.output)).toEqual({ path: '/reports/42', query: {}, report: null })
    expect(calls).toHaveLength(1)
  })

  test('does not treat the same name in different locations as a collision', async () => {
    const { cli } = recordingCli({
      openapi: '3.1.0',
      info: { title: 'Reports', version: '1.0.0' },
      paths: {
        '/reports/{reportId}': {
          parameters: [
            { in: 'path', name: 'reportId', required: true, schema: { type: 'string' } },
          ],
          get: {
            operationId: 'getReport',
            parameters: [{ in: 'query', name: 'reportId', schema: { type: 'string' } }],
            responses: { '200': { description: 'OK' } },
          },
        },
      },
    })
    const { output } = await serve(cli, [
      'api',
      'getReport',
      '42',
      '--reportId',
      'from-query',
      '--format',
      'json',
    ])
    expect(json(output)).toEqual({
      path: '/reports/42',
      query: { reportId: 'from-query' },
      report: null,
    })
  })

  test('resolves $ref parameters on a Path Item', async () => {
    const { calls, cli } = recordingCli({
      openapi: '3.1.0',
      info: { title: 'Reports', version: '1.0.0' },
      components: {
        parameters: {
          ReportId: {
            name: 'reportId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
          Period: {
            name: 'period',
            in: 'query',
            required: true,
            schema: { type: 'string' },
          },
        },
      },
      paths: {
        '/reports/{reportId}': {
          parameters: [
            { $ref: '#/components/parameters/ReportId' },
            { $ref: '#/components/parameters/Period' },
          ],
          get: {
            operationId: 'getReport',
            responses: { '200': { description: 'OK' } },
          },
        },
      },
    })
    const { output } = await serve(cli, [
      'api',
      'getReport',
      '42',
      '--period',
      'weekly',
      '--format',
      'json',
    ])
    expect(json(output)).toEqual({
      path: '/reports/42',
      query: { period: 'weekly' },
      report: null,
    })
    expect(calls).toHaveLength(1)
  })

  test('uses an inherited Path Item path parameter description in namespace mode', async () => {
    const commands = await Openapi.generateCommands(
      {
        openapi: '3.1.0',
        info: { title: 'Reports', version: '1.0.0' },
        paths: {
          '/reports/{reportId}': {
            parameters: [
              {
                in: 'path',
                name: 'reportId',
                required: true,
                description: 'Report ID',
                schema: { type: 'string' },
              },
            ],
            get: {
              operationId: 'getReport',
              summary: 'Get a report',
              responses: { '200': { description: 'OK' } },
            },
            delete: {
              operationId: 'deleteReport',
              summary: 'Delete a report',
              responses: { '200': { description: 'OK' } },
            },
          },
        },
      },
      app.fetch,
      { config: { mode: 'namespace' } },
    )
    const reports = commands.get('reports')!
    const reportId = '_group' in reports ? reports.commands.get('reportId') : undefined
    expect(reportId && '_group' in reportId ? reportId.description : undefined).toBe('Report ID')
  })
})

describe('cli integration', () => {
  function createCli() {
    return Cli.create('test', { description: 'test' }).command('api', {
      fetch: app.fetch,
      openapi: spec,
    })
  }

  function createSecurityHeaderCli() {
    return Cli.create('test', { description: 'test' }).command('api', {
      fetch(request) {
        return Response.json({ apiKey: request.headers.get('x-api-key') })
      },
      openapi: {
        openapi: '3.0.0',
        info: { title: 'Test API', version: '1.0.0' },
        components: {
          securitySchemes: {
            tokenAuth: {
              type: 'apiKey',
              in: 'header',
              name: 'x-api-key',
              description: 'Access token',
            },
          },
        },
        security: [{ tokenAuth: [] }],
        paths: {
          '/secret': {
            get: {
              operationId: 'getSecret',
              summary: 'Get secret',
              responses: { '200': { description: 'OK' } },
            },
          },
        },
      },
    })
  }

  function createBearerAuthCli() {
    return Cli.create('test', { description: 'test' }).command('api', {
      fetch(request) {
        return Response.json({ authorization: request.headers.get('authorization') })
      },
      openapi: {
        openapi: '3.0.0',
        info: { title: 'Test API', version: '1.0.0' },
        components: {
          securitySchemes: {
            bearerAuth: {
              type: 'http',
              scheme: 'bearer',
              description: 'Bearer credential',
            },
          },
        },
        security: [{ bearerAuth: [] }],
        paths: {
          '/secret': {
            get: {
              operationId: 'getSecret',
              summary: 'Get secret',
              responses: { '200': { description: 'OK' } },
            },
          },
        },
      },
    })
  }

  function createForwardHeadersCli(forwardHeaders?: string[] | undefined) {
    return Cli.create('test', { description: 'test' }).command('api', {
      fetch(request) {
        return Response.json({ authorization: request.headers.get('authorization') })
      },
      openapi: {
        openapi: '3.0.0',
        info: { title: 'Test API', version: '1.0.0' },
        paths: {
          '/secret': {
            get: {
              operationId: 'getSecret',
              parameters: [
                {
                  name: 'authorization',
                  in: 'header',
                  required: false,
                  schema: { type: 'string' },
                },
              ],
              responses: { '200': { description: 'OK' } },
            },
          },
        },
      },
      ...(forwardHeaders ? { openapiConfig: { forwardHeaders } } : undefined),
    })
  }

  test('GET /users via operationId', async () => {
    const { output } = await serve(createCli(), ['api', 'listUsers'])
    expect(output).toContain('Alice')
  })

  test('GET /users via namespace', async () => {
    const cli = Cli.create('test', { description: 'test' }).command('api', {
      fetch: app.fetch,
      openapi: spec,
      openapiConfig: { mode: 'namespace' },
    })
    const { output } = await serve(cli, ['api', 'users', 'get', '--limit', '5', '--format', 'json'])
    expect(json(output).limit).toMatchInlineSnapshot(`5`)
  })

  test('GET /users?limit=5 via options', async () => {
    const { output } = await serve(createCli(), [
      'api',
      'listUsers',
      '--limit',
      '5',
      '--format',
      'json',
    ])
    expect(json(output).limit).toBe(5)
  })

  test('security headers become generated command options', async () => {
    const cli = createSecurityHeaderCli()
    const { output } = await serve(cli, [
      'api',
      'getSecret',
      '--x-api-key',
      'secret',
      '--format',
      'json',
    ])

    expect(json(output).apiKey).toMatchInlineSnapshot(`"secret"`)
  })

  test('security header options appear in generated command help', async () => {
    const { output } = await serve(createSecurityHeaderCli(), ['api', 'getSecret', '--help'])

    expect(output).toMatchInlineSnapshot(`
      "test api getSecret — Get secret

      Usage: test api getSecret [options]

      Options:
        --x-api-key <string>  Access token

      Global Options:
        --filter-output <keys>              Filter output by key paths (e.g. foo,bar.baz,a[0,3])
        --format <toon|json|yaml|md|jsonl>  Output format
        --full-output                       Show full output envelope
        --help                              Show help
        --json                              Shorthand for --format json
        --llms, --llms-full                 Print LLM-readable manifest
        --schema                            Show JSON Schema for command
        --token-count                       Print token count of output (instead of output)
        --token-limit <n>                   Limit output to n tokens
        --token-offset <n>                  Skip first n tokens of output
      "
    `)
  })

  test('bearer auth becomes an authorization option', async () => {
    const { output } = await serve(createBearerAuthCli(), [
      'api',
      'getSecret',
      '--authorization',
      'Bearer secret',
      '--format',
      'json',
    ])

    expect(json(output).authorization).toMatchInlineSnapshot(`"Bearer secret"`)
  })

  test('forwardHeaders copies caller headers for HTTP routes', async () => {
    const res = await createForwardHeadersCli(['authorization']).fetch(
      new Request('http://localhost/api/getSecret', {
        headers: { authorization: 'Bearer caller' },
      }),
    )
    const body = await res.json()

    expect(body.data).toMatchInlineSnapshot(`
      {
        "authorization": "Bearer caller",
      }
    `)
  })

  test('forwardHeaders defaults to no caller header forwarding', async () => {
    const res = await createForwardHeadersCli().fetch(
      new Request('http://localhost/api/getSecret', {
        headers: { authorization: 'Bearer caller' },
      }),
    )
    const body = await res.json()

    expect(body.data).toMatchInlineSnapshot(`
      {
        "authorization": null,
      }
    `)
  })

  test('explicit header options beat forwarded caller headers', async () => {
    const res = await createForwardHeadersCli(['authorization']).fetch(
      new Request('http://localhost/api/getSecret?authorization=Bearer%20explicit', {
        headers: { authorization: 'Bearer caller' },
      }),
    )
    const body = await res.json()

    expect(body.data).toMatchInlineSnapshot(`
      {
        "authorization": "Bearer explicit",
      }
    `)
  })

  test('forwardHeaders copies caller headers for HTTP MCP calls', async () => {
    const res = await createForwardHeadersCli(['authorization']).fetch(
      new Request('http://localhost/mcp', {
        method: 'POST',
        headers: {
          accept: 'application/json, text/event-stream',
          authorization: 'Bearer caller',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'call_read_tool',
            arguments: { name: 'api_getSecret', arguments: {} },
          },
        }),
      }),
    )
    const body = await res.json()

    expect(JSON.parse(body.result.content[0].text)).toMatchInlineSnapshot(`
      {
        "authorization": "Bearer caller",
      }
    `)
  })

  test('bearer auth option appears in generated command help', async () => {
    const { output } = await serve(createBearerAuthCli(), ['api', 'getSecret', '--help'])

    expect(output).toMatchInlineSnapshot(`
      "test api getSecret — Get secret

      Usage: test api getSecret [options]

      Options:
        --authorization <string>  Bearer credential

      Global Options:
        --filter-output <keys>              Filter output by key paths (e.g. foo,bar.baz,a[0,3])
        --format <toon|json|yaml|md|jsonl>  Output format
        --full-output                       Show full output envelope
        --help                              Show help
        --json                              Shorthand for --format json
        --llms, --llms-full                 Print LLM-readable manifest
        --schema                            Show JSON Schema for command
        --token-count                       Print token count of output (instead of output)
        --token-limit <n>                   Limit output to n tokens
        --token-offset <n>                  Skip first n tokens of output
      "
    `)
  })

  test('header parameters become generated command options', async () => {
    const cli = Cli.create('test', { description: 'test' }).command('api', {
      fetch(request) {
        return Response.json({ requestId: request.headers.get('x-request-id') })
      },
      openapi: {
        openapi: '3.0.0',
        info: { title: 'Test API', version: '1.0.0' },
        paths: {
          '/secret': {
            get: {
              operationId: 'getSecret',
              summary: 'Get secret',
              parameters: [
                {
                  name: 'x-request-id',
                  in: 'header',
                  schema: { type: 'string' },
                  description: 'Request ID',
                },
              ],
              responses: { '200': { description: 'OK' } },
            },
          },
        },
      },
    })
    const { output } = await serve(cli, [
      'api',
      'getSecret',
      '--x-request-id',
      'request_test',
      '--format',
      'json',
    ])

    expect(json(output).requestId).toMatchInlineSnapshot(`"request_test"`)
  })

  test('loads OpenAPI commands from a spec URL string', async () => {
    const cli = Cli.create('test', { description: 'test' }).command('api', {
      fetch: app.fetch,
      openapi: openapiUrl(),
    })
    const { output } = await serve(cli, ['api', 'listUsers'])
    expect(output).toContain('Alice')
  })

  test('loads OpenAPI commands from a spec URL object', async () => {
    const cli = Cli.create('test', { description: 'test' }).command('api', {
      fetch: app.fetch,
      openapi: new URL(openapiUrl()),
    })
    const { output } = await serve(cli, ['api', 'listUsers'])
    expect(output).toContain('Alice')
  })

  test('generates root commands from hosted fetch and OpenAPI URLs', async () => {
    const fetch = hostedApiFetch()
    const cli = Cli.create('test', {
      description: 'test',
      fetch: Fetch.fromRequest('https://api.example.com/api'),
      openapi: 'openapi.json',
    })

    try {
      const { output } = await serve(cli, ['listUsers', '--limit', '5', '--format', 'json'])
      expect(json(output).limit).toBe(5)
    } finally {
      fetch.mockRestore()
    }
  })

  test('GET /users/:id via positional arg', async () => {
    const { output } = await serve(createCli(), ['api', 'getUser', '42'])
    expect(output).toMatchInlineSnapshot(`
      "id: 42
      name: Alice
      "
    `)
  })

  test('POST /users via createUser with body options', async () => {
    const { output } = await serve(createCli(), ['api', 'createUser', '--name', 'Bob'])
    expect(output).toMatchInlineSnapshot(`
      "created: true
      name: Bob
      "
    `)
  })

  test('DELETE /users/:id via deleteUser', async () => {
    const { output } = await serve(createCli(), ['api', 'deleteUser', '1'])
    expect(output).toMatchInlineSnapshot(`
      "deleted: true
      id: 1
      "
    `)
  })

  test('GET /health via healthCheck', async () => {
    const { output } = await serve(createCli(), ['api', 'healthCheck'])
    expect(output).toMatchInlineSnapshot(`
      "ok: true
      "
    `)
  })

  test('--help on api shows subcommands', async () => {
    const { output } = await serve(createCli(), ['api', '--help'])
    expect(output).toContain('listUsers')
    expect(output).toContain('createUser')
    expect(output).toContain('getUser')
    expect(output).toContain('deleteUser')
    expect(output).toContain('healthCheck')
  })

  test('--help on specific command shows typed args/options', async () => {
    const { output } = await serve(createCli(), ['api', 'getUser', '--help'])
    expect(output).toContain('id')
    expect(output).toContain('Get a user by ID')
  })

  test('--help on createUser shows body options', async () => {
    const { output } = await serve(createCli(), ['api', 'createUser', '--help'])
    expect(output).toContain('name')
    expect(output).toContain('Create a user')
  })

  test('--format json', async () => {
    const { output } = await serve(createCli(), ['api', 'healthCheck', '--format', 'json'])
    expect(json(output)).toEqual({ ok: true })
  })

  test('--full-output wraps in envelope', async () => {
    const { output } = await serve(createCli(), [
      'api',
      'healthCheck',
      '--full-output',
      '--format',
      'json',
    ])
    const parsed = json(output)
    expect(parsed.ok).toBe(true)
    expect(parsed.data).toEqual({ ok: true })
    expect(parsed.meta.command).toContain('api')
  })

  test('missing required path param shows validation error', async () => {
    const { exitCode } = await serve(createCli(), ['api', 'getUser'])
    expect(exitCode).toBe(1)
  })

  test('nested error envelope surfaces upstream code and message', async () => {
    const cli = Cli.create('test', { description: 'test' }).command('api', {
      fetch: () =>
        Response.json(
          { error: { code: 'thing_not_found', message: 'Thing not found' } },
          { status: 404 },
        ),
      openapi: {
        openapi: '3.1.0',
        info: { title: 'Test API', version: '1.0.0' },
        paths: {
          '/things/{id}': {
            get: {
              operationId: 'getThing',
              parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }],
              responses: { '404': { description: 'Not found' } },
            },
          },
        },
      },
    })
    const { exitCode, output } = await serve(cli, ['api', 'getThing', 'abc', '--format', 'json'])
    expect(exitCode).toBe(1)
    expect(JSON.parse(output)).toMatchInlineSnapshot(`
      {
        "code": "thing_not_found",
        "message": "Thing not found",
      }
    `)
  })
})

describe('@hono/zod-openapi integration', () => {
  function createCli() {
    return Cli.create('test', { description: 'test' }).command('api', {
      fetch: openapiApp.fetch,
      openapi: openapiSpec,
    })
  }

  test('GET /users via listUsers', async () => {
    const { output } = await serve(createCli(), ['api', 'listUsers'])
    expect(output).toContain('Alice')
  })

  test('GET /users?limit=5', async () => {
    const { output } = await serve(createCli(), [
      'api',
      'listUsers',
      '--limit',
      '5',
      '--format',
      'json',
    ])
    expect(json(output).limit).toBe(5)
  })

  test('GET /users/:id via getUser', async () => {
    const { output } = await serve(createCli(), ['api', 'getUser', '42'])
    expect(output).toMatchInlineSnapshot(`
      "id: 42
      name: Alice
      "
    `)
  })

  test('POST /users via createUser', async () => {
    const { output } = await serve(createCli(), ['api', 'createUser', '--name', 'Bob'])
    expect(output).toMatchInlineSnapshot(`
      "created: true
      name: Bob
      "
    `)
  })

  test('DELETE /users/:id via deleteUser', async () => {
    const { output } = await serve(createCli(), ['api', 'deleteUser', '1'])
    expect(output).toMatchInlineSnapshot(`
      "deleted: true
      id: 1
      "
    `)
  })

  test('GET /health via healthCheck', async () => {
    const { output } = await serve(createCli(), ['api', 'healthCheck'])
    expect(output).toMatchInlineSnapshot(`
      "ok: true
      "
    `)
  })

  test('--help shows operationId commands', async () => {
    const { output } = await serve(createCli(), ['api', '--help'])
    expect(output).toContain('listUsers')
    expect(output).toContain('getUser')
    expect(output).toContain('createUser')
    expect(output).toContain('deleteUser')
    expect(output).toContain('healthCheck')
    expect(output).toContain('updateUser')
  })

  test('--help on getUser shows path param', async () => {
    const { output } = await serve(createCli(), ['api', 'getUser', '--help'])
    expect(output).toContain('id')
  })

  test('--help on createUser shows body options', async () => {
    const { output } = await serve(createCli(), ['api', 'createUser', '--help'])
    expect(output).toContain('name')
  })

  test('--help on updateUser shows path param and body options', async () => {
    const { output } = await serve(createCli(), ['api', 'updateUser', '--help'])
    expect(output).toContain('id')
    expect(output).toContain('name')
    expect(output).toContain('Update a user')
  })

  test('--format json', async () => {
    const { output } = await serve(createCli(), ['api', 'healthCheck', '--format', 'json'])
    expect(json(output)).toEqual({ ok: true })
  })

  test('--full-output wraps in envelope', async () => {
    const { output } = await serve(createCli(), [
      'api',
      'healthCheck',
      '--full-output',
      '--format',
      'json',
    ])
    const parsed = json(output)
    expect(parsed.ok).toBe(true)
    expect(parsed.data).toEqual({ ok: true })
    expect(parsed.meta.command).toContain('api')
  })

  test('missing required path param shows validation error', async () => {
    const { exitCode } = await serve(createCli(), ['api', 'getUser'])
    expect(exitCode).toBe(1)
  })

  test('PUT /users/:id with path param + body options', async () => {
    const { output } = await serve(createCli(), ['api', 'updateUser', '1', '--name', 'Updated'])
    expect(output).toMatchInlineSnapshot(`
      "id: 1
      name: Updated
      "
    `)
  })

  test('PUT /users/:id with optional boolean body option', async () => {
    const { output } = await serve(createCli(), [
      'api',
      'updateUser',
      '1',
      '--name',
      'Updated',
      '--active',
      'true',
      '--format',
      'json',
    ])
    const parsed = json(output)
    expect(parsed.id).toBe(1)
    expect(parsed.name).toBe('Updated')
    expect(parsed.active).toBe(true)
  })

  test('query param coercion with zod-openapi generated spec', async () => {
    const { output } = await serve(createCli(), [
      'api',
      'listUsers',
      '--limit',
      '3',
      '--format',
      'json',
    ])
    expect(json(output).limit).toBe(3)
  })
})

describe('basePath', () => {
  test('fetch gateway prepends basePath to request path', async () => {
    const cli = Cli.create('test', { description: 'test' }).command('api', {
      fetch: prefixedApp.fetch,
      basePath: '/api',
    })
    const { output } = await serve(cli, ['api', 'users'])
    expect(output).toContain('Alice')
  })

  test('fetch gateway basePath with query params', async () => {
    const cli = Cli.create('test', { description: 'test' }).command('api', {
      fetch: prefixedApp.fetch,
      basePath: '/api',
    })
    const { output } = await serve(cli, ['api', 'users', '--limit', '5', '--format', 'json'])
    expect(json(output).limit).toBe(5)
  })

  test('fetch gateway basePath with POST', async () => {
    const cli = Cli.create('test', { description: 'test' }).command('api', {
      fetch: prefixedApp.fetch,
      basePath: '/api',
    })
    const { output } = await serve(cli, ['api', 'users', '-X', 'POST', '-d', '{"name":"Bob"}'])
    expect(output).toContain('Bob')
    expect(output).toContain('created')
  })

  test('openapi with basePath prepends to spec paths', async () => {
    const cli = Cli.create('test', { description: 'test' }).command('api', {
      fetch: prefixedApp.fetch,
      openapi: spec,
      basePath: '/api',
    })
    const { output } = await serve(cli, ['api', 'listUsers'])
    expect(output).toContain('Alice')
  })

  test('openapi basePath with path params', async () => {
    const cli = Cli.create('test', { description: 'test' }).command('api', {
      fetch: prefixedApp.fetch,
      openapi: spec,
      basePath: '/api',
    })
    const { output } = await serve(cli, ['api', 'getUser', '42'])
    expect(output).toMatchInlineSnapshot(`
      "id: 42
      name: Alice
      "
    `)
  })

  test('openapi basePath with body options', async () => {
    const cli = Cli.create('test', { description: 'test' }).command('api', {
      fetch: prefixedApp.fetch,
      openapi: spec,
      basePath: '/api',
    })
    const { output } = await serve(cli, ['api', 'createUser', '--name', 'Bob'])
    expect(output).toContain('created')
    expect(output).toContain('Bob')
  })

  test('openapi basePath with health check', async () => {
    const cli = Cli.create('test', { description: 'test' }).command('api', {
      fetch: prefixedApp.fetch,
      openapi: spec,
      basePath: '/api',
    })
    const { output } = await serve(cli, ['api', 'healthCheck', '--format', 'json'])
    expect(json(output)).toEqual({ ok: true })
  })
})
