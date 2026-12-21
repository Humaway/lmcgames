import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, mkdir, rm, writeFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildCatalog } from '../scripts/catalog.mjs'

const sharp = createRequire(import.meta.url)('sharp')
const png = background => sharp({ create: { width: 96, height: 54, channels: 3, background } }).png().toBuffer()

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'lmc-games-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('discovers standalone HTML, reads the head and returns only optimised images and exact game bytes', async t => {
  const root = await fixture(t)
  const html = `<!doctype html><html><head>
    <!-- <title>Ignore</title> --><script>const s = '<title>no</title>'</script>
    <TITLE>  Ice &amp; Fire &#x1F525;  </title>
    <META content='Jump &#39;n&#39; slide' NAME="description">
    <meta name=genre content=Action>
    </head><body><meta name="description" content="Ignore"></body></html>`
  await writeFile(join(root, 'IcÉ & Fire.HTML'), html)
  await writeFile(join(root, 'icé & fire.PNG'), await png('red'))
  await writeFile(join(root, 'private.txt'), 'never shipped')
  const { games, files } = await buildCatalog(root)
  assert.equal(games.length, 1)
  const [g] = games
  assert.equal(g.id, 'ice-fire')
  assert.equal(g.title, 'Ice & Fire 🔥')
  assert.equal(g.description, "Jump 'n' slide")
  assert.equal(g.genre, 'Action')
  assert.equal(g.featured, false)
  assert.equal(files.size, 3)
  assert.equal(files.get('/payload/ice-fire.bin').toString(), html)
  for (const [url, width] of [[g.cover, 480], [g.large, 960]]) {
    assert.match(url, /^\/covers\/ice-fire-[a-f0-9]{16}-(480|960)\.webp$/)
    const image = sharp(files.get(url))
    const meta = await image.metadata()
    assert.equal(meta.format, 'webp')
    assert.equal(meta.width, width)
    assert.equal(meta.height, width * 9 / 16)
    assert.ok((await image.stats()).channels[0].mean > 240)
  }
  await writeFile(join(root, 'icé & fire.PNG'), await png('blue'))
  const next = await buildCatalog(root)
  assert.notEqual(next.games[0].cover, g.cover)
})

test('folder and sidecar metadata override HTML, featured games sort first, and local og:image works', async t => {
  const root = await fixture(t)
  const game = join(root, 'Zeta')
  await mkdir(join(game, 'art'), { recursive: true })
  await writeFile(join(game, 'index.html'), '<title>Unpublished</title>')
  await writeFile(join(game, 'game.json'), JSON.stringify({ title: 'Zeta!', description: 'Save stars.', genre: 'Arcade', thumbnail: 'art/top.png', featured: true }))
  await writeFile(join(game, 'art', 'top.png'), await png('lime'))
  await writeFile(join(game, 'cover.png'), await png('red'))
  await writeFile(join(root, 'Alpha.html'), '<meta content="./picture%20file.png?v=2" property="og:image">')
  await writeFile(join(root, 'Alpha.json'), JSON.stringify({ title: 'Alpha!', description: 'Go!' }))
  await writeFile(join(root, 'picture file.png'), await png('lime'))
  const { games, files } = await buildCatalog(root)
  assert.deepEqual(games.map(g => g.title), ['Zeta!', 'Alpha!'])
  assert.deepEqual(games.map(g => g.description), ['Save stars.', 'Go!'])
  assert.equal(games[0].genre, 'Arcade')
  assert.equal(games[0].featured, true)
  assert.deepEqual(files.get(games[0].cover), files.get(games[1].cover))
  assert.ok((await sharp(files.get(games[0].cover)).stats()).channels[1].mean > 240)
})

test('standalone embedded covers work, remote hints are ignored, and fallback graphics are deterministic', async t => {
  const root = await fixture(t)
  const embedded = (await png('blue')).toString('base64')
  await writeFile(join(root, 'sleepy_wombat.html'), '<meta property="og:image" content="https://invalid.example/never-request.png">')
  await writeFile(join(root, '🚀.html'), `<meta property="og:image" content="data:image/png;base64,${embedded}">`)
  const first = await buildCatalog(root)
  const sample = first.games.find(g => g.title === 'Sleepy Wombat')
  const other = first.games.find(g => g.title === '🚀')
  assert.ok((await sharp(first.files.get(other.cover)).stats()).channels[2].mean > 240)
  assert.ok((await sharp(first.files.get(sample.cover)).stats()).channels[1].stdev > 10)
  await writeFile(join(root, 'sleepy_wombat.html'), '<body>no metadata</body>')
  const second = await buildCatalog(root)
  assert.deepEqual(first.games, second.games)
})

test('fails closed on ID collisions, bad sidecars, path traversal and disguised SVG', async t => {
  const root = await fixture(t)
  const game = join(root, 'Car race')
  await mkdir(game)
  await writeFile(join(game, 'index.html'), '<title>Racing</title>')
  await writeFile(join(root, 'car-race.html'), 'duplicate')
  await assert.rejects(buildCatalog(root), /Duplicate game ID/)
  await rm(join(root, 'car-race.html'))
  const info = join(game, 'game.json')
  await writeFile(info, '{"featured":"yes"}')
  await assert.rejects(buildCatalog(root), /Invalid value for featured/)
  await writeFile(join(root, 'secrets.png'), await png('red'))
  await writeFile(info, '{"thumbnail":"%2e%2e/secrets.png"}')
  await assert.rejects(buildCatalog(root), /thumbnail must/)
  await writeFile(info, '{}')
  await writeFile(join(game, 'thumbnail.png'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
  await assert.rejects(buildCatalog(root), /Invalid cover/)
})

test('a directory symlink cannot import an outside game', async t => {
  const root = await fixture(t)
  const external = await fixture(t)
  await writeFile(join(external, 'index.html'), '<title>Outside</title>')
  try { await symlink(external, join(root, 'link'), 'junction') }
  catch (err) { if (err.code === 'EPERM') return t.skip('Creating links is disabled on this machine'); throw err }
  assert.deepEqual((await buildCatalog(root)).games, [])
})
