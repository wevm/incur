import type {
  Document,
  OperationObject,
  ParameterObject,
  PathItemObject,
} from '@scalar/openapi-types/3.2'
import { z } from 'zod'

import * as Cli from './Cli.js'
import * as Fetch from './Fetch.js'
import { dereference } from './internal/dereference.js'
import type * as Mcp from './Mcp.js'
import * as Schema from './Schema.js'

/** A minimal OpenAPI 3.x spec shape. Accepts both hand-written specs and generated ones (e.g. from `@hono/zod-openapi`). */
export type OpenAPISpec = {
  components?:
    | {
        securitySchemes?: Record<string, SecurityScheme> | undefined
      }
    | undefined
  info?: Record<string, unknown> | undefined
  openapi?: string | undefined
  paths?: {} | undefined
  security?: readonly SecurityRequirement[] | undefined
}

/** OpenAPI document source accepted by fetch-backed CLI commands. */
export type OpenAPISource = OpenAPISpec | string | URL

/** Strategy used to name commands generated from OpenAPI operations. */
export type Mode = 'namespace' | 'operation'

/** Configuration for generating commands from an OpenAPI document. */
export type Config = {
  /** Strips `examples`, oversized `pattern` regexes, and regex-deriving date/time formats from generated schemas, shrinking MCP tool listings. Defaults to `false`. */
  compact?: boolean | undefined
  /** Header names copied from the inbound request onto upstream requests when not explicitly set. */
  forwardHeaders?: string[] | undefined
  /** Descriptions for generated command groups, keyed by space-separated command path (e.g. `{ v1: 'Version 1 API', 'v1 users': 'Manage users' }`). Overrides descriptions inferred from the document. */
  groups?: Record<string, string> | undefined
  /** Generates commands only for operations this returns `true` for, as if the document contained nothing else. Defaults to every operation. */
  include?: ((operation: IncludeOperation) => boolean) | undefined
  /** Command naming strategy. Defaults to `'operation'`. */
  mode?: Mode | undefined
  /** Generates credential options from the document's `security` requirements. Defaults to `true`. */
  security?: boolean | undefined
  /** Which versions of path-versioned operations (`/v1/users`, `/v2/users`) generate commands. `'latest'` keeps each operation's highest version and drops the version segment from namespace command names. Defaults to `'all'`. */
  versions?: 'all' | 'latest' | undefined
}

/** An OpenAPI operation passed to `Config.include`. */
export type IncludeOperation = {
  /** Lowercase HTTP method (e.g. `get`). */
  method: string
  /** The operation object from the document. */
  operation: Record<string, unknown>
  /** Path template from the document (e.g. `/users/{id}`). */
  path: string
}

/** Options for generating an OpenAPI document from an incur CLI. */
export type GenerateOptions = {
  /** API description. Defaults to the CLI description. */
  description?: string | undefined
  /** Server URLs to advertise in the generated document. */
  servers?: { url: string; description?: string | undefined }[] | undefined
  /** API title. Defaults to the CLI name. */
  title?: string | undefined
  /** API version. Defaults to `0.0.0`. */
  version?: string | undefined
}

/** HTTP methods generated for commands. */
type HttpMethod = 'delete' | 'get' | 'patch' | 'post'

/** Generates an OpenAPI 3.2 document from an incur CLI's command tree. */
export function fromCli(cli: Cli.Cli<any, any, any, any>, options: GenerateOptions = {}): Document {
  const commands = Cli.toCommands.get(cli)
  if (!commands) throw new Error('No commands registered on this CLI instance')

  const paths: NonNullable<Document['paths']> = {}
  const globals = Cli.toGlobals.get(cli)?.schema
  const root = Cli.toRootDefinition.get(cli as unknown as Cli.Root)
  if (root) addCommand(paths, [], root, globals)
  for (const [name, entry] of commands) addEntry(paths, splitCommandName(name), entry, globals)

  return {
    openapi: '3.2.0',
    info: {
      title: options.title ?? cli.name,
      version: options.version ?? '0.0.0',
      ...((options.description ?? cli.description)
        ? { description: options.description ?? cli.description }
        : undefined),
    },
    ...(options.servers ? { servers: options.servers } : undefined),
    paths,
  }
}

/** Internal operation shape after casting. */
type Operation = {
  description?: string | undefined
  operationId?: string | undefined
  parameters?: readonly Parameter[] | undefined
  requestBody?: RequestBody | undefined
  responses?: Record<string, unknown> | undefined
  security?: readonly SecurityRequirement[] | undefined
  summary?: string | undefined
}

type Parameter = {
  description?: string | undefined
  in: 'cookie' | 'header' | 'path' | 'query'
  name: string
  required?: boolean | undefined
  schema?: Record<string, unknown> | undefined
}

type RequestBody = {
  content?: Record<string, { schema?: Record<string, unknown> | undefined }> | undefined
  required?: boolean | undefined
}

type SecurityRequirement = Record<string, readonly string[]>

type SecurityScheme = {
  description?: string | undefined
  in?: 'cookie' | 'header' | 'query' | undefined
  name?: string | undefined
  scheme?: string | undefined
  type?: string | undefined
}

type HeaderParameter = Parameter & {
  optionName: string
}

/** A fetch handler. */
type FetchHandler = (req: Request) => Response | Promise<Response>

/** A generated command entry compatible with incur's internal CommandEntry. */
type GeneratedCommand = {
  args?: z.ZodObject<any> | undefined
  description?: string | undefined
  mcp?:
    | {
        annotations: Mcp.ToolAnnotations
        description?: string | undefined
      }
    | undefined
  options?: z.ZodObject<any> | undefined
  run: (context: any) => any
}

type GeneratedEntry = GeneratedCommand | GeneratedGroup

type GeneratedGroup = {
  _group: true
  description?: string | undefined
  commands: Map<string, GeneratedEntry>
  root?: GeneratedCommand | undefined
}

type CommandSegment = {
  description?: string | undefined
  name: string
}

type OperationEntry = {
  method: string
  operation: Operation
  path: string
  /** Path that names the command; differs from `path` when its version segment is dropped. */
  route: string
}

function addEntry(
  paths: NonNullable<Document['paths']>,
  segments: string[],
  entry: any,
  globals: z.ZodObject<any> | undefined,
) {
  if ('_alias' in entry) return
  if ('_fetch' in entry) return
  if ('_group' in entry) {
    if (entry.root) addCommand(paths, segments, entry.root, globals)
    for (const [name, child] of entry.commands)
      addEntry(paths, [...segments, ...splitCommandName(name)], child, globals)
    return
  }
  addCommand(paths, segments, entry, globals)
}

function splitCommandName(name: string) {
  return name.split(/\s+/).filter(Boolean)
}

function addCommand(
  paths: NonNullable<Document['paths']>,
  segments: string[],
  command: any,
  globals: z.ZodObject<any> | undefined,
) {
  // Globals are read from the same query or body as options and win over a same-named option.
  const options = globals
    ? z.object({ ...command.options?.shape, ...globals.shape })
    : command.options
  const argsSchema = command.args ? Schema.toJsonSchema(command.args) : undefined
  const optionsSchema = options ? Schema.toJsonSchema(options) : undefined
  const outputSchema = command.output ? Schema.toJsonSchema(command.output) : undefined
  const args = objectProperties(argsSchema)
  const requiredArgs = new Set(requiredProperties(argsSchema))
  const method = inferMethod(segments)
  const pathVariants = createPathVariants(segments, args, requiredArgs)

  for (const variant of pathVariants) {
    const parameters: ParameterObject[] = []
    for (const name of variant.args) {
      const schema = args[name] ?? { type: 'string' }
      parameters.push({ name, in: 'path', required: true, schema })
    }
    if (method === 'get' || method === 'delete')
      for (const [name, schema] of Object.entries(objectProperties(optionsSchema)))
        parameters.push({
          name,
          in: 'query',
          ...(requiredProperties(optionsSchema).includes(name) ? { required: true } : undefined),
          schema,
        })

    const operation: OperationObject = {
      operationId: operationId(segments, method, variant.args),
      ...(command.description ? { summary: command.description } : undefined),
      ...(parameters.length ? { parameters } : undefined),
      ...requestBody(method, optionsSchema),
      responses: responses(outputSchema),
    }

    const item = (paths[variant.path] ?? {}) as PathItemObject
    ;(item as any)[method] = operation
    paths[variant.path] = item
  }
}

function createPathVariants(
  segments: string[],
  args: Record<string, Record<string, unknown>>,
  requiredArgs: Set<string>,
) {
  const names = Object.keys(args)
  const requiredCount = names.findIndex((name) => !requiredArgs.has(name))
  const baseCount = requiredCount === -1 ? names.length : requiredCount
  const variants: { args: string[]; path: `/${string}` }[] = []
  for (let count = baseCount; count <= names.length; count++) {
    const included = names.slice(0, count)
    const suffix = included.map((name) => `{${name}}`)
    variants.push({
      args: included,
      path: `/${[...segments, ...suffix].map(encodePathSegment).join('/')}`,
    })
  }
  if (variants.length === 0)
    variants.push({ args: [], path: `/${segments.map(encodePathSegment).join('/')}` })
  return variants
}

function inferMethod(segments: string[]): HttpMethod {
  const text = segments.map(splitCamelCase).join(' ').toLowerCase()
  if (/\b(delete|remove|rm|destroy|clear)\b/.test(text)) return 'delete'
  if (/\b(update|edit|modify|set|enable|disable|rename|patch)\b/.test(text)) return 'patch'
  if (/\b(get|list|show|read|search|find|status|describe|info|health|check)\b/.test(text))
    return 'get'
  return 'post'
}

function splitCamelCase(value: string) {
  return value.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
}

function requestBody(method: HttpMethod, schema?: Record<string, unknown> | undefined) {
  if (!schema || method === 'get' || method === 'delete') return {}
  return {
    requestBody: {
      required: requiredProperties(schema).length > 0,
      content: { 'application/json': { schema } },
    },
  }
}

function responses(schema?: Record<string, unknown> | undefined) {
  return {
    '200': {
      description: 'Command completed successfully.',
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['ok', 'data', 'meta'],
            properties: {
              ok: { const: true },
              data: schema ?? {},
              meta: metaSchema(),
            },
          },
        },
      },
    },
    '400': errorResponse('Validation error.'),
    '500': errorResponse('Command failed.'),
  }
}

function errorResponse(description: string) {
  return {
    description,
    content: {
      'application/json': {
        schema: {
          type: 'object',
          required: ['ok', 'error', 'meta'],
          properties: {
            ok: { const: false },
            error: {
              type: 'object',
              required: ['code', 'message'],
              properties: {
                code: { type: 'string' },
                message: { type: 'string' },
                hint: { type: 'string' },
                retryable: { type: 'boolean' },
              },
            },
            meta: metaSchema(),
          },
        },
      },
    },
  }
}

function metaSchema() {
  return {
    type: 'object',
    required: ['command', 'duration'],
    properties: {
      command: { type: 'string' },
      duration: { type: 'string' },
    },
  }
}

function objectProperties(schema: Record<string, unknown> | undefined) {
  return (schema?.properties ?? {}) as Record<string, Record<string, unknown>>
}

function requiredProperties(schema: Record<string, unknown> | undefined) {
  return (schema?.required ?? []) as string[]
}

function operationId(segments: string[], method: HttpMethod, args: string[]) {
  const raw = [...segments, ...(args.length ? [args.join(' ')] : [])].join(' ')
  const pascal = raw.replace(/(?:^|[\s_-]+)(\w)/g, (_, char: string) => char.toUpperCase())
  return `${method}${pascal}`
}

function encodePathSegment(segment: string) {
  if (segment.startsWith('{') && segment.endsWith('}')) return segment
  return encodeURIComponent(segment)
}

/** Resolves an OpenAPI document from a JSON object or JSON URL. */
export async function resolve(
  source: OpenAPISource,
  options: resolve.Options = {},
): Promise<OpenAPISpec> {
  if (typeof source !== 'string' && !(source instanceof URL)) return source

  const response = await fetch(resolveUrl(source, options.baseUrl))
  if (!response.ok)
    throw new Error(`Failed to fetch OpenAPI spec from ${source}: ${response.status}`)
  return (await response.json()) as OpenAPISpec
}

export declare namespace resolve {
  /** Options for resolving an OpenAPI document source. */
  type Options = {
    /** Base URL used to resolve relative OpenAPI document paths. */
    baseUrl?: string | URL | undefined
  }
}

function resolveUrl(source: string | URL, baseUrl: string | URL | undefined) {
  if (source instanceof URL) return source

  try {
    return new URL(source)
  } catch {
    if (baseUrl === undefined)
      throw new Error(`Relative OpenAPI spec URL requires a fetch URL base: ${source}`)
    const base = new URL(baseUrl)
    if (!base.pathname.endsWith('/')) base.pathname = `${base.pathname}/`
    return new URL(source, base)
  }
}

/** Generates incur command entries from an OpenAPI spec. Resolves all `$ref` pointers. */
export async function generateCommands(
  spec: OpenAPISpec,
  fetch: FetchHandler,
  options: generateCommands.Options = {},
): Promise<Map<string, GeneratedEntry>> {
  // `dereference` builds a new tree and never mutates its input, so no clone is needed.
  const resolved = dereference(spec) as OpenAPISpec
  const commands = new Map<string, GeneratedEntry>()
  const paths = (resolved.paths ?? {}) as Record<string, Record<string, unknown>>
  const { config } = options
  // Filter before naming so commands read as if excluded operations were never in the document.
  const included = openapiOperations(paths).filter(
    ({ method, operation, path }) => config?.include?.({ method, operation, path }) ?? true,
  )
  const operations = config?.versions === 'latest' ? latestVersions(included) : included
  applyPathItemParameters(paths, operations)
  const namespaceInfo = getNamespaceInfo(operations)
  if (config?.compact) compactOperations(operations)

  for (const { method, operation: op, path, route } of operations) {
    const segments = commandSegments({
      method,
      mode: config?.mode ?? 'operation',
      namespaceInfo,
      operation: op,
      path,
      route,
    })
    const httpMethod = method.toUpperCase()

    const pathParams = (op.parameters ?? []).filter((p) => p.in === 'path')
    const queryParams = (op.parameters ?? []).filter((p) => p.in === 'query')
    const headerParams = headerOptions([
      ...(op.parameters ?? []).filter((p) => p.in === 'header'),
      ...(config?.security === false ? [] : securityHeaderParams(resolved, op)),
    ])

    const body = bodyFields(op.requestBody?.content?.['application/json']?.schema)
    const bodyProps = body.properties
    const bodyRequired = new Set(body.required)

    // Header options take names that query parameters and body properties leave free.
    const usedOptionNames = new Set([...queryParams.map((p) => p.name), ...Object.keys(bodyProps)])
    for (const p of headerParams) {
      p.optionName = resolveHeaderOptionName(p.optionName, usedOptionNames)
      usedOptionNames.add(p.optionName)
    }

    // Zod schemas build on first read, so a run only converts the commands it reaches.
    let schemas:
      | { args: z.ZodObject<any> | undefined; options: z.ZodObject<any> | undefined }
      | undefined
    const getSchemas = () => {
      if (schemas) return schemas
      // Build args Zod schema from path params
      let argsSchema: z.ZodObject<any> | undefined
      if (pathParams.length > 0) {
        const shape: Record<string, z.ZodType> = {}
        for (const p of pathParams) {
          let zodType = p.schema ? toZod(p.schema) : z.string()
          if (p.description) zodType = zodType.describe(p.description)
          // Path params need coercion from string argv
          shape[p.name] = coerceIfNeeded(zodType)
        }
        argsSchema = z.object(shape)
      }

      // Build options Zod schema from query params + body properties
      const optShape: Record<string, z.ZodType> = {}
      for (const p of queryParams) {
        let zodType = p.schema ? toZod(p.schema) : z.string()
        if (!p.required) zodType = zodType.optional()
        if (p.description) zodType = zodType.describe(p.description)
        optShape[p.name] = coerceIfNeeded(zodType)
      }
      for (const [key, schema] of Object.entries(bodyProps)) {
        let zodType = toZod(schema)
        if (!bodyRequired.has(key)) zodType = zodType.optional()
        optShape[key] = zodType
      }
      for (const p of headerParams) {
        let zodType = p.schema ? toZod(p.schema) : z.string()
        if (!p.required) zodType = zodType.optional()
        zodType = zodType.describe(p.description ?? `${p.name} header`)
        optShape[p.optionName] = coerceIfNeeded(zodType)
      }
      const optionsSchema = Object.keys(optShape).length > 0 ? z.object(optShape) : undefined
      schemas = { args: argsSchema, options: optionsSchema }
      return schemas
    }

    setCommand(commands, segments, {
      description: op.summary ?? op.description,
      mcp: {
        annotations: mcpAnnotations(method),
        // Help keeps the short summary; MCP tools surface the full prose.
        ...(op.summary && op.description && op.summary !== op.description
          ? { description: `${op.summary}\n\n${op.description}` }
          : undefined),
      },
      get args() {
        return getSchemas().args
      },
      get options() {
        return getSchemas().options
      },
      run: createHandler({
        basePath: options.basePath,
        fetch,
        forwardHeaders: config?.forwardHeaders,
        httpMethod,
        path,
        headerParams,
        pathParams,
        queryParams,
        bodyProps,
      }),
    })
  }

  if (config?.groups) describeGroups(commands, config.groups)
  return commands
}

function describeGroups(commands: Map<string, GeneratedEntry>, groups: Record<string, string>) {
  for (const [path, description] of Object.entries(groups)) {
    let entries = commands
    let group: GeneratedGroup | undefined
    for (const name of path.trim().split(/\s+/)) {
      const entry = entries.get(name)
      group = entry && '_group' in entry ? entry : undefined
      if (!group) break
      entries = group.commands
    }
    if (group) group.description = description
  }
}

function mcpAnnotations(method: string) {
  const readOnly = ['get', 'head', 'options', 'trace'].includes(method)
  return {
    destructiveHint: !readOnly,
    idempotentHint: readOnly || method === 'delete' || method === 'put',
    openWorldHint: true,
    readOnlyHint: readOnly,
  }
}

export declare namespace generateCommands {
  /** Options for generating incur commands from an OpenAPI spec. */
  type Options = {
    /** Base path prepended to generated request paths. */
    basePath?: string | undefined
    /** Configuration for generated OpenAPI commands. */
    config?: Config | undefined
  }
}

const openapiMethods = new Set([
  'delete',
  'get',
  'head',
  'options',
  'patch',
  'post',
  'put',
  'trace',
])

function openapiOperations(paths: Record<string, Record<string, unknown>>) {
  const operations: OperationEntry[] = []
  for (const [path, methods] of Object.entries(paths))
    for (const [method, operation] of Object.entries(methods))
      if (openapiMethods.has(method))
        operations.push({ method, operation: operation as Operation, path, route: path })
  return operations
}

/**
 * Copies Path Item parameters onto each operation. An operation parameter with the same `name`
 * and `in` replaces the Path Item parameter; the same name in a different location stays distinct.
 */
function applyPathItemParameters(
  paths: Record<string, Record<string, unknown>>,
  operations: OperationEntry[],
) {
  for (const entry of operations) {
    const shared = paths[entry.path]?.parameters
    if (!Array.isArray(shared) || shared.length === 0) continue
    entry.operation.parameters = mergeParameters(shared, entry.operation.parameters ?? [])
  }
}

/** Merges Path Item parameters with operation parameters, keyed by `name` and `in`. */
function mergeParameters(shared: readonly unknown[], own: readonly unknown[]): Parameter[] {
  const merged: Parameter[] = []
  const index = new Map<string, number>()
  const add = (value: unknown, override: boolean) => {
    if (!isParameter(value)) return
    const key = `${value.name}\0${value.in}`
    const existing = index.get(key)
    if (existing === undefined) {
      index.set(key, merged.length)
      merged.push(value)
      return
    }
    if (override) merged[existing] = value
  }
  for (const parameter of shared) add(parameter, false)
  for (const parameter of own) add(parameter, true)
  return merged
}

function isParameter(value: unknown): value is Parameter {
  if (!isSchemaObject(value)) return false
  return typeof value.name === 'string' && typeof value.in === 'string'
}

/** Leading version segment of a path: `/v2/users` has version `2`. */
const versionPattern = /^\/v(\d+)(?=\/|$)/

// Same method and path shape, ignoring parameter names, is one operation across versions.
// Unversioned paths count as version 0, so a versioned operation with the same route replaces them.
function latestVersions(operations: OperationEntry[]) {
  const latest = new Map<string, { entry: OperationEntry; version: number }>()
  for (const entry of operations) {
    const match = versionPattern.exec(entry.path)
    const version = match ? Number(match[1]) : 0
    const route = match ? entry.path.slice(match[0].length) || '/' : entry.path
    const key = `${entry.method} ${route.replace(/\{[^}]+\}/g, '{}')}`
    const existing = latest.get(key)
    if (!existing || version > existing.version)
      latest.set(key, { entry: { ...entry, route }, version })
  }
  return [...latest.values()].map(({ entry }) => entry)
}

function securityHeaderParams(spec: OpenAPISpec, operation: Operation): Parameter[] {
  const schemes = spec.components?.securitySchemes ?? {}
  const requirements = operation.security ?? spec.security ?? []
  const headers: Parameter[] = []

  for (const requirement of requirements)
    for (const name of Object.keys(requirement)) {
      const scheme = schemes[name]
      const parameter = securityHeaderParam(name, scheme)
      if (parameter) headers.push(parameter)
    }

  return headers
}

function securityHeaderParam(
  name: string,
  scheme: SecurityScheme | undefined,
): Parameter | undefined {
  if (!scheme) return undefined
  // `apiKey` is OpenAPI's generic name for a credential carried in a
  // header/query/cookie, not an incur- or Cadent-specific API key concept.
  if (scheme.type === 'apiKey' && scheme.in === 'header' && scheme.name)
    return {
      description: scheme.description ?? `${scheme.name} header`,
      in: 'header',
      name: scheme.name,
      required: false,
      schema: { type: 'string' },
    }

  if (scheme.type === 'http' && authorizationSchemes.has(scheme.scheme?.toLowerCase() ?? ''))
    return {
      description: scheme.description ?? `${name} authorization header`,
      in: 'header',
      name: 'authorization',
      required: false,
      schema: { type: 'string' },
    }

  return undefined
}

const authorizationSchemes = new Set(['basic', 'bearer'])

/** Patterns longer than this are dropped by `compact`; oversized regexes add schema bytes without helping callers. */
const compactPatternLimit = 100

/** String formats zod serializes back into oversized regex patterns. */
const dateTimeFormats = new Set(['date', 'date-time', 'duration', 'time'])

/** Rewrites operation parameter and request-body schemas with `compactSchema` in place. */
function compactOperations(operations: OperationEntry[]) {
  for (const { operation } of operations) {
    for (const parameter of operation.parameters ?? [])
      if (parameter.schema) parameter.schema = compactSchema(parameter.schema)
    const body = operation.requestBody?.content?.['application/json']
    if (body?.schema) body.schema = compactSchema(body.schema)
  }
}

/** Returns a copy stripped of `example(s)` and oversized `pattern` regexes; drops subschemas emptied by stripping. */
function compactSchema(
  schema: Record<string, unknown>,
  seen = new Map<object, Record<string, unknown>>(),
): Record<string, unknown> {
  // Dereferenced documents may share or cycle subschemas; reuse the copy.
  const cached = seen.get(schema)
  if (cached) return cached
  const out = { ...schema }
  seen.set(schema, out)

  delete out.example
  delete out.examples
  if (typeof out.pattern === 'string' && out.pattern.length > compactPatternLimit)
    delete out.pattern
  // Zod re-derives oversized ISO regexes from date/time formats when tools serialize; the description carries the shape.
  if (typeof out.format === 'string' && dateTimeFormats.has(out.format)) delete out.format

  for (const key of ['allOf', 'anyOf', 'oneOf', 'prefixItems']) {
    if (!Array.isArray(out[key])) continue
    const entries = (out[key] as Record<string, unknown>[])
      .map((entry) => compactSchema(entry, seen))
      .filter((entry) => Object.keys(entry).length > 0)
    if (entries.length > 0) out[key] = entries
    else delete out[key]
  }

  for (const key of ['additionalProperties', 'contains', 'items', 'not', 'propertyNames']) {
    const value = out[key]
    if (isSchemaObject(value)) out[key] = compactSchema(value, seen)
  }

  for (const key of ['$defs', 'patternProperties', 'properties']) {
    const value = out[key]
    if (!isSchemaObject(value)) continue
    const map: Record<string, unknown> = {}
    for (const [name, entry] of Object.entries(value))
      map[name] = isSchemaObject(entry) ? compactSchema(entry, seen) : entry
    out[key] = map
  }

  return out
}

function isSchemaObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Request-body fields and the names every valid body must include. */
type BodyFields = {
  properties: Record<string, Record<string, unknown>>
  required: string[]
}

/** Flattens a request-body schema into option fields, merging `allOf` members and `anyOf`/`oneOf` object variants. */
function bodyFields(
  schema: unknown,
  walk: { path: Set<object>; done: Map<object, BodyFields>; cuts: number } = {
    path: new Set(),
    done: new Map(),
    cuts: 0,
  },
): BodyFields {
  if (!isSchemaObject(schema)) return { properties: {}, required: [] }
  // A schema that references itself adds nothing beyond what its outer occurrence collects.
  if (walk.path.has(schema)) {
    walk.cuts++
    return { properties: {}, required: [] }
  }
  // Shared subschemas flatten once, unless a cycle cut their result short.
  const cached = walk.done.get(schema)
  if (cached) return cached
  const cuts = walk.cuts
  walk.path.add(schema)
  const members = [
    { properties: objectProperties(schema), required: requiredProperties(schema) },
    ...(Array.isArray(schema.allOf)
      ? schema.allOf.map((member: unknown) => bodyFields(member, walk))
      : []),
  ]
  for (const key of ['anyOf', 'oneOf']) {
    if (!Array.isArray(schema[key])) continue
    const variants = schema[key]
      .filter(isObjectVariant)
      .map((variant: unknown) => withoutDefaults(bodyFields(variant, walk)))
    if (variants.length === 0) continue
    // Any one variant may be sent, so a field stays required only when every variant requires it.
    members.push({
      properties: mergeProperties(variants),
      required: variants[0]!.required.filter((name) =>
        variants.every((variant) => variant.required.includes(name)),
      ),
    })
  }
  walk.path.delete(schema)
  // Every member applies at once, so fields accumulate and any member's requirement holds.
  const fields = {
    properties: mergeProperties(members),
    required: [...new Set(members.flatMap((member) => member.required))],
  }
  if (walk.cuts === cuts) walk.done.set(schema, fields)
  return fields
}

/** Drops field defaults from a union variant, which apply only when that variant is sent. */
function withoutDefaults({ properties, required }: BodyFields): BodyFields {
  return {
    properties: Object.fromEntries(
      Object.entries(properties).map(([name, field]) => {
        if (!isSchemaObject(field) || !Object.hasOwn(field, 'default')) return [name, field]
        const { default: _, ...rest } = field
        return [name, rest]
      }),
    ),
    required,
  }
}

/** Whether a union variant can be an object; others (e.g. a JSON-RPC batch array) carry no fields. */
function isObjectVariant(schema: unknown) {
  // `true` accepts any body, so it adds no fields and makes none required.
  if (schema === true) return true
  if (!isSchemaObject(schema)) return false
  const { type } = schema
  return type === undefined || type === 'object' || (Array.isArray(type) && type.includes('object'))
}

/**
 * Merges same-named fields in first-seen order. A field whose schemas differ keeps only the `type`
 * they share, along with a default its members agree on, so argv still coerces; otherwise it
 * accepts any value. The server validates it against the composed schema.
 */
function mergeProperties(fields: BodyFields[]) {
  const properties: BodyFields['properties'] = {}
  for (const name of new Set(fields.flatMap((field) => Object.keys(field.properties)))) {
    const schemas = fields.flatMap((field) =>
      Object.hasOwn(field.properties, name) ? [field.properties[name]!] : [],
    )
    const [first] = schemas
    const types = schemas.map(schemaType)
    const [type] = types
    // Union variants drop their defaults, so a default here comes from a member that always applies.
    const defaults = schemas.flatMap((schema) =>
      isSchemaObject(schema) && Object.hasOwn(schema, 'default') ? [schema.default] : [],
    )
    const [value] = defaults
    const kept =
      defaults.length > 0 && defaults.every((other) => sameSchema(other, value))
        ? { default: value }
        : {}
    properties[name] = (() => {
      // Every member agrees on the schema.
      if (schemas.every((schema) => sameSchema(schema, first))) return first!
      // The schemas differ but share a type, which argv coercion needs.
      if (type !== undefined && types.every((other) => sameSchema(other, type)))
        return { type, ...kept }
      // Nothing in common: any value passes through.
      return {}
    })()
  }
  return properties
}

/** A schema's `type`, or the JSON type of its `const` value when it declares none. */
function schemaType(schema: unknown) {
  if (!isSchemaObject(schema)) return undefined
  if (schema.type !== undefined) return schema.type
  const { const: value } = schema
  if (typeof value === 'boolean' || typeof value === 'string' || typeof value === 'number')
    return typeof value
  return undefined
}

/** Whether two schemas serialize the same. Cyclic schemas compare by identity. */
function sameSchema(a: unknown, b: unknown) {
  if (a === b) return true
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

function headerOptions(parameters: Parameter[]): HeaderParameter[] {
  const seen = new Set<string>()
  const headers: HeaderParameter[] = []

  for (const parameter of parameters) {
    const normalized = parameter.name.toLowerCase()
    if (seen.has(normalized)) continue
    seen.add(normalized)
    headers.push({ ...parameter, optionName: normalized })
  }

  return headers
}

function resolveHeaderOptionName(optionName: string, used: Set<string>) {
  if (!used.has(optionName)) return optionName

  const prefix = `header-${optionName}`
  if (!used.has(prefix)) return prefix

  for (let index = 2; ; index++) {
    const candidate = `${prefix}-${index}`
    if (!used.has(candidate)) return candidate
  }
}

function getNamespaceInfo(operations: OperationEntry[]) {
  const pathOperations = new Map<string, number>()
  const parentPaths = new Set<string>()

  for (const { route } of operations) {
    pathOperations.set(route, (pathOperations.get(route) ?? 0) + 1)

    const segments = namespaceNames(route)
    for (let i = 1; i < segments.length; i++) parentPaths.add(`/${segments.slice(0, i).join('/')}`)
  }

  return { parentPaths, pathOperations }
}

function commandSegments(options: commandSegments.Options): CommandSegment[] {
  const { method, mode, namespaceInfo, operation, path, route } = options
  if (mode === 'operation')
    return [{ name: operation.operationId ?? `${method}_${path.replace(/[/{}]/g, '_')}` }]

  const segments = namespaceSegments(route, operation)
  const needsMethod =
    segments.length === 0 ||
    namespaceInfo.parentPaths.has(namespacePath(route)) ||
    (namespaceInfo.pathOperations.get(route) ?? 0) > 1
  const describedSegments = describeNamespaceLeaf(
    segments,
    operation.summary ?? operation.description,
  )
  return [
    ...(describedSegments.length > 0 ? describedSegments : [{ name: 'root' }]),
    ...(needsMethod ? [{ name: method }] : []),
  ]
}

declare namespace commandSegments {
  type Options = {
    method: string
    mode: Mode
    namespaceInfo: {
      parentPaths: Set<string>
      pathOperations: Map<string, number>
    }
    operation: Operation
    path: string
    route: string
  }
}

function namespaceSegments(path: string, operation?: Operation | undefined): CommandSegment[] {
  return path
    .split('/')
    .map((segment) => namespaceSegment(segment, operation))
    .filter(isCommandSegment)
}

function namespaceNames(path: string) {
  return namespaceSegments(path).map((segment) => segment.name)
}

function namespacePath(path: string) {
  return `/${namespaceNames(path).join('/')}`
}

function namespaceSegment(
  segment: string,
  operation?: Operation | undefined,
): CommandSegment | undefined {
  if (!segment) return undefined
  const name = segment.startsWith('{') && segment.endsWith('}') ? segment.slice(1, -1) : segment
  const description = operation?.parameters?.find(
    (parameter) => parameter.in === 'path' && parameter.name === name,
  )?.description
  return {
    ...(description ? { description } : undefined),
    name: name.replace(/[^\w.-]+/g, '-'),
  }
}

function isCommandSegment(segment: CommandSegment | undefined): segment is CommandSegment {
  return segment !== undefined
}

function describeNamespaceLeaf(
  segments: CommandSegment[],
  description: string | undefined,
): CommandSegment[] {
  if (!description || segments.length === 0) return segments
  return segments.map((segment, index) =>
    index === segments.length - 1 && !segment.description ? { ...segment, description } : segment,
  )
}

function setCommand(
  commands: Map<string, GeneratedEntry>,
  segments: CommandSegment[],
  command: GeneratedCommand,
) {
  const [head, ...tail] = segments
  if (!head) return
  if (tail.length === 0) {
    commands.set(head.name, command)
    return
  }

  const group = getGroup(commands, head)
  setCommand(group.commands, tail, command)
}

function getGroup(commands: Map<string, GeneratedEntry>, segment: CommandSegment) {
  const existing = commands.get(segment.name)
  if (existing && '_group' in existing) {
    if (!existing.description && segment.description) existing.description = segment.description
    return existing
  }

  const group: GeneratedGroup = {
    _group: true,
    commands: new Map(),
    ...(segment.description ? { description: segment.description } : undefined),
  }
  commands.set(segment.name, group)
  return group
}

function createHandler(config: {
  basePath?: string | undefined
  bodyProps: Record<string, Record<string, unknown>>
  fetch: FetchHandler
  forwardHeaders?: string[] | undefined
  headerParams: HeaderParameter[]
  httpMethod: string
  path: string
  pathParams: Parameter[]
  queryParams: Parameter[]
}) {
  return async (context: any) => {
    const { args = {}, options = {} } = context

    // Build URL path with interpolated path params
    let urlPath = (config.basePath ?? '') + config.path
    for (const p of config.pathParams) {
      const value = args[p.name]
      if (value !== undefined) urlPath = urlPath.replace(`{${p.name}}`, String(value))
    }

    // Build query string from query params
    const query = new URLSearchParams()
    for (const p of config.queryParams) {
      const value = options[p.name]
      if (value !== undefined) query.set(p.name, String(value))
    }

    // Build body from body properties
    let body: string | undefined
    const bodyKeys = Object.keys(config.bodyProps)
    if (bodyKeys.length > 0) {
      const bodyObj: Record<string, unknown> = {}
      for (const key of bodyKeys) if (options[key] !== undefined) bodyObj[key] = options[key]
      if (Object.keys(bodyObj).length > 0) body = JSON.stringify(bodyObj)
    }

    const input: Fetch.FetchInput = {
      path: urlPath,
      method: config.httpMethod,
      headers: new Headers(),
      body,
      query,
    }

    for (const p of config.headerParams) {
      const value = options[p.optionName]
      if (value !== undefined) input.headers.set(p.name, String(value))
    }

    for (const name of config.forwardHeaders ?? []) {
      const value = context.request?.headers.get(name)
      if (!input.headers.has(name) && value !== null && value !== undefined)
        input.headers.set(name, value)
    }

    if (body && !input.headers.has('content-type'))
      input.headers.set('content-type', 'application/json')

    const request = Fetch.buildRequest(input)
    const response = await config.fetch(request)
    const output = await Fetch.parseResponse(response)

    if (!output.ok) return context.error(Fetch.parseError(output))

    return output.data
  }
}

/** Converts a JSON Schema object to a Zod schema. */
export function toZod(schema: Record<string, unknown>): z.ZodType {
  return z.fromJSONSchema(schema)
}

/** Wraps a Zod schema with coercion if the base type is number or boolean (argv is always strings). */
export function coerceIfNeeded(schema: z.ZodType): z.ZodType {
  const isOptional = schema instanceof z.ZodOptional
  const inner = isOptional ? schema.unwrap() : schema

  const coerced = (() => {
    // Direct number
    if (inner instanceof z.ZodNumber)
      return isOptional ? z.coerce.number().optional() : z.coerce.number()
    // Direct boolean
    if (inner instanceof z.ZodBoolean)
      return isOptional ? z.coerce.boolean().optional() : z.coerce.boolean()
    // Union containing number or boolean (e.g. type: ["number", "null"] from OpenAPI 3.1)
    if (inner instanceof z.ZodUnion) {
      const options = (inner as any)._zod?.def?.options as z.ZodType[] | undefined
      if (options?.some((o: z.ZodType) => o instanceof z.ZodNumber))
        return isOptional ? z.coerce.number().optional() : z.coerce.number()
      if (options?.some((o: z.ZodType) => o instanceof z.ZodBoolean))
        return isOptional ? z.coerce.boolean().optional() : z.coerce.boolean()
    }
    // No coercion needed
    return undefined
  })()

  if (!coerced) return schema
  const desc = (schema as any).description ?? (inner as any).description
  return desc ? coerced.describe(desc) : coerced
}
