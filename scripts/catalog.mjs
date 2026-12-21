import { createHash } from 'node:crypto'
import { lstat, readFile, readdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, extname, resolve } from 'node:path'

const sharp = createRequire(import.meta.url)('sharp')
const MiB = 1024 ** 2
const hash = data => createHash('sha256').update(data).digest('hex').slice(0, 16)
const formats = ['webp', 'jpg', 'jpeg', 'png']

// Directory entries are the only way to discover source files. Never treat a URL
// in HTML or metadata as a network request, or follow a link outside a game.
async function list(dir) {
  const entries = new Map()
  for (const file of await readdir(dir, { withFileTypes: true })) {
    if (file.name.startsWith('.') || file.isSymbolicLink()) continue
    const key = file.name.toLowerCase()
    if (entries.has(key)) throw new Error(`Two files differ only by case: ${file.name}`)
    entries.set(key, file)
  }
  return entries
}

async function readLimited(dir, file, limit) {
  const path = join(dir, file.name)
  const stat = await lstat(path)
  if (!stat.isFile() || stat.size > limit)
    throw new Error(`${file.name} must be a regular file up to ${limit / 1024} KiB`)
  return readFile(path)
}

function gameId(name) {
  const id = name.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  if (!id) return 'game-' + hash(name)
  return id.length <= 72 ? id : id.slice(0, 55) + '-' + hash(name)
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', copy: '©' }
function decode(text) {
  return text.replace(/&(#[0-9]{1,7}|#x[0-9a-f]{1,6}|[a-z]{2,8});/gi, (raw, entity) => {
    const key = entity.toLowerCase()
    if (!key.startsWith('#')) return Object.hasOwn(entities, key) ? entities[key] : raw
    const cp = key[1] === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1))
    return cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '�'
  })
}

// Only inspect the head, with bounded input. No game scripts run in the build.
function headData(bytes) {
  const html = bytes.subarray(0, 4 * MiB).toString('utf8')
  const tag = /<!--|<\/?(head|body|style|script|title|meta)\b/gi
  const metadata = Object.create(null)
  let match
  while ((match = tag.exec(html))) {
    if (match[0] === '<!--') {
      const end = html.indexOf('-->', tag.lastIndex)
      if (end === -1) break
      tag.lastIndex = end + 3
      continue
    }
    const type = match[1].toLowerCase()
    if (type === 'body' || match[0].toLowerCase() === '</head') break
    const start = tag.lastIndex
    let quote = '', end = start
    for (; end < html.length; end++) {
      const c = html[end]
      if (quote) { if (c === quote) quote = '' }
      else if (c === '"' || c === "'") quote = c
      else if (c === '>') break
    }
    if (end === html.length) break
    tag.lastIndex = end + 1
    if (type === 'title' || type === 'script' || type === 'style') {
      const closing = new RegExp('</' + type + '\\s*>', 'ig')
      closing.lastIndex = tag.lastIndex
      const found = closing.exec(html)
      if (!found) break
      if (type === 'title') metadata.title ||= decode(html.slice(tag.lastIndex, found.index))
      tag.lastIndex = closing.lastIndex
    } else if (type === 'meta') {
      const attrs = Object.create(null)
      const attr = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gy
      const raw = html.slice(start, end)
      let i = 0
      while (i < raw.length) {
        if (/\s/.test(raw[i])) { i++; continue }
        attr.lastIndex = i
        const part = attr.exec(raw)
        if (!part) break
        attrs[part[1].toLowerCase()] = decode(part[2] ?? part[3] ?? part[4])
        i = attr.lastIndex
      }
      const key = (attrs.name || attrs.property || '').toLowerCase()
      if (key && attrs.content) metadata[key] ||= attrs.content
    }
  }
  return metadata
}

function label(max, ...values) {
  for (const value of values) {
    if (typeof value !== 'string') continue
    const text = value.replace(/[<>\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ').replace(/\s+/g, ' ').trim()
    if (text) return Array.from(text.slice(0, max * 2)).slice(0, max).join('')
  }
  return ''
}

async function sidecar(dir, file) {
  if (!file) return {}
  const data = JSON.parse((await readLimited(dir, file, 64 * 1024)).toString('utf8').replace(/^\uFEFF/, ''))
  if (!data || Array.isArray(data) || typeof data !== 'object') throw new Error('Expected a JSON object')
  for (const key of ['title', 'genre', 'description', 'thumbnail', 'featured']) {
    if (Object.hasOwn(data, key) && typeof data[key] !== (key === 'featured' ? 'boolean' : 'string'))
      throw new Error(`Invalid value for ${key} in ${file.name}`)
  }
  return data
}

async function namedCover(dir, files, name) {
  if (name.length > 1024) return
  let local
  try { local = decodeURIComponent(name.split(/[?#]/)[0]) } catch { return }
  if (/[\\:\x00-\x1f]/.test(local) || local.startsWith('/')) return
  const parts = local.toLowerCase().split('/').filter(part => part !== '.')
  if (!parts.length || parts.length > 12 || parts.some(part => !part || part.startsWith('.'))) return
  const filename = parts.pop()
  if (!formats.includes(extname(filename).slice(1))) return
  for (const part of parts) {
    const next = files.get(part)
    if (!next?.isDirectory()) return
    dir = join(dir, next.name)
    files = await list(dir)
  }
  const image = files.get(filename)
  if (image?.isFile()) return readLimited(dir, image, 12 * MiB)
}

async function coverSource(dir, files, explicit, defaults, hint) {
  if (explicit) {
    const bytes = await namedCover(dir, files, explicit)
    if (!bytes) throw new Error('thumbnail must name an existing PNG, JPEG or WebP inside the game directory')
    return bytes
  }
  for (const stem of defaults) {
    for (const format of formats) {
      const file = files.get(stem.toLowerCase() + '.' + format)
      if (file?.isFile()) return readLimited(dir, file, 12 * MiB)
    }
  }
  if (!hint) return
  const embedded = /^data:image\/(?:png|jpe?g|webp);base64,([A-Za-z0-9+/\r\n]+=*)$/i.exec(hint)
  if (embedded) return Buffer.from(embedded[1], 'base64')
  return namedCover(dir, files, hint)
}

// An original pixel-art night landscape for games that ship without a cover.
// Only numeric values and fixed colours enter the SVG.
function landscape(id) {
  let seed = parseInt(hash(id).slice(0, 8), 16)
  const rand = n => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 4294967296) * n)
  }
  const [sky, glow, sun, ridge, hill] = [
    ['#211557', '#ce58ae', '#ffce83', '#6948a5', '#312359'],
    ['#121c55', '#178fc1', '#76ffe1', '#145486', '#0c3153'],
    ['#2a1953', '#ff8366', '#ffe49a', '#9c4b84', '#442555'],
    ['#201562', '#467fe4', '#ffa9ea', '#5544a9', '#221f6b']
  ][rand(4)]
  const x = 50 + rand(68)
  const rect = (x, y, w, h, fill) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>`
  let svg = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90" shape-rendering="crispEdges">' +
    `<defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="${sky}"/><stop offset="1" stop-color="${glow}"/></linearGradient></defs>` +
    rect(0, 0, 160, 70, 'url(#g)')
  for (let n = 0; n < 52; n++) {
    const sx = rand(160), sy = rand(48)
    if (n < 5) svg += rect(sx - 1, sy, 3, 1, sun) + rect(sx, sy - 1, 1, 3, sun)
    else svg += rect(sx, sy, 1, 1, n % 2 ? sun : '#c9ddff')
  }
  for (let y = -17; y <= 17; y++) {
    const w = Math.round(Math.sqrt(17 ** 2 - y ** 2))
    if (y < 5 || y % 4) svg += rect(x - w, 35 + y, w * 2, 1, sun)
  }
  for (const [base, colour] of [[52, ridge], [63, hill], [76, '#100f2d']]) {
    let offset = 0
    const phase = rand(30)
    for (let i = 0; i < 160; i++) {
      offset = Math.max(-6, Math.min(6, offset + rand(3) - 1))
      const top = Math.floor(base - Math.abs(i - x) / 9 + 5 * Math.sin((phase + i) / 10) + offset)
      svg += rect(i, top, 1, 90 - top, colour)
    }
  }
  for (let n = 0; n < 12; n++) {
    const tx = n < 6 ? rand(32) : 128 + rand(32), ty = 35 + rand(24)
    svg += rect(tx - 1, ty, 2, 90 - ty, '#100f2d')
    for (let k = 0; k < 22; k++) {
      const w = Math.floor(k / 3) + (k % 6) / 2
      svg += rect(tx - w, ty + k, 2 * w, 1, '#100f2d')
    }
  }
  return sharp(Buffer.from(svg + '</svg>')).resize(960, 540, { kernel: 'nearest' }).png().toBuffer()
}

async function covers(files, id, source) {
  // Reject active formats (including SVG in disguise) before handing user bytes to sharp.
  if (source && !(source.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
    source.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) ||
    (source.toString('ascii', 0, 4) === 'RIFF' && source.toString('ascii', 8, 12) === 'WEBP')))
    throw new Error('Invalid cover image. Use a PNG, JPEG or WebP file.')
  const input = source || await landscape(id)
  const image = sharp(input, { limitInputPixels: 36_000_000, failOn: 'error' }).rotate()
  const result = []
  for (const width of [480, 960]) {
    const buf = await image.clone().resize(width, width * 9 / 16, { fit: 'cover' })
      .flatten({ background: '#11152b' }).webp({ quality: 83, effort: 5 }).toBuffer()
    const url = `/covers/${id}-${hash(buf)}-${width}.webp`
    files.set(url, buf)
    result.push(url)
  }
  return result
}

export async function buildCatalog(gamesDir) {
  const root = resolve(gamesDir)
  if (!(await lstat(root)).isDirectory()) throw new Error('The games path must be a directory, not a symlink')
  const entries = await list(root)
  const games = [], files = new Map()
  for (const file of entries.values()) {
    const folder = file.isDirectory()
    if (!folder && (!file.isFile() || !/\.html?$/i.test(file.name))) continue
    try {
      const dir = folder ? join(root, file.name) : root
      const local = folder ? await list(dir) : entries
      const index = folder ? local.get('index.html') : file
      if (!index?.isFile()) continue
      const stem = folder ? file.name : file.name.slice(0, -extname(file.name).length)
      const id = gameId(stem)
      const payload = '/payload/' + id + '.bin'
      if (files.has(payload)) throw new Error(`Duplicate game ID "${id}". Rename one game and its sidecar files.`)
      const html = await readLimited(dir, index, 24 * MiB)
      if (!html.length) throw new Error('The HTML file is empty')
      const meta = headData(html)
      const info = await sidecar(dir, local.get(folder ? 'game.json' : stem.toLowerCase() + '.json'))
      const title = label(120, info.title, meta.title, meta['og:title'], stem.replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()), id)
      const description = label(500, info.description, meta.description, meta['og:description'])
      const genre = label(48, info.genre, meta.genre, 'Other')
      const source = await coverSource(dir, local, info.thumbnail, folder ? ['thumbnail', 'cover'] : [stem], meta['og:image'])
      const [cover, large] = await covers(files, id, source)
      games.push({ id, title, description, genre, cover, large, featured: info.featured === true })
      files.set(payload, html)
    } catch (error) {
      throw new Error(`Cannot import ${file.name}: ${error.message}`, { cause: error })
    }
  }
  games.sort((a, b) => Number(b.featured) - Number(a.featured) || a.title.localeCompare(b.title, 'en') || a.id.localeCompare(b.id, 'en'))
  return { games, files }
}
