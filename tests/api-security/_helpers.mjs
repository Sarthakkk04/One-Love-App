// Shared helpers for the api-security tests. Not a test file itself.
// Servers are run as CHILD PROCESSES of the real entry point (node server.mjs)
// so a crash (unhandled rejection) is observable as an exit instead of taking
// the test runner down with it. Ports come from the assigned range 9110-9119.
import { spawn } from 'node:child_process'
import net from 'node:net'
import http from 'node:http'
import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const SERVER = join(ROOT, 'server.mjs')

export const GOOD = {
  count: 1,
  bgPeople: 0,
  hasLm: true,
  width: 1200,
  height: 1500,
  size: 0.4,
  shot: 'portrait',
  cx: 0.5,
  cy: 0.42,
  eyeY: 0.4,
  offset: 0.02,
  cut: false,
  yaw: 3,
  pitch: 4,
  roll: 3,
  smile: 0.6,
  blink: 0.1,
  frown: 0,
  jaw: 0,
  gazeH: 0.05,
  gazeV: 0,
  eyeRatio: 0.6,
  hi: 175,
  range: 110,
  clipped: 0,
  balance: 0.08,
  detail: 7,
  cheekDetail: 5,
  busy: 0.03,
  bgShare: 0.3,
  confidence: 1,
  exif: { make: 'Apple', model: 'iPhone', year: 2026, ageYears: 0.2 },
}
export const item = (over = {}, id = 0, flags = {}) => ({
  id,
  metrics: { ...GOOD, ...over },
  flags,
})

/** A scratch cwd with ./dist and a sibling ./dist-secret, outside the project. */
export function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'datepe-sec-'))
  mkdirSync(join(dir, 'dist', 'assets'), { recursive: true })
  mkdirSync(join(dir, 'dist-secret'), { recursive: true })
  writeFileSync(join(dir, 'dist', 'index.html'), '<!doctype html><p>home</p>')
  writeFileSync(join(dir, 'dist', 'assets', 'a.js'), 'console.log(1)')
  writeFileSync(join(dir, 'dist', 'data.json'), '{"a":1}')
  writeFileSync(
    join(dir, 'dist', 'pic.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg"/>',
  )
  writeFileSync(join(dir, 'dist-secret', 'secret.txt'), 'TOP-SECRET')
  writeFileSync(join(dir, 'secret-outside.txt'), 'OUTSIDE-SECRET')
  return dir
}

export function startServer(port, cwd = sandbox(), env = {}) {
  const child = spawn(process.execPath, [SERVER], {
    cwd,
    // The server finds dist/ next to server.mjs, so a scratch sandbox is pointed at
    // explicitly. A cwd with no dist/ (and no override) gets the project's own.
    env: {
      ...process.env,
      PORT: String(port),
      ...(existsSync(join(cwd, 'dist')) ? { DIST_DIR: join(cwd, 'dist') } : {}),
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const state = { child, port, cwd, exited: null, stderr: '' }
  child.stderr.on('data', (d) => (state.stderr += d))
  child.on('exit', (code, sig) => (state.exited = { code, sig }))
  state.base = 'http://127.0.0.1:' + port
  state.ready = new Promise((ok, bad) => {
    const t0 = Date.now()
    const tick = async () => {
      if (state.exited)
        return bad(new Error('server exited early: ' + state.stderr))
      try {
        const r = await fetch(state.base + '/api/health')
        if (r.ok) return ok()
      } catch {}
      if (Date.now() - t0 > 10000) return bad(new Error('server start timeout'))
      setTimeout(tick, 100)
    }
    tick()
  })
  state.stop = () =>
    new Promise((r) => {
      if (state.exited) return r()
      child.once('exit', () => r())
      child.kill()
      setTimeout(r, 3000)
    })
  return state
}

/** Raw TCP request: write `chunks` (strings/buffers), collect the whole reply. */
export function raw(
  port,
  chunks,
  { wait = 1500, end = false, gapMs = 0, source = '127.0.0.1' } = {},
) {
  return new Promise((resolveRaw) => {
    const s = net.connect({ port, host: '127.0.0.1', localAddress: source })
    const bufs = []
    let closed = false
    s.on('data', (d) => bufs.push(d))
    s.on('error', () => {
      if (!s.connectedOnce)
        resolveRaw({
          status: 0,
          text: '',
          head: '',
          body: '',
          closed: true,
          refused: true,
        })
    })
    s.on('close', () => {
      closed = true
    })
    s.on('connect', async () => {
      s.connectedOnce = true
      for (const c of chunks) {
        s.write(c)
        if (gapMs) await new Promise((r) => setTimeout(r, gapMs))
      }
      if (end) s.end()
      setTimeout(() => {
        const text = Buffer.concat(bufs).toString('latin1')
        const m = /^HTTP\/1\.[01] (\d+)/.exec(text)
        const i = text.indexOf('\r\n\r\n')
        resolveRaw({
          status: m ? Number(m[1]) : 0,
          text,
          head: i < 0 ? text : text.slice(0, i),
          body: i < 0 ? '' : text.slice(i + 4),
          closed,
        })
        s.destroy()
      }, wait)
    })
  })
}

// The API rate-limits 60 requests/min per source IP. 127.0.0.0/8 is all loopback,
// so each call can come from its own source address and tests stay independent
// of each other's request count. (Server listens on 127.0.0.1 only; connecting
// to it from 127.0.0.N works.)
let nextHost = 2 + (process.pid % 60)
export function freshSource() {
  nextHost = nextHost >= 250 ? 2 : nextHost + 1
  return '127.0.0.' + nextHost
}
/** fetch()-like POST that returns a real Response, from a fresh source IP. */
export function post(base, body, headers = {}, source = freshSource()) {
  const u = new URL(base)
  const payload =
    typeof body === 'string' || Buffer.isBuffer(body)
      ? body
      : JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: u.hostname,
        port: u.port,
        path: '/api/score',
        method: 'POST',
        localAddress: source,
        headers: { 'content-type': 'application/json', ...headers },
      },
      (res) => {
        const bufs = []
        res.on('data', (d) => bufs.push(d))
        res.on('end', () => {
          const h = new Headers()
          for (const [k, v] of Object.entries(res.headers))
            h.set(k, [].concat(v).join(', '))
          resolve(
            new Response(Buffer.concat(bufs), {
              status: res.statusCode,
              headers: h,
            }),
          )
        })
      },
    )
    req.on('error', reject)
    // headers with an empty value mean "send none"
    for (const [k, v] of Object.entries(headers))
      if (v === '' || v === undefined) req.removeHeader(k)
    req.end(payload)
  })
}

export async function alive(base) {
  try {
    const r = await fetch(base + '/api/health', {
      signal: AbortSignal.timeout(3000),
    })
    return r.status === 200 && (await r.json()).ok === true
  } catch {
    return false
  }
}
