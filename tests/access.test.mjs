import assert from 'node:assert/strict'
import { randomBytes, scrypt } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { promisify } from 'node:util'
import { openDatabase } from '../scripts/db.mjs'

// Use the worker source and a synthetic, memory-only build. No uploaded game or
// developer database is read. Every test uses fresh, disposable credentials.
const workerSource = await readFile(new URL('../worker/index.js', import.meta.url), 'utf8')
const origin = 'https://arcade.example'
const secret = () => randomBytes(24).toString('hex')
const game = { id: 'fixture', title: 'Private marker', cover: '/covers/fixture-a-480.webp' }
const payload = '/payload/fixture.bin'
const bytes = { [game.cover]: Buffer.from('cover marker'), [payload]: Buffer.from('payload marker') }
const scryptAsync = promisify(scrypt)

function assertGamePolicy(policy) {
  const scripts = policy.split(';').map(value => value.trim()).find(value => value.startsWith('script-src '))
  assert.match(scripts, /'wasm-unsafe-eval'/)
  assert.doesNotMatch(scripts, /'unsafe-eval'/)
  assert.match(policy, /worker-src blob:/)
}

test('WebAssembly is available inside the sandboxed game frame only', async () => {
  const page = path => readFile(new URL(path, import.meta.url), 'utf8')
  const policy = source => source.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1]
  assertGamePolicy(policy(await page('../web/stage.html')))
  assert.doesNotMatch(policy(await page('../index.html')), /unsafe-eval/)
  const player = await page('../web/app.js')
  assert.match(player, /'sandbox','allow-scripts allow-pointer-lock'/)
  assert.doesNotMatch(player, /allow-same-origin/)
})

async function fixture(t, hosted = false) {
  const release = {
    hosted, games: [game], covers: { [game.cover]: true },
    pages: { 'index.html': 'Gate', 'app.js': 'Shell', 'stage.html': 'Stage' },
    assets: hosted ? Object.fromEntries(Object.entries(bytes).map(([name, data]) => [name, data.toString('base64')])) : {}
  }
  const source = 'const release = ' + JSON.stringify(release) + ';\n' + workerSource
  const { default: worker } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))
  const DB = openDatabase(':memory:')
  t.after(() => DB.close())
  const env = {
    DB, LMC_KEY: secret(), LMC_SETUP: hosted ? undefined : secret(), ip: '192.0.2.1',
    // Use a smaller work factor only in the in-memory production adapter double.
    derive: (password, salt) => scryptAsync(password, salt, 32, { N: 2 ** 10 }),
    getAsset: async path => bytes[path]
  }
  function call(path, { cookie, body, headers = {} } = {}) {
    const post = body !== undefined
    return worker.fetch(new Request(origin + path, {
      method: post ? 'POST' : 'GET',
      headers: {
        ...(cookie && { cookie }),
        ...(post && { origin, 'X-LMC': '1', 'content-type': 'application/json' }),
        ...headers
      },
      body: post ? JSON.stringify(body) : undefined
    }), env)
  }
  const setup = (password, headers) => call('/api/setup', { body: { password, code: env.LMC_SETUP }, headers })
  const login = password => call('/api/login', { body: { password } })
  const keys = (cookie, body) => call('/api/keys', { cookie, body })
  const state = async cookie => (await call('/api/state', { cookie })).json()
  return { env, call, setup, login, keys, state }
}

function session(response) {
  assert.equal(response.status, 200)
  const value = response.headers.get('set-cookie')
  assert.match(value, /^__Host-lmc=[0-9a-f]{64};/)
  for (const flag of ['Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/']) {
    assert.ok(value.split('; ').includes(flag), 'Missing ' + flag)
  }
  assert.doesNotMatch(value, /Domain=|Max-Age=|Expires=/i)
  assert.match(response.headers.get('cache-control'), /no-store/)
  return value.split(';')[0]
}

for (const hosted of [false, true]) {
  const name = hosted ? 'Private hosted' : 'Node production'
  test(name + ' setup requires its own authorization and can only run once', async t => {
    const { env, call, setup, state } = await fixture(t, hosted)
    const password = secret()
    const headers = { 'oai-authenticated-user-id': 'private-owner' }
    assert.deepEqual(await state(), { signedIn: false, setup: hosted ? 'blocked' : 'code' })
    // A forwarded identity does not bypass the production code. In hosted
    // mode the trusted outer service must supply the signed-in identity.
    const denied = await call('/api/setup', { body: { password, code: secret() }, headers: hosted ? {} : headers })
    assert.equal(denied.status, 403)
    if (hosted) {
      assert.equal((await (await call('/api/state', { headers })).json()).setup, 'private')
    } else {
      const code = env.LMC_SETUP
      delete env.LMC_SETUP
      assert.equal((await state()).setup, 'blocked')
      assert.equal((await setup(password)).status, 403)
      env.LMC_SETUP = code
    }
    assert.equal((await setup('short', headers)).status, 400)
    const owner = session(await setup(password, headers))
    assert.deepEqual(await state(owner), { signedIn: true, owner: true, games: [game] })
    assert.equal((await setup(secret(), headers)).status, 403)
    assert.deepEqual(await state(), { signedIn: false, setup: false })
    const row = await env.DB.prepare('SELECT * FROM access_keys').first()
    assert.notEqual(row.verifier, password)
    assert.ok(!JSON.stringify(row).includes(password))
    const token = (await env.DB.prepare('SELECT token FROM sessions').first()).token
    assert.notEqual(token, owner.split('=')[1])
    for (const path of ['/', '/app.js', '/api/state', '/api/keys']) {
      const content = await (await call(path, { cookie: owner })).text()
      for (const value of [env.LMC_KEY, env.LMC_SETUP, password, row.verifier, token].filter(Boolean)) {
        assert.equal(content.includes(value), false, 'Unexpected secret in ' + path)
      }
    }
  })

  test(name + ' private assets, frame and game data always require a current session', async t => {
    const { env, call, setup, state } = await fixture(t, hosted)
    const cookie = session(await setup(secret(), { 'oai-authenticated-user-id': 'private-owner' }))
    const stage = { 'sec-fetch-dest': 'iframe' }
    const body = { id: game.id }
    const blocked = async cookie => {
      assert.equal((await state(cookie)).signedIn, false)
      for (const [path, params] of [
        ['/api/keys', {}], ['/api/session', {}], ['/api/play', { body }],
        ['/stage', { headers: stage }], [game.cover, { headers: { 'if-none-match': '"fixture-a-480.webp"' } }]
      ]) {
        const rejected = await call(path, { cookie, ...params })
        assert.equal(rejected.status, 401, path)
        assert.match(rejected.headers.get('cache-control'), /no-store/)
      }
    }
    await blocked()
    await blocked('__Host-lmc=' + 'a'.repeat(64))
    for (const path of [payload, '/games/fixture/index.html', '/fixture.html', '/.data/arcade.sqlite', '/worker/index.js']) {
      assert.equal((await call(path)).status, 404)
      assert.equal((await call(path, { cookie })).status, 404)
    }
    assert.equal((await call('/stage', { cookie })).status, 404)
    const frame = await call('/stage', { cookie, headers: stage })
    assert.equal(frame.status, 200)
    assertGamePolicy(frame.headers.get('content-security-policy'))
    assert.match(frame.headers.get('content-security-policy'), /sandbox allow-scripts/)
    assert.doesNotMatch(frame.headers.get('content-security-policy'), /allow-same-origin/)
    const thumb = await call(game.cover, { cookie })
    assert.equal(thumb.status, 200)
    assert.match(thumb.headers.get('cache-control'), /private.*must-revalidate/)
    assert.equal(await thumb.text(), bytes[game.cover].toString())
    const headers = { 'if-none-match': thumb.headers.get('etag') }
    assert.equal((await call(game.cover, { cookie, headers })).status, 304)
    assert.equal((await call('/api/play', { cookie })).status, 404)
    assert.equal((await call('/api/play', { cookie, body: { id: '../unknown' } })).status, 404)
    const response = await call('/api/play', { cookie, body })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'application/octet-stream')
    assert.match(response.headers.get('cache-control'), /no-store/)
    assert.equal(await response.text(), bytes[payload].toString())
    await env.DB.prepare('UPDATE sessions SET expires=0').run()
    await blocked(cookie)
  })
}

test('Guests cannot administer access. Disabling, rotating and removing keys invalidates all affected sessions', async t => {
  const { setup, login, keys, state, call } = await fixture(t)
  const ownerPass = secret(), guestPass = secret(), replacement = secret()
  const owner = session(await setup(ownerPass))
  const add = { action: 'add', label: 'Family', password: guestPass }
  assert.equal((await keys(owner, add)).status, 200)
  assert.equal((await keys(owner, { ...add, label: 'Another' })).status, 409)
  assert.equal((await keys(owner, { ...add, password: secret() })).status, 409)
  const entries = (await (await keys(owner)).json()).keys
  assert.equal(entries.length, 2)
  assert.deepEqual(Object.keys(entries[1]).sort(), ['active', 'id', 'label'])
  const id = entries[1].id
  const guest = session(await login(guestPass))
  const second = session(await login(guestPass))
  assert.notEqual(guest, second)
  assert.equal((await state(guest)).owner, false)
  assert.equal((await keys(guest)).status, 403)
  assert.equal((await keys(guest, { action: 'remove', id })).status, 403)
  assert.equal((await keys(owner, { action: 'disable', id: 'owner' })).status, 400)
  assert.equal((await keys(owner, { action: 'disable', id })).status, 200)
  assert.equal((await login(guestPass)).status, 401)
  assert.equal((await call('/api/session', { cookie: guest })).status, 401)
  assert.equal((await keys(owner, { action: 'enable', id })).status, 200)
  assert.equal((await state(second)).signedIn, false)
  const third = session(await login(guestPass))
  assert.equal((await keys(owner, { action: 'change', id, password: replacement })).status, 200)
  assert.equal((await state(third)).signedIn, false)
  assert.equal((await login(guestPass)).status, 401)
  const fourth = session(await login(replacement))
  assert.equal((await keys(owner, { action: 'remove', id })).status, 200)
  assert.equal((await state(fourth)).signedIn, false)
  assert.equal((await login(replacement)).status, 401)
  assert.equal((await state(owner)).owner, true)
})

test('Owner rotation requires current password, revokes every owner session and supports sign-out', async t => {
  const { call, setup, login, keys, state } = await fixture(t)
  const old = secret(), password = secret()
  const owner = session(await setup(old)), another = session(await login(old))
  const change = { action: 'change', id: 'owner', password }
  assert.equal((await keys(owner, { ...change, current: secret() })).status, 400)
  const result = await keys(owner, { ...change, current: old })
  assert.equal((await result.json()).signOut, true)
  assert.match(result.headers.get('set-cookie'), /Max-Age=0/)
  assert.equal((await state(owner)).signedIn, false)
  assert.equal((await state(another)).signedIn, false)
  assert.equal((await login(old)).status, 401)
  const cookie = session(await login(password))
  const logout = await call('/api/logout', { cookie, body: {} })
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/)
  assert.equal((await state(cookie)).signedIn, false)
})

test('Malformed, oversized and cross-origin writes fail closed. Login throttling expires and is client-specific', async t => {
  const { env, call, login, setup } = await fixture(t)
  const password = secret()
  session(await setup(password))
  for (const headers of [{ origin: 'https://outside.example' }, { 'x-lmc': '' }, { 'content-type': 'text/plain' }]) {
    const result = await call('/api/login', { headers, body: { password } })
    assert.equal(result.status, 403)
    assert.equal(result.headers.get('set-cookie'), null)
  }
  for (const body of [null, [], { password: 'a'.repeat(8193) }]) {
    assert.equal((await call('/api/login', { body })).status, 400)
  }
  for (let i = 0; i < 10; i++) assert.equal((await login(secret())).status, 401)
  const limited = await login(password)
  assert.equal(limited.status, 429)
  assert.ok(Number(limited.headers.get('retry-after')) > 0)
  const original = env.ip
  env.ip = '192.0.2.2'
  session(await login(password))
  env.ip = original
  assert.equal((await login(password)).status, 429)
  await env.DB.prepare('UPDATE attempts SET expires=0').run()
  session(await login(password))
  delete env.LMC_KEY
  assert.equal((await login(password)).status, 503)
})
