// Builds the production bundle OUTSIDE the project (a copy of the sources in
// os.tmpdir() with a junction to node_modules) so nothing inside the repo changes
// (vite.config.js copies WASM into public/ as a side effect, which would trigger
// the user's dev-server file watcher). Serves it on a port in 9200-9209 with gzip.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { gzipSync, brotliCompressSync } from 'node:zlib'
import { join, extname } from 'node:path'
import { ROOT, TMP } from './_lib.mjs'

const SRC = ['index.html', 'main.jsx', 'enroll.jsx', 'analysis.js', 'identity.js', 'score.js', 'style.css', 'vite.config.js', 'package.json']
const newest = () => Math.max(...SRC.map((f) => statSync(join(ROOT, f)).mtimeMs))

// Returns { dist, log, seconds }. Reuses TMP/build-cache when sources are unchanged.
export function build({ base = '/', force = false } = {}) {
  const key = base.replace(/\W+/g, '_')
  const out = join(TMP, 'dist-' + key)
  const stamp = join(TMP, 'dist-' + key + '.stamp')
  if (!force && existsSync(out) && existsSync(stamp) && Number(readFileSync(stamp, 'utf8')) >= newest()) return { dist: out, cached: true, seconds: 0, log: '' }
  const work = mkdtempSync(join(TMP, 'buildroot-'))
  for (const f of SRC) cpSync(join(ROOT, f), join(work, f))
  cpSync(join(ROOT, 'public'), join(work, 'public'), { recursive: true })
  symlinkSync(join(ROOT, 'node_modules'), join(work, 'node_modules'), 'junction')
  const t0 = Date.now()
  const log = execFileSync(process.execPath, [join(work, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', out, '--emptyOutDir'], {
    cwd: work,
    env: { ...process.env, BASE: base, FORCE_COLOR: '0' },
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  writeFileSync(stamp, String(Date.now()))
  return { dist: out, cached: false, seconds: (Date.now() - t0) / 1000, log }
}

export function walk(dir, rel = '') {
  const out = []
  for (const n of readdirSync(join(dir, rel))) {
    const p = join(dir, rel, n)
    if (statSync(p).isDirectory()) out.push(...walk(dir, join(rel, n)))
    else out.push(join(rel, n).replaceAll('\\', '/'))
  }
  return out
}

export function sizes(dist) {
  const files = walk(dist).map((f) => {
    const buf = readFileSync(join(dist, f))
    return { file: f, raw: buf.length, gzip: gzipSync(buf, { level: 6 }).length }
  })
  return files
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.jpg': 'image/jpeg', '.task': 'application/octet-stream', '.tflite': 'application/octet-stream', '.bin': 'application/octet-stream' }
// Static server with gzip (what GitHub Pages / Netlify do) so transferred bytes are realistic.
export function serve(dist, port, { gzip = true, delayMs = 0 } = {}) {
  const log = []
  const cache = new Map()
  const srv = createServer((req, res) => {
    const u = decodeURIComponent(new URL(req.url, 'http://x').pathname)
    let f = join(dist, u === '/' ? 'index.html' : u)
    if (!f.startsWith(dist) || !existsSync(f) || statSync(f).isDirectory()) {
      if (u.startsWith('/api/')) { res.writeHead(502); return res.end('no api') }
      res.writeHead(404); return res.end('nf')
    }
    const type = TYPES[extname(f)] || 'application/octet-stream'
    const send = () => {
      let buf = readFileSync(f)
      const h = { 'content-type': type, 'cache-control': 'public, max-age=0' }
      const compress = gzip && /gzip/.test(req.headers['accept-encoding'] || '') && /javascript|css|html|json|wasm/.test(type)
      if (compress) {
        const k = f
        if (!cache.has(k)) cache.set(k, gzipSync(buf, { level: 6 }))
        buf = cache.get(k)
        h['content-encoding'] = 'gzip'
      }
      h['content-length'] = buf.length
      log.push({ url: u, bytes: buf.length })
      res.writeHead(200, h)
      res.end(buf)
    }
    delayMs ? setTimeout(send, delayMs) : send()
  })
  return new Promise((r) => srv.listen(port, '127.0.0.1', () => r({ srv, log, close: () => new Promise((x) => srv.close(x)) })))
}
