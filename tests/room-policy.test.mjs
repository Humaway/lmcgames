import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { gzipSync } from 'node:zlib'
import { issue, signIn, pack, header, openPreview, updateKey } from '../web/library.js'

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8')
const stage = await read('web/stage.html')
const script = stage.match(/<script>([\s\S]*?)<\/script>/)[1]
const peers = ['https://0.peerjs.com', 'wss://0.peerjs.com']
const trackers = ['wss://tracker.openwebtorrent.com', 'wss://tracker.webtorrent.dev']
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
    ArrayBuffer, Blob, DecompressionStream, Response, URLSearchParams,
    addEventListener(type, fn) { if (type === 'message') receive = fn },
    removeEventListener() {},
    document: {
      createElement: tag => ({ tag }),
      head: { append: meta => events.push([meta.tag, meta.httpEquiv, meta.content]) },
      open() {}, write: source => events.push(source), close() {}
    }
  })
  const data = Uint8Array.from(gzipSync('test game')).buffer
  const initial = events.slice()
  await receive({ source: parent, origin: 'https://other.example', data })
  await receive({ source: {}, origin: location.origin, data })
  assert.deepEqual(events, initial)
  await receive({ source: parent, origin: location.origin, data })
  return events
}

test('published games can use PeerJS, rooms and WebTorrent trackers while previews stay restricted', async () => {
  const ceiling = stage.match(/connect-src ([^;]+)/)[1].split(' ')
  assert.deepEqual(ceiling, ['blob:', 'data:', ...peers, ...rooms, ...trackers])
  for (const url of ['?v=13&mode=library', '?v=12&mode=library', '?v=11#rooms']) {
    assert.deepEqual(await loadFrame(url), ['player-ready', 'test game'])
  }
  for (const url of ['?v=13', '?v=12', '?mode=unknown', '?v=11', '']) {
    assert.deepEqual(await loadFrame(url), [
      ['meta', 'Content-Security-Policy', 'connect-src blob: data: ' + peers.join(' ')], 'player-ready', 'test game'
    ])
  }
  const gate = await read('index.html')
  assert.match(gate, /connect-src 'self' blob:;/)
  assert.doesNotMatch(gate, /wss:/)
})

async function launchFrame(game, { adapter = true, preview = false } = {}) {
  const app = await read('web/app.js')
  const play = app.slice(app.indexOf('async function play('), app.indexOf('player.onclose='))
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
  await launch(game, preview ? new Blob(['preview']) : null)
  return iframe
}

test('fresh uploads and replacement versions launch with identical multiplayer permissions', async () => {
  assert.match(stage, /form-action 'none'/)
  const { publicKey, privateCode } = await issue()
  const directory = { members: [{ id: 'owner', publicKey, active: true, label: 'Owner' }] }
  const owner = await signIn(directory, privateCode)
  const guest = await signIn(directory, await updateKey(owner, { action: 'add', label: 'Guest' }))
  const packages = new Map()
  for (const title of ['First game', 'First game', 'Different game']) {
    const name = crypto.randomUUID() + '.lmc'
    packages.set(name, await pack(owner, { title }, new Uint8Array(1), gzipSync('game ' + name)))
  }
  const adapter = await read('web/static.js')
  const catalogue = adapter.slice(adapter.indexOf('async function readCard('), adapter.indexOf('function check()'))
  for (const session of [owner, guest]) {
    const localGames = []
    const load = runInNewContext(catalogue + '\nloadLibrary', {
      localGames, session, files: new Map(), URL, Blob, header, openPreview,
      json: async () => [...packages.keys()],
      part: async url => packages.get(url.slice('./games/'.length))
    })
    await load(session)
    assert.equal(localGames.length, 3)
    for (const game of localGames) {
      URL.revokeObjectURL(game.cover)
      const frame = await launchFrame(game)
      assert.deepEqual([...frame.sandbox], ['allow-scripts', 'allow-pointer-lock', 'allow-forms'])
      assert.equal(frame.src, './web/stage.html?v=13&mode=library')
      assert.deepEqual(await loadFrame(new URL(frame.src, 'https://arcade.example').search), ['player-ready', 'test game'])
    }
  }
})

test('local previews and the separate server keep their sandbox defaults', async () => {
  for (const options of [{ preview: true }, { adapter: false }]) {
    const frame = await launchFrame({ title: 'Test' }, options)
    assert.deepEqual([...frame.sandbox], ['allow-scripts', 'allow-pointer-lock'])
    assert.equal(frame.src, options.preview ? './web/stage.html?v=13' : '/stage')
  }
})
