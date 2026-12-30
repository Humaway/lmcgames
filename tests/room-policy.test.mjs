import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { gzipSync } from 'node:zlib'

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8')
const stage = await read('web/stage.html')
const script = stage.match(/<script>([\s\S]*?)<\/script>/)[1]
const peers = ['https://0.peerjs.com', 'wss://0.peerjs.com']
const rooms = [
  'wss://relay.ditto.pub', 'wss://relay.primal.net', 'wss://relay.snort.social',
  'wss://relay.nostr.net', 'wss://relay.nostrcheck.me', 'wss://nos.lol',
  'wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'
]

// Exercise the actual frame entry point with a synthetic compressed page.
// Capture the extra policy in effect when the first game byte is written.
async function loadFrame(suffix) {
  const location = new URL('https://arcade.example/web/stage.html' + suffix)
  const events = []
  const parent = { postMessage: value => events.push(value) }
  let receive
  runInNewContext(script, {
    location, parent, self: { origin: 'null' }, window: { focus() {} },
    ArrayBuffer, Blob, DecompressionStream, Response, crypto,
    addEventListener(type, fn) { if (type === 'message') receive = fn },
    removeEventListener() {},
    document: {
      createElement: tag => ({ tag }),
      head: { append: meta => events.push([meta.tag, meta.httpEquiv, meta.content]) },
      open() {}, write: source => events.push(source), close() {}
    }
  })
  const data = Uint8Array.from(gzipSync('test game')).buffer
  await receive({ source: parent, origin: 'https://other.example', data })
  await receive({ source: {}, origin: location.origin, data })
  assert.deepEqual(events, ['player-ready'])
  await receive({ source: parent, origin: location.origin, data })
  return events
}

test('only the designated player can use room discovery and the two MQTT endpoints', async () => {
  const ceiling = stage.match(/connect-src ([^;]+)/)[1].split(' ')
  assert.deepEqual(ceiling, ['blob:', 'data:', ...peers, ...rooms])
  for (const [url, servers] of [
    ['?v=11#rooms', rooms], ['?v=11', peers], ['?v=11#other', peers],
    ['?v=9', peers], ['', peers]
  ]) {
    assert.deepEqual(await loadFrame(url), [
      'player-ready', ['meta', 'Content-Security-Policy', 'connect-src blob: data: ' + servers.join(' ')], 'test game'
    ])
  }
  const gate = await read('index.html')
  assert.match(gate, /connect-src 'self' blob:;/)
  assert.doesNotMatch(gate, /wss:/)
})

test('only the room package gets local form events, with all form destinations blocked', async () => {
  assert.match(stage, /form-action 'none'/)
  const app = await read('web/app.js')
  const play = app.slice(app.indexOf('async function play('), app.indexOf('player.onclose='))
  for (const [adapter, approved, preview, enabled] of [
    [true, true, false, true], [true, false, false, false],
    [true, true, true, false], [false, true, false, false]
  ]) {
    const sandbox = new Set()
    const iframe = {
      sandbox, setAttribute(name, value) {
        if (name === 'sandbox') value.split(' ').forEach(flag => sandbox.add(flag))
      }
    }
    const launch = runInNewContext(play + '\nplay', {
      window: { arcadeAdapter: adapter }, document: { createElement: () => iframe },
      player: { setAttribute() {}, showModal() {} }, gameRun: 0,
      stopGame() {}, fillScreen() {}, message() {}, launch() {}, setTimeout() {},
      $: () => ({ append() {} }), Response, CompressionStream, api: async () => new ArrayBuffer(0)
    })
    await launch({ title: 'Test', roomRelays: approved }, preview ? new Blob(['preview']) : null)
    assert.equal(iframe.src.endsWith('#rooms'), enabled)
    assert.deepEqual([...sandbox], ['allow-scripts', 'allow-pointer-lock', ...(enabled ? ['allow-forms'] : [])])
  }
})
