// Rate limiter (60 req/min/IP), spoofing, memory growth, proxy behaviour.
// Distinct source addresses 127.0.0.N are used as distinct "client IPs".
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { startServer, post, item, alive, ROOT } from './_helpers.mjs'

const PORT = 9116
let st
before(async () => {
  st = startServer(PORT)
  await st.ready
})
after(async () => {
  await st.stop()
})
const body = { items: [item({}, 0)] }

test('61st request from one IP inside a minute is 429, the 60th is not', async () => {
  const src = '127.0.0.201'
  let last
  for (let i = 1; i <= 60; i++) {
    last = await post(st.base, body, {}, src)
    assert.equal(last.status, 200, 'request ' + i)
  }
  const r = await post(st.base, body, {}, src)
  assert.equal(r.status, 429)
  assert.equal((await r.json()).error, 'slow down')
  assert.ok(r.headers.get('retry-after'), '429 should carry Retry-After')
})
test('another IP is unaffected by a blocked one', async () => {
  const r = await post(st.base, body, {}, '127.0.0.202')
  assert.equal(r.status, 200)
})
test('X-Forwarded-For / X-Real-IP / Forwarded spoofing does not evade or frame an IP', async () => {
  const src = '127.0.0.203'
  for (let i = 0; i < 60; i++) await post(st.base, body, { 'x-forwarded-for': '10.0.0.' + i }, src)
  const spoofed = await post(st.base, body, { 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '5.6.7.8', forwarded: 'for=9.9.9.9' }, src)
  assert.equal(spoofed.status, 429, 'rotating X-Forwarded-For bypassed the limit')
  // and a blocked address must not be shared by the spoofed value for others
  const victim = await post(st.base, body, { 'x-forwarded-for': '127.0.0.203' }, '127.0.0.204')
  assert.equal(victim.status, 200, 'X-Forwarded-For framed another client')
})
test('429 does not consume the request body and the connection stays usable / server stays up', async () => {
  const big = 'a'.repeat(200 * 1024)
  const r = await post(st.base, big, {}, '127.0.0.201')
  assert.equal(r.status, 429)
  assert.equal(await alive(st.base), true)
})
test('requests that are rejected (429) keep extending the ban: a polite client that retries once per second is never freed', async () => {
  // Documented by reading limited(): list.push(now) happens even when over the limit,
  // so every rejected attempt renews the window. A client that backs off honestly
  // only recovers after 60 s of silence. Check the code does not push when limited.
  const src = readFileSync(join(ROOT, 'server.mjs'), 'utf8')
  const fn = /function limited\([\s\S]*?\n\}/.exec(src)[0]
  assert.match(fn, /list\.length\s*>\s*60[\s\S]*list\.push|if\s*\(.*\)\s*list\.push|length\s*<\s*60/, 'limited() pushes a timestamp for rejected requests as well:\n' + fn)
})
test('limiter state is bounded: stale IPs are evicted from the Map (memory growth F-2)', () => {
  const src = readFileSync(join(ROOT, 'server.mjs'), 'utf8')
  assert.match(src, /hits\.delete|setInterval|\.clear\(\)/, 'hits Map never deletes an IP: one entry per distinct client forever')
})
test('empirical: 200 distinct client IPs leave the server responsive and fast', async () => {
  const t0 = Date.now()
  const reqs = []
  for (let a = 1; a <= 200; a++) reqs.push(post(st.base, body, {}, '127.0.' + (10 + (a % 20)) + '.' + (1 + (a % 250))).catch(() => null))
  await Promise.all(reqs)
  assert.equal(await alive(st.base), true)
  assert.ok(Date.now() - t0 < 15000)
})
test('limiter is not shared by GET/HEAD health or static (cheap routes are never limited)', async () => {
  for (let i = 0; i < 100; i++) assert.equal((await fetch(st.base + '/api/health')).status, 200)
})
test('behind a reverse proxy every user shares the proxy IP: limiter must honour a trusted X-Forwarded-For', () => {
  // vite proxy / Render / Netlify / nginx all connect from one address, so the 60/min
  // budget becomes GLOBAL for all users of the site. Server has no trust-proxy option.
  const src = readFileSync(join(ROOT, 'server.mjs'), 'utf8')
  assert.match(src, /x-forwarded-for|TRUST_PROXY/i, 'rate limit keyed only on req.socket.remoteAddress')
})
test('window resets: after 62 s a blocked IP is accepted again (slow)', { timeout: 120000 }, async () => {
  const src = '127.0.0.205'
  for (let i = 0; i < 61; i++) await post(st.base, body, {}, src)
  assert.equal((await post(st.base, body, {}, src)).status, 429)
  await new Promise((r) => setTimeout(r, 61500))
  assert.equal((await post(st.base, body, {}, src)).status, 200, 'still blocked after window')
})


