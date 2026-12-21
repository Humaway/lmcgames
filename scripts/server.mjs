import { randomBytes, scrypt } from 'node:crypto'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { isIP } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import worker from '../dist/server/index.js'
import { openDatabase } from './db.mjs'

process.umask(0o077)
const local = process.argv.includes('--local')
const render = !local && process.env.RENDER === 'true'
const port = Number(process.env.PORT || (local ? 4173 : 3000))
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid PORT')
const rawOrigin = local ? 'http://127.0.0.1:' + port : process.env.LMC_ORIGIN || process.env.RENDER_EXTERNAL_URL
if (!local && !/^https:\/\/[^\/\\@?#\s]+\/?$/.test(rawOrigin || '')) {
  throw Error('Set LMC_ORIGIN to the public HTTPS origin, without a path.')
}
const origin = new URL(rawOrigin)
const data = local ? fileURLToPath(new URL('../.data/', import.meta.url)) :
  process.env.LMC_DATA || fileURLToPath(new URL('../.data/', import.meta.url))
await mkdir(data, { recursive: true, mode: 0o700 })

async function developmentKey() {
  const file = join(data, 'local.key')
  try {
    await writeFile(file, randomBytes(48).toString('base64url'), { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  return readFile(file, 'utf8')
}

const LMC_KEY = local ? await developmentKey() : process.env.LMC_KEY
if (!LMC_KEY || LMC_KEY.trim().length < 32) throw Error('A private LMC_KEY of at least 32 characters is required.')
const LMC_SETUP = local ? undefined : process.env.LMC_SETUP
if (LMC_SETUP && LMC_SETUP.trim().length < 16) throw Error('LMC_SETUP must contain at least 16 characters.')
const DB = openDatabase(join(data, local ? 'local.sqlite' : 'arcade.sqlite'))

// Each scrypt job uses about 128 MiB. Serialize jobs and bound the waiting list.
const kdf = promisify(scrypt)
let busy = false
const queue = []
async function derive(password, salt) {
  if (queue.length >= 4) throw Error('Password checks are busy')
  if (busy) await new Promise(resolve => queue.push(resolve))
  busy = true
  try {
    return new Uint8Array(await kdf(password, salt, 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 180 * 1024 ** 2 }))
  } finally {
    if (queue.length) queue.shift()()
    else busy = false
  }
}

// The Worker selects these keys after authorization. Never serve a URL as a file.
async function getAsset(key) {
  if (!/^\/(?:covers\/[a-z0-9-]+\.webp|payload\/[a-z0-9-]+\.bin)$/.test(key)) throw Error('Invalid asset')
  return readFile(new URL('../dist/private' + key, import.meta.url))
}

function clientIP(req) {
  if (local) return req.socket.remoteAddress
  // Only use the rightmost hop added at the managed proxy, never a caller's prefix.
  const last = render && req.headers['x-forwarded-for']?.split(',').at(-1).trim()
  return last && isIP(last) ? last : 'global'
}

const compress = promisify(gzip)
async function reply(req, res, response) {
  const headers = response.headers
  const cookies = headers.getSetCookie()
  for (const [key, value] of headers) {
    if (!['set-cookie', 'transfer-encoding', 'content-length'].includes(key)) res.setHeader(key, value)
  }
  if (cookies.length) res.setHeader('Set-Cookie', cookies)
  res.statusCode = response.status
  if (!response.body || req.method === 'HEAD') return res.end()
  let bytes = Buffer.from(await response.arrayBuffer())
  const isText = /^(?:text\/(?:html|css|javascript)|application\/javascript|image\/svg\+xml)\b/i
  if (bytes.length > 1024 && !cookies.length && !headers.has('content-encoding') && isText.test(headers.get('content-type'))) {
    res.appendHeader('Vary', 'Accept-Encoding')
    if (/(?:^|,)\s*gzip\s*(?:,|$)/i.test(req.headers['accept-encoding'] || '')) {
      bytes = await compress(bytes, { level: 5 })
      res.setHeader('Content-Encoding', 'gzip')
    }
  }
  res.setHeader('Content-Length', bytes.length)
  res.end(bytes)
}

async function handle(req, res) {
  const reject = status => {
    res.writeHead(status, { 'Cache-Control': 'no-store', Connection: 'close' })
    res.end()
  }
  // Render can send the health check using its service hostname even after
  // a custom domain is configured. This exception can only return public liveness.
  const health = render && req.url === '/health' && req.method === 'GET'
  if (!health && (req.headersDistinct.host?.length !== 1 || req.headers.host.toLowerCase() !== origin.host)) return reject(421)
  if (!/^\/(?!\/)/.test(req.url) || req.url.includes('\\')) return reject(400)
  if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity') return reject(415)
  if (Number(req.headers['content-length']) > 8192) return reject(413)
  const chunks = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > 8192) return reject(413)
    chunks.push(chunk)
  }
  if (size && ['GET', 'HEAD'].includes(req.method)) return reject(400)
  const headers = new Headers()
  for (const [name, value] of Object.entries(req.headers)) {
    if (/^(?:cf-|oai-|forwarded|x-forwarded-|x-real-ip|x-original-|proxy-|connection|host|upgrade|transfer-encoding)/.test(name)) continue
    headers.set(name, value)
  }
  let request
  try {
    request = new Request(origin.origin + req.url, {
      method: req.method, headers, body: size ? Buffer.concat(chunks) : undefined
    })
  } catch {
    return reject(400)
  }
  const response = await worker.fetch(request, { DB, LMC_KEY, LMC_SETUP, derive, getAsset, local, ip: clientIP(req) })
  await reply(req, res, response)
}

const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
  handle(req, res).catch(() => {
    // No request bodies, keys, SQL data or stack traces in responses or server logs.
    if (res.headersSent) return res.destroy()
    for (const key of res.getHeaderNames()) res.removeHeader(key)
    res.writeHead(500, { 'Cache-Control': 'no-store', Connection: 'close' })
    res.end()
  })
})
server.listen(port, render ? '0.0.0.0' : '127.0.0.1', () => console.log('LMC Games ' + origin.href))
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close(() => DB.close()))
}
