import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { VERSION, apply, countTools, isInactiveError } from '../index.js'

const ROUTE_URL = 'http://host/api/halo-mcp-connect/config'
const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))

function makeEntry(config = {}) {
  return {
    options: {
      id: 'mcp-halo',
      config: {
        serverName: 'halo',
        transport: 'streamable-http',
        url: 'https://blog.example.com/mcp',
        headers: { Authorization: 'Bearer stored-token' },
        toolCallTimeoutMs: 60000,
        failOnStartupError: false,
        ...config,
      },
    },
    fiber: { state: 2 },
  }
}

function createHost({ entry = makeEntry(), tools, manager, edit } = {}) {
  const entries = entry === undefined ? [] : [entry]
  let route
  const child = {
    effect(fn) {
      fn()
    },
    connection: {
      fetch: {
        register(value) {
          route = value
          return () => {}
        },
      },
    },
    configEditor: {
      entries: () => entries,
      edit:
        edit ??
        (async (target, change) => {
          target.options.config = change(target.options.config ?? {})
        }),
    },
    get(name) {
      if (name === 'tools') return tools
      if (name === 'pluginManager') return manager
      return undefined
    },
  }
  apply({
    inject(_deps, callback) {
      callback(child)
    },
  })
  return { route, entries, entry }
}

async function request(route, method, body) {
  const init = { method, headers: { accept: 'application/json' } }
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json'
    init.body = typeof body === 'string' ? body : JSON.stringify(body)
  }
  return route.fetch(new Request(ROUTE_URL, init))
}

async function withStubbedFetch(fn) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  try {
    return await fn(calls)
  } finally {
    globalThis.fetch = original
  }
}

const halo = (name) => ({ name })

test('VERSION is read from package.json at runtime', () => {
  assert.equal(VERSION, manifest.version)
})

test('countTools prefers tools.getAll and falls back to legacy schemas', () => {
  const list = [halo('mcp__halo__one'), halo('mcp__halo__two'), halo('mcp__other__tool')]
  assert.equal(countTools({ get: () => ({ getAll: () => list }) }), 2)
  assert.equal(countTools({ get: () => ({ schemas: () => [halo('mcp__halo__legacy')] }) }), 1)
  assert.equal(
    countTools({
      get: () => ({
        getAll: () => [halo('mcp__halo__new')],
        schemas: () => [halo('mcp__halo__a'), halo('mcp__halo__b'), halo('mcp__halo__c')],
      }),
    }),
    1,
    'getAll must win over schemas when both exist',
  )
  assert.equal(countTools({ get: () => ({}) }), 0)
  assert.equal(countTools({ get: () => undefined }), 0)
  assert.equal(countTools({ get: () => ({ getAll: () => null, schemas: () => [] }) }), 0)
  assert.equal(
    countTools({
      get: () => ({
        getAll: () => {
          throw new Error('registry unavailable')
        },
        schemas: () => [halo('mcp__halo__fallback')],
      }),
    }),
    0,
  )
})

test('isInactiveError accepts both old and new ConfigEditor wording', () => {
  assert.equal(isInactiveError(new Error('Configuration entry is no longer available')), true)
  assert.equal(isInactiveError(new Error('Configuration plugin is no longer active')), true)
  assert.equal(isInactiveError('Entry is NO LONGER AVAILABLE'), true)
  assert.equal(isInactiveError(new Error('disk full')), false)
  assert.equal(isInactiveError(undefined), false)
})

test('host registers GET/POST route and GET never returns the token', async () => {
  const host = createHost({
    tools: { getAll: () => [halo('mcp__halo__one'), halo('mcp__halo__two'), halo('other')] },
  })
  assert.equal(host.route.path, '/api/halo-mcp-connect/config')
  assert.deepEqual(host.route.methods, ['GET', 'POST'])
  assert.equal(host.route.requestBody, 'buffered')

  const response = await request(host.route, 'GET')
  const body = await response.json()
  assert.equal(response.status, 200)
  assert.equal(body.ok, true)
  assert.deepEqual(body.value, {
    entryId: 'mcp-halo',
    active: true,
    url: 'https://blog.example.com/mcp',
    serverName: 'halo',
    hasToken: true,
    toolCallTimeoutMs: 60000,
    failOnStartupError: false,
    tools: 2,
  })
  assert.equal(JSON.stringify(body).includes('stored-token'), false)
})

test('POST normalizes the URL, preflights with VERSION, and saves the config', async () => {
  const host = createHost({
    entry: makeEntry({ headers: {} }),
    tools: { getAll: () => [halo('mcp__halo__one')] },
  })

  await withStubbedFetch(async (calls) => {
    const response = await request(host.route, 'POST', {
      url: 'https://blog.example.com',
      token: 'new-secret',
      toolCallTimeoutMs: 5000,
    })
    const body = await response.json()
    assert.equal(response.status, 200)
    assert.deepEqual(body, {
      ok: true,
      value: { saved: true, url: 'https://blog.example.com/mcp', tools: 1, hasToken: true },
    })

    assert.equal(calls.length, 1)
    const [{ url, init }] = calls
    assert.equal(url, 'https://blog.example.com/mcp')
    assert.equal(init.method, 'POST')
    assert.equal(init.headers.authorization, 'Bearer new-secret')
    assert.equal(init.headers.accept, 'application/json, text/event-stream')
    const preflight = JSON.parse(init.body)
    assert.equal(preflight.method, 'initialize')
    assert.equal(preflight.jsonrpc, '2.0')
    assert.deepEqual(preflight.params.clientInfo, {
      name: 'halo-mcp-connect',
      version: VERSION,
    })
  })

  const config = host.entry.options.config
  assert.equal(config.url, 'https://blog.example.com/mcp')
  assert.equal(config.headers.Authorization, 'Bearer new-secret')
  assert.equal(config.headers.authorization, undefined)
  assert.equal(config.toolCallTimeoutMs, 5000)
  assert.equal(config.failOnStartupError, false)
})

test('POST reports unexpected save failures instead of crashing', async () => {
  const host = createHost({
    edit: async () => {
      throw new Error('disk full')
    },
  })
  await withStubbedFetch(async () => {
    const response = await request(host.route, 'POST', {
      url: 'https://blog.example.com',
      token: 'new-secret',
    })
    const body = await response.json()
    assert.equal(response.status, 400)
    assert.equal(body.ok, false)
    assert.equal(body.error.code, 'save-failed')
    assert.equal(body.error.message, 'disk full')
  })
})

test('POST rejects malformed JSON without writing', async () => {
  const host = createHost()
  const before = JSON.stringify(host.entry.options.config)
  const response = await request(host.route, 'POST', '{not json')
  const body = await response.json()
  assert.equal(response.status, 400)
  assert.equal(body.ok, false)
  assert.equal(body.error.code, 'invalid-input')
  assert.equal(JSON.stringify(host.entry.options.config), before)
})

async function exerciseRecovery(message) {
  const entry = makeEntry()
  let edits = 0
  const managerCalls = []
  const host = createHost({
    entry,
    tools: { getAll: () => [halo('mcp__halo__one')] },
    manager: {
      listPlugins: async () => [{ patchId: 'mcp-halo', entryId: 'entry-1' }],
      setPluginEnabled: async (entryId, enabled) => {
        managerCalls.push([entryId, enabled])
        if (enabled) entry.fiber.state = 2
      },
    },
    edit: async (target, change) => {
      edits += 1
      if (edits === 1) throw new Error(message)
      target.options.config = change(target.options.config)
    },
  })

  await withStubbedFetch(async () => {
    const response = await request(host.route, 'POST', {
      url: 'https://blog.example.com',
      token: 'recovered-secret',
    })
    const body = await response.json()
    assert.equal(response.status, 200)
    assert.equal(body.ok, true)
    assert.equal(body.value.saved, true)
    assert.equal(body.value.hasToken, true)
  })

  assert.equal(edits, 2)
  assert.deepEqual(
    managerCalls,
    [
      ['entry-1', false],
      ['entry-1', true],
    ],
    'failed entry must be disabled then re-enabled before retrying edit',
  )
  assert.equal(entry.options.config.headers.Authorization, 'Bearer recovered-secret')
}

test('save revives the entry on the new "no longer available" wording', async () => {
  await exerciseRecovery('Configuration entry is no longer available')
})

test('save revives the entry on the legacy "no longer active" wording', async () => {
  await exerciseRecovery('Configuration plugin is no longer active')
})

test('client registers locale dictionaries and the bundle config slot', async () => {
  const previousWindow = globalThis.window
  let registration
  globalThis.window = {
    __ModuleLoader__: {
      load(value) {
        registration = value
      },
    },
  }
  try {
    await import('../client.js')
  } finally {
    globalThis.window = previousWindow
  }

  assert.ok(registration, 'client.js must call window.__ModuleLoader__.load')
  assert.equal(registration.id, 'halo-mcp-connect')

  const React = {
    useCallback: (fn) => fn,
    useEffect: () => {},
    useState: (value) => [value, () => {}],
    createElement: (...args) => args,
  }
  const clientModule = registration.factory((id) => {
    assert.equal(id, 'react')
    return React
  })
  assert.deepEqual(clientModule.inject, ['slots', 'locale'])

  const events = []
  clientModule.apply({
    effect(fn, label) {
      events.push(['effect', label])
      fn()
    },
    locale: {
      register(namespace, dictionaries) {
        events.push(['locale', namespace, Object.keys(dictionaries).sort()])
        return () => {}
      },
    },
    slots: {
      inject(name, callback) {
        events.push(['inject', name])
        return callback()
      },
      register(options, component) {
        events.push(['slot', options, typeof component])
        return () => {}
      },
    },
  })

  assert.deepEqual(events, [
    ['effect', 'halo-mcp-connect: dictionaries'],
    ['locale', 'halo-mcp-connect', ['en', 'zh']],
    ['inject', 'plugins.bundle.config'],
    [
      'slot',
      { name: 'plugins.bundle.config', key: 'halo-mcp-connect', locale: 'halo-mcp-connect' },
      'function',
    ],
  ])
})

test('client writes configuration with POST, never PUT', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(source, /method:\s*'POST'/)
  assert.doesNotMatch(source, /method:\s*'PUT'/)
})
