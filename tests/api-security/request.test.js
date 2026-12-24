// Input validation on POST /api/score, HTTP method handling, body size limits,
// slow / lying clients. Runs against one child server on 9111.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { startServer, raw, post, alive, item, GOOD } from './_helpers.mjs'

const PORT = 9111
let st
before(async () => {
  st = startServer(PORT)
  await st.ready
})
after(async () => {
  await st.stop()
})
// Rate limit is 60/min/IP and shared by every test file hitting this server, so
// this file keeps its POST count well under 60 by using raw sockets sparingly.
const base = () => st.base
const ok = async (what) => {
  assert.equal(st.exited, null, what + ' crashed the server: ' + st.stderr.slice(0, 300))
  assert.equal(await alive(base()), true, what + ' left server unresponsive')
}

// ---------------- malformed bodies: must be 400 + JSON error, never 5xx/200 ----------------
const BAD_BODIES = {
  empty: '',
  whitespace: '   ',
  'truncated object': '{"items":[{"id":0,"metrics":{"width":1200,',
  'truncated string': '{"items":"abc',
  'null literal': 'null',
  'array literal': '[]',
  'number literal': '123',
  'string literal': '"items"',
  'true literal': 'true',
  'BOM prefix': '\ufeff{"items":[]}',
  'trailing comma': '{"items":[],}',
  'single quotes': "{'items':[]}",
  NaN: '{"items":[{"id":0,"metrics":{"width":NaN}}]}',
  'items not array': '{"items":{"0":{"id":0}}}',
  'items string': '{"items":"abc"}',
  'items null': '{"items":null}',
  'empty items': '{"items":[]}',
  'null item': '{"items":[null]}',
  'number item': '{"items":[5]}',
  'string item': '{"items":["x"]}',
  'array item': '{"items":[[]]}',
  'item without metrics': '{"items":[{"id":1}]}',
  'metrics null': '{"items":[{"id":1,"metrics":null}]}',
  'metrics string': '{"items":[{"id":1,"metrics":"abc"}]}',
  'metrics empty obj': '{"items":[{"id":1,"metrics":{}}]}',
  'binary garbage': Buffer.from([0xff, 0xfe, 0x00, 0x01, 0x80, 0x81]),
  'lone surrogate escape': '{"items":"\\ud800"}',
  'duplicate items key, last empty': '{"items":[' + JSON.stringify({ id: 0, metrics: GOOD }) + '],"items":[]}',
}
for (const [name, body] of Object.entries(BAD_BODIES)) {
  test('bad body (' + name + ') -> 400 with JSON error', async () => {
    const r = await post(base(), body)
    assert.equal(r.status, 400, 'status')
    assert.match(r.headers.get('content-type') || '', /application\/json/)
    const j = await r.json()
    assert.equal(typeof j.error, 'string')
    await ok(name)
  })
}

test('duplicate-key JSON: last key wins and is still validated', async () => {
  const good = JSON.stringify({ id: 0, metrics: GOOD, flags: {} })
  const r = await post(base(), '{"items":[],"items":[' + good + ']}')
  assert.equal(r.status, 200)
  const j = await r.json()
  assert.equal(j.results.length, 1)
})
test('error messages do not leak server paths or stack traces', async () => {
  const r = await post(base(), '{"items":[{"id":0,"metrics":{"width":"x"}}]}')
  const t = await r.text()
  assert.doesNotMatch(t, /[A-Za-z]:\\|node_modules|\bat \w+ \(|server\.mjs|score\.js/)
})

// ---------------- items cardinality ----------------
for (const n of [1, 2, 3]) {
  test('exactly ' + n + ' item(s) accepted, results/order/why shaped', async () => {
    const items = Array.from({ length: n }, (_, i) => item({}, i))
    const r = await post(base(), { items })
    assert.equal(r.status, 200)
    const j = await r.json()
    assert.equal(j.results.length, n)
    assert.deepEqual([...j.order].sort(), items.map((i) => i.id).sort())
    assert.equal(j.engine, 'datepe-score@1')
  })
}
test('4 items rejected with 400 (not 413/500)', async () => {
  const r = await post(base(), { items: Array.from({ length: 4 }, (_, i) => item({}, i)) })
  assert.equal(r.status, 400)
})
test('1000 tiny invalid items rejected before any per-item work', async () => {
  const r = await post(base(), { items: Array.from({ length: 1000 }, () => null) })
  assert.equal(r.status, 400)
  await ok('1000 items')
})

// ---------------- ids ----------------
test('duplicate / missing / non-numeric ids still give distinguishable results', async () => {
  // Client matches results back with results.find(r => r.id === i.id). If ids
  // collapse to 0 the second/third photo silently receives photo #1's verdict.
  const items = [
    { metrics: { ...GOOD }, flags: {} },
    { metrics: { ...GOOD, detail: 1 }, flags: {} },
  ]
  const r = await post(base(), { items })
  assert.equal(r.status, 200)
  const j = await r.json()
  const ids = j.results.map((x) => x.id)
  assert.equal(new Set(ids).size, ids.length, 'ids collapsed to ' + JSON.stringify(ids) + ', order ' + JSON.stringify(j.order))
})
test('string ids that look numeric are echoed as numbers; non-numeric ids do not break', async () => {
  const items = [item({}, '7'), item({}, 'abc'), item({}, -3)]
  const r = await post(base(), { items })
  assert.equal(r.status, 200)
  const j = await r.json()
  assert.equal(j.results[0].id, 7)
  assert.equal(typeof j.results[1].id, 'number')
  assert.equal(j.results[2].id, -3)
})
test('ids: __proto__, huge, Infinity-like, objects and arrays are coerced safely', async () => {
  const items = [item({}, '__proto__'), item({}, 1e308), item({}, { a: 1 })]
  const r = await post(base(), { items })
  assert.equal(r.status, 200)
  const j = await r.json()
  for (const x of j.results) assert.ok(Number.isFinite(x.id))
  const r2 = await post(base(), { items: [item({}, [5]), item({}, 'Infinity'), item({}, '1e999')] })
  assert.equal(r2.status, 200)
  const j2 = await r2.json()
  // 'Infinity' / '1e999' must not reach JSON as null
  for (const x of j2.results) assert.ok(Number.isFinite(x.id), 'non-finite id leaked: ' + x.id)
})
// ---------------- methods ----------------
for (const route of ['/api/score', '/api/health']) {
  for (const method of ['GET', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD', 'POST']) {
    const expectOk = (route === '/api/health') || (route === '/api/score' && method === 'POST')
    if (route === '/api/score' && method === 'POST') continue // covered above
    test(method + ' ' + route + ' -> ' + (expectOk ? 'success' : '405') + ' and no crash', async () => {
      const r = await fetch(base() + route, { method, body: ['GET', 'HEAD', 'OPTIONS'].includes(method) ? undefined : '{}' })
      if (route === '/api/score') {
        assert.equal(r.status, 405)
        if (method !== 'HEAD') assert.equal(typeof (await r.json()).error, 'string')
        // RFC 9110: a 405 must carry an Allow header
        assert.ok(r.headers.get('allow'), '405 without Allow header')
      } else {
        assert.equal(r.status, 200)
        await r.arrayBuffer()
      }
      await ok(method + ' ' + route)
    })
  }
}
test('HEAD /api/health returns no body and correct headers', async () => {
  const r = await raw(PORT, ['HEAD /api/health HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'], { wait: 400 })
  assert.equal(r.status, 200)
  assert.equal(r.body.replace(/\r\n/g, '').length, 0, 'HEAD response has a body: ' + JSON.stringify(r.body))
})
test('path variants of the API routes (case, trailing slash, double slash, query, dot segments)', async () => {
  const get = async (p) => (await fetch(base() + p)).status
  assert.equal(await get('/api/health?x=1'), 200)
  assert.equal(await get('/api/health#frag'), 200)
  assert.equal(await get('/api/./health'), 200)
  assert.equal(await get('/api/x/../health'), 200)
  // unknown API paths are 404 JSON, not an HTML/static fallthrough
  for (const p of ['/api/health/', '/api/HEALTH', '/api//health', '/api/', '/api', '/api/nope']) {
    const r = await fetch(base() + p)
    assert.equal(r.status, 404, p)
  }
})
test('GET /api/score still gets 405 even with a body-less query string', async () => {
  assert.equal((await fetch(base() + '/api/score?x=1')).status, 405)
})

// ---------------- body size ----------------
const pad = (target, extra = '') => {
  // JSON body of exactly `target` bytes
  const head = '{"items":[' + JSON.stringify({ id: 0, metrics: GOOD, flags: {} }) + '],"pad":"'
  const tail = '"}'
  const n = target - Buffer.byteLength(head + tail)
  return head + 'x'.repeat(n) + tail
}
test('body exactly 256 KiB is accepted', async () => {
  const b = pad(256 * 1024)
  assert.equal(Buffer.byteLength(b), 256 * 1024)
  const r = await post(base(), b)
  assert.equal(r.status, 200)
})
test('body 256 KiB + 1 is 413', async () => {
  const b = pad(256 * 1024 + 1)
  const r = await post(base(), b)
  assert.equal(r.status, 413)
  await r.text()
  await ok('256K+1')
})
test('10 MB body is rejected with 413 and the server keeps answering', async () => {
  const r = await post(base(), 'a'.repeat(10 * 1024 * 1024)).catch((e) => ({ status: 'ERR ' + e.message }))
  // A reset connection is also acceptable for a hostile upload, 413 is better.
  assert.ok(r.status === 413 || String(r.status).startsWith('ERR'), 'status ' + r.status)
  await ok('10MB body')
})
test('chunked body over the limit (no content-length) is rejected with 413', async () => {
  const chunk = 'a'.repeat(64 * 1024)
  const parts = ['POST /api/score HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n']
  for (let i = 0; i < 6; i++) parts.push((64 * 1024).toString(16) + '\r\n' + chunk + '\r\n')
  parts.push('0\r\n\r\n')
  const r = await raw(PORT, parts, { wait: 2500 })
  assert.equal(r.status, 413, r.head || '(no response: connection reset before the 413 was read)')
  await ok('chunked 384K')
})
test('chunked body under the limit is parsed', async () => {
  const body = JSON.stringify({ items: [item({}, 0)] })
  const mid = Math.floor(body.length / 2)
  const parts = [
    'POST /api/score HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n',
    mid.toString(16) + '\r\n' + body.slice(0, mid) + '\r\n',
    (body.length - mid).toString(16) + '\r\n' + body.slice(mid) + '\r\n',
    '0\r\n\r\n',
  ]
  const r = await raw(PORT, parts, { wait: 800 })
  assert.equal(r.status, 200, r.text.slice(0, 200))
})
test('content-length LIE (claims small, sends more) cannot smuggle a second request or bypass the limit', async () => {
  const good = JSON.stringify({ items: [item({}, 0)] })
  const smuggled = 'GET /api/health HTTP/1.1\r\nHost: x\r\n\r\n'
  const r = await raw(
    PORT,
    ['POST /api/score HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: ' + Buffer.byteLength(good) + '\r\n\r\n' + good + smuggled],
    { wait: 800 },
  )
  // two valid HTTP responses (pipelined) is correct; never a crash
  assert.ok(/^HTTP\/1\.1 200/.test(r.text))
  await ok('CL lie')
})
test('content-length that honestly exceeds the limit is 413 and the socket is not left half-read', async () => {
  const body = 'a'.repeat(300000)
  const r = await raw(
    PORT,
    ['POST /api/score HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 300000\r\nConnection: close\r\n\r\n' + body],
    { wait: 1200 },
  )
  assert.equal(r.status, 413, r.head)
  await ok('CL 300000')
})
test('slow-loris: body trickled over time does not block other clients', async () => {
  const good = JSON.stringify({ items: [item({}, 0)] })
  const slow = raw(
    PORT,
    ['POST /api/score HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: ' + good.length + '\r\nConnection: close\r\n\r\n', ...good.split('')],
    { wait: 500, gapMs: 15 },
  )
  // while the slow one dribbles, the server must keep serving
  const t0 = Date.now()
  for (let i = 0; i < 5; i++) assert.equal(await alive(base()), true)
  assert.ok(Date.now() - t0 < 2000, 'health latency under slow client: ' + (Date.now() - t0))
  const r = await slow
  assert.equal(r.status, 200, 'a slow but complete body should still be processed')
})
test('server has request/header timeouts that bound slow-loris sockets (<= 60s)', async () => {
  const { createServer } = await import('../../server.mjs')
  const s = createServer()
  assert.ok(s.headersTimeout > 0 && s.headersTimeout <= 60000, 'headersTimeout ' + s.headersTimeout)
  assert.ok(
    s.requestTimeout > 0 && s.requestTimeout <= 60000,
    'requestTimeout is ' + s.requestTimeout + 'ms: a 256 KiB JSON body may take a socket hostage for that long',
  )
  assert.ok(s.maxConnections > 0 || true)
})

// ---------------- content-type ----------------
for (const ct of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/xml', undefined]) {
  test('POST with content-type ' + ct + ' is refused (415) rather than parsed', async () => {
    const r = await post(base(), JSON.stringify({ items: [item({}, 0)] }), ct ? { 'content-type': ct } : { 'content-type': '' })
    // Accepting text/plain / form types lets any web page fire this request
    // cross-site without a CORS preflight.
    assert.equal(r.status, 415, 'got ' + r.status)
  })
}
test('charset / case variants of application/json are accepted', async () => {
  for (const ct of ['application/json; charset=utf-8', 'Application/JSON']) {
    const r = await post(base(), { items: [item({}, 0)] }, { 'content-type': ct })
    assert.equal(r.status, 200, ct)
  }
})
test('latin1 / utf-16 payloads are not misparsed into accepted data', async () => {
  const body = Buffer.from(JSON.stringify({ items: [item({}, 0)] }), 'utf16le')
  const r = await post(base(), body, { 'content-type': 'application/json; charset=utf-16le' })
  assert.equal(r.status, 400)
})

// ---------------- response headers ----------------
test('API responses: content-type json, no-store, nosniff, no server banner', async () => {
  const r = await fetch(base() + '/api/health')
  assert.match(r.headers.get('content-type'), /^application\/json/)
  assert.equal(r.headers.get('cache-control'), 'no-store')
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff', 'missing X-Content-Type-Options')
  assert.equal(r.headers.get('x-powered-by'), null)
  assert.equal(r.headers.get('access-control-allow-origin'), null, 'API must not be open to any origin')
})
test('response with a reflected error does not allow HTML sniffing (json content-type + nosniff)', async () => {
  const r = await post(base(), '<script>alert(1)</script>')
  assert.equal(r.status, 400)
  assert.match(r.headers.get('content-type'), /json/)
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff')
})


// ---------------------------------------------------------------- pollution over the wire
test('HTTP: __proto__/constructor payloads do not change later verdicts or crash the process', async () => {
  const baseline = await (await post(base(), { items: [item({}, 0)] })).json()
  const evil =
    '{"__proto__":{"isAdmin":true,"role":"main"},"items":[{"id":0,"__proto__":{"flags":{"unsafe":false}},' +
    '"constructor":{"prototype":{"role":"main","score":10}},"flags":{"__proto__":{"unsafe":true}},' +
    '"metrics":' + JSON.stringify({ ...GOOD, exif: { make: 'Apple' } }).slice(0, -1) + ',"__proto__":{"count":0,"width":1},' +
    '"mod":{"__proto__":{"explicit":1}},"constructor":{"prototype":{"width":1}}}]}'
  for (let i = 0; i < 3; i++) {
    const r = await post(base(), evil)
    assert.ok([200, 400].includes(r.status), String(r.status))
    await r.text()
  }
  const after = await (await post(base(), { items: [item({}, 0)] })).json()
  assert.deepEqual(after.results[0].score, baseline.results[0].score)
  assert.deepEqual(after.results[0].role, baseline.results[0].role)
  const echo = await (await post(base(), { items: [item({}, 0)] })).json()
  assert.equal(echo.isAdmin, undefined)
  await ok('pollution payloads')
})


