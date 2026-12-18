// DatePe scoring API. Node only, no dependencies.
//
// Why a backend at all? The browser measures the photo (the image never leaves
// the device), but the VERDICT must not be decided by code the user controls: a
// cheater could edit a client-side score. This server receives only numbers
// (never pixels), re-runs the same policy in score.js, and returns the verdict.
// A live service would add auth, a reverse-image-search call and an audit log
// at exactly this point.
//
//   POST /api/score   { items: [{ id, metrics, flags }] }  ->  { results, order, why }
//   GET  /api/health
//
// Run: node server.mjs   (PORT, default 8787). Also serves ./dist if it exists.
import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { extname, join, normalize, resolve } from 'node:path'
import { evaluate, rank, compare } from './score.js'

const MAX_BODY = 256 * 1024
const MAX_ITEMS = 3
const NUMERIC = [
  'count',
  'bgPeople',
  'width',
  'height',
  'size',
  'cx',
  'cy',
  'eyeY',
  'offset',
  'yaw',
  'pitch',
  'roll',
  'smile',
  'blink',
  'frown',
  'jaw',
  'gazeH',
  'gazeV',
  'eyeRatio',
  'hi',
  'range',
  'clipped',
  'balance',
  'detail',
  'cheekDetail',
  'busy',
  'bgShare',
  'confidence',
]
const FLAGS = ['cover', 'old', 'unsafe']

// Returns a cleaned copy of the client's numbers, or throws. Allow-list only.
export function clean(item) {
  const m = item?.metrics
  if (!m || typeof m !== 'object') throw Error('metrics missing')
  const out = {}
  for (const k of NUMERIC) {
    if (m[k] === undefined) continue
    if (typeof m[k] !== 'number' || !Number.isFinite(m[k]))
      throw Error('bad value for ' + k)
    out[k] = m[k]
  }
  if (!out.width || !out.height || out.width > 20000 || out.height > 20000)
    throw Error('bad image size')
  out.hasLm = m.hasLm === true
  out.shot = typeof m.shot === 'string' ? m.shot.slice(0, 16) : undefined
  out.cut = m.cut === true
  out.mime = typeof m.mime === 'string' ? m.mime.slice(0, 32) : ''
  if (m.dup !== undefined && Number.isInteger(m.dup)) out.dup = m.dup
  if (m.mod && typeof m.mod === 'object')
    out.mod = {
      explicit: Number(m.mod.explicit) || 0,
      sexy: Number(m.mod.sexy) || 0,
    }
  const e = m.exif && typeof m.exif === 'object' ? m.exif : {}
  out.exif = {}
  for (const k of ['make', 'model', 'software', 'date'])
    if (typeof e[k] === 'string') out.exif[k] = e[k].slice(0, 80)
  for (const k of ['year', 'ageYears'])
    if (typeof e[k] === 'number' && Number.isFinite(e[k])) out.exif[k] = e[k]
  const flags = {}
  for (const f of FLAGS) flags[f] = item.flags?.[f] === true
  return { id: Number(item.id) || 0, metrics: out, flags }
}

export function score(body) {
  if (
    !Array.isArray(body?.items) ||
    !body.items.length ||
    body.items.length > MAX_ITEMS
  )
    throw Error('send 1 to ' + MAX_ITEMS + ' items')
  const items = body.items.map(clean).map((c) => ({
    id: c.id,
    ...evaluate(c.metrics, c.flags),
  }))
  return {
    results: items,
    order: rank(items).map((i) => i.id),
    why: compare(items),
    engine: 'datepe-score@1',
  }
}

const hits = new Map()
function limited(ip) {
  const now = Date.now()
  const list = (hits.get(ip) || []).filter((t) => now - t < 60000)
  list.push(now)
  hits.set(ip, list)
  return list.length > 60
}
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.jpg': 'image/jpeg',
  '.tflite': 'application/octet-stream',
  '.task': 'application/octet-stream',
}
const send = (res, code, obj) => {
  res.writeHead(code, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(obj))
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x')
    if (url.pathname === '/api/health') return send(res, 200, { ok: true })
    if (url.pathname === '/api/score') {
      if (req.method !== 'POST') return send(res, 405, { error: 'POST only' })
      if (limited(req.socket.remoteAddress))
        return send(res, 429, { error: 'slow down' })
      let size = 0
      const chunks = []
      for await (const c of req) {
        size += c.length
        if (size > MAX_BODY)
          return send(res, 413, {
            error: 'too large (send numbers, not photos)',
          })
        chunks.push(c)
      }
      try {
        return send(
          res,
          200,
          score(JSON.parse(Buffer.concat(chunks).toString())),
        )
      } catch (e) {
        return send(res, 400, { error: e.message })
      }
    }
    // static files for a production-style run
    const root = resolve('dist')
    if (!existsSync(root)) return send(res, 404, { error: 'not found' })
    let file = normalize(
      join(root, url.pathname === '/' ? 'index.html' : url.pathname),
    )
    if (!file.startsWith(root)) return send(res, 403, { error: 'no' })
    try {
      const data = await readFile(file)
      res.writeHead(200, {
        'content-type': TYPES[extname(file)] || 'application/octet-stream',
      })
      res.end(data)
    } catch {
      send(res, 404, { error: 'not found' })
    }
  })
}

if (
  import.meta.url === new URL(process.argv[1], 'file://').href ||
  process.argv[1]?.endsWith('server.mjs')
) {
  const port = Number(process.env.PORT) || 8787
  createServer().listen(port, '127.0.0.1', () =>
    console.log('DatePe API on http://127.0.0.1:' + port),
  )
}
