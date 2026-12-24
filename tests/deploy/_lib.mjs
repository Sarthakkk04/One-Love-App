// Shared helpers for the GitHub Pages sub-path deploy tests (tests/deploy/*).
//
// - buildSite(base)   : builds the app into <tmp>/datepe-deploy-tests/<name>/ with
//                       BASE=<base>. The project is MIRRORED into the tmp dir first
//                       (node_modules is a junction), because vite.config.js copies
//                       the wasm folder into ./public/wasm on every run and a real
//                       build would touch the project folder (the user's dev server
//                       watches it). Nothing under the project is written.
// - pagesServer(...)  : a tiny static server that mimics GitHub Pages: right MIME
//                       types, gzip of compressible types, 404 for missing files,
//                       NO SPA fallback, 301 from /repo to /repo/, no custom headers.
//                       POST to any path answers 404 (configurable) like a static host.
// - instrument(page)  : records every request/response, console messages, page errors
//                       and securitypolicyviolation events.
// Ports: 9180-9189 only.
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import { gzipSync } from 'node:zlib'

export const ROOT = resolve(import.meta.dirname, '..', '..')
export const WORK = join(tmpdir(), 'datepe-deploy-tests')
export const SUB = '/One-Love-App/'
export const SAMPLE0 = join(ROOT, 'public', 'sample0.jpg')
export const SAMPLE1 = join(ROOT, 'public', 'sample1.jpg')
export const STRANGER = join(ROOT, 'node_modules', '@vladmandic', 'face-api', 'demo', 'sample2.jpg')
export const SELFIE = readFileSync(join(ROOT, 'fixtures', 'selfie.json'), 'utf8')
export const KEY = 'datepe.identity.v2'

// ---------------------------------------------------------------- tiny harness
let fails = 0
let runs = 0
export const failures = []
export function check(ok, msg, detail) {
  runs++
  if (!ok) {
    fails++
    failures.push(msg)
  }
  console.log(
    (ok ? 'PASS ' : 'FAIL ') +
      msg +
      (!ok && detail !== undefined
        ? '\n     -> ' + (typeof detail === 'string' ? detail : JSON.stringify(detail))
        : ''),
  )
  return ok
}
export function finish(name) {
  console.log(
    '\n' + name + ': ' + (runs - fails) + '/' + runs + ' checks passed' + (fails ? ', ' + fails + ' FAILED' : ''),
  )
  if (fails) console.log('FAILED:\n  - ' + failures.join('\n  - '))
  process.exit(fails ? 1 : 0)
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ------------------------------------------------------------------- the build
// Mirror of the project sources that vite needs (kept in sync by copying, not by hand).
const SOURCES = [
  'analysis.js', 'score.js', 'main.jsx', 'enroll.jsx', 'identity.js', 'style.css',
  'index.html', 'vite.config.js', 'package.json',
]
export function buildSite(name, base) {
  const dir = join(WORK, name)
  const proj = join(dir, 'proj')
  // vite.config.js re-copies wasm each run, and public/ is mirrored from the project
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(proj, { recursive: true })
  for (const f of SOURCES) cpSync(join(ROOT, f), join(proj, f))
  cpSync(join(ROOT, 'public'), join(proj, 'public'), { recursive: true })
  symlinkSync(join(ROOT, 'node_modules'), join(proj, 'node_modules'), 'junction')
  const site = join(dir, 'site')
  const out = base === '/' ? site : join(site, base.replace(/^\/|\/$/g, ''))
  const env = { ...process.env }
  if (base === '/') delete env.BASE
  else env.BASE = base
  execFileSync(
    process.execPath,
    [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'warn'],
    { cwd: proj, env, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 },
  )
  return { dir, site, out }
}
export function walk(dir, rel = '') {
  const res = []
  for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const r = rel ? rel + '/' + e.name : e.name
    if (e.isDirectory()) res.push(...walk(dir, r))
    else res.push({ rel: r, size: statSync(join(dir, r)).size })
  }
  return res
}
export const mb = (n) => (n / 1048576).toFixed(2) + ' MB'

// ----------------------------------------------------- GitHub-Pages-like server
export const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
}
const GZIP = new Set(['.html', '.js', '.mjs', '.css', '.json', '.wasm', '.svg', '.txt', '.map'])
const NOT_FOUND = '<!DOCTYPE html><html><head><title>Page not found</title></head><body><h1>404</h1><p>File not found</p></body></html>'

/**
 * @param {{dir:string, port:number, prefix?:string}} o  dir = site root; prefix = the repo
 *   sub-path ('/One-Love-App') or '' for root hosting.
 * The returned object has live knobs: post (status for POST requests), log (all requests).
 */
export function pagesServer({ dir, port, prefix = '' }) {
  const cache = new Map()
  const srv = {
    post: { status: 404, body: NOT_FOUND, type: 'text/html; charset=utf-8' },
    log: [],
    origin: 'http://127.0.0.1:' + port,
    gzip: true,
    block: null, // RegExp: matching GET paths answer 404 (simulates a missing file in the deploy)
    hung: new Set(),
    dropHung() {
      for (const r of srv.hung) r.destroy()
      srv.hung.clear()
    },
    close: () => {
      srv.dropHung()
      server.closeAllConnections?.()
      return new Promise((r) => server.close(r))
    },
  }
  const server = createServer((req, res) => {
    const u = new URL(req.url, srv.origin)
    const entry = { method: req.method, path: u.pathname, status: 0 }
    srv.log.push(entry)
    const end = (status, headers, body) => {
      entry.status = status
      res.writeHead(status, headers)
      res.end(req.method === 'HEAD' ? undefined : body)
    }
    // GitHub Pages: only GET/HEAD are served; anything else is refused.
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      req.resume()
      if (srv.post.hang) {
        entry.status = 'hung'
        srv.hung.add(res.socket)
        return
      }
      return end(srv.post.status, { 'content-type': srv.post.type }, srv.post.body)
    }
    let p
    try {
      p = decodeURIComponent(u.pathname)
    } catch {
      return end(400, { 'content-type': 'text/plain' }, 'bad request')
    }
    if (prefix && p === prefix) return end(301, { location: prefix + '/' + u.search }, '')
    if (prefix && !p.startsWith(prefix + '/')) return end(404, { 'content-type': MIME['.html'] }, NOT_FOUND)
    if (srv.block && srv.block.test(p)) return end(404, { 'content-type': MIME['.html'] }, NOT_FOUND)
    let rel = p.slice(prefix.length).replace(/^\/+/, '')
    let file = resolve(dir, prefix.replace(/^\//, ''), rel)
    const base = resolve(dir, prefix.replace(/^\//, ''))
    if (file !== base && !file.startsWith(base + sep)) return end(404, { 'content-type': MIME['.html'] }, NOT_FOUND)
    try {
      if (statSync(file).isDirectory()) {
        if (!p.endsWith('/')) return end(301, { location: p + '/' }, '')
        file = join(file, 'index.html')
      }
      const ext = extname(file).toLowerCase()
      let body
      if (cache.has(file)) body = cache.get(file)
      else cache.set(file, (body = readFileSync(file)))
      const headers = {
        'content-type': MIME[ext] || 'application/octet-stream', // what Pages does for .task/.tflite/.bin
        'cache-control': 'max-age=600',
      }
      if (srv.gzip && GZIP.has(ext) && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
        const k = file + '#gz'
        if (!cache.has(k)) cache.set(k, gzipSync(body, { level: 6 }))
        body = cache.get(k)
        headers['content-encoding'] = 'gzip'
        headers.vary = 'Accept-Encoding'
      }
      headers['content-length'] = body.length
      end(200, headers, body)
    } catch {
      end(404, { 'content-type': MIME['.html'] }, NOT_FOUND)
    }
  })
  return new Promise((ok, bad) => {
    server.once('error', bad)
    server.listen(port, '127.0.0.1', () => ok(srv))
  })
}

// ------------------------------------------------------------ page instrumentation
export function instrument(page, origin) {
  const rec = {
    responses: [], // {url, status, type, method, resource}
    failed: [], // {url, error}
    console: [], // {type, text, url}
    pageErrors: [],
    csp: [], // securitypolicyviolation events
    offsite: [],
    requests: [],
  }
  page.on('request', (r) => {
    rec.requests.push({ url: r.url(), method: r.method() })
    const u = r.url()
    if (!u.startsWith(origin) && !/^(blob|data):/.test(u)) rec.offsite.push(u)
  })
  page.on('response', async (r) => {
    let type = ''
    try {
      type = (await r.allHeaders())['content-type'] || ''
    } catch {}
    rec.responses.push({
      url: r.url(),
      status: r.status(),
      type,
      method: r.request().method(),
      resource: r.request().resourceType(),
    })
  })
  page.on('requestfailed', (r) => rec.failed.push({ url: r.url(), error: r.failure()?.errorText }))
  page.on('console', (m) =>
    rec.console.push({ type: m.type(), text: m.text(), url: m.location()?.url || '' }),
  )
  page.on('pageerror', (e) => rec.pageErrors.push(String(e.stack || e)))
  page.exposeFunction('__cspReport', (v) => rec.csp.push(v))
  page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) =>
      window.__cspReport(e.violatedDirective + ' blocked ' + e.blockedURI),
    )
  })
  return rec
}
export const bad404 = (rec) => rec.responses.filter((r) => r.status >= 400 && r.method === 'GET')
export const expect = (rec, urlPart) => rec.responses.filter((r) => r.url.includes(urlPart))

export async function launch({ fakeVideo = null, camera = false } = {}) {
  const { chromium } = await import('playwright')
  const args = []
  if (camera) {
    args.push('--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream')
    if (fakeVideo) args.push('--use-file-for-fake-video-capture=' + fakeVideo)
  }
  return chromium.launch({ channel: 'chrome', args })
}
export const exists = (p) => existsSync(p)
export const mkdirp = (p) => mkdirSync(p, { recursive: true })


