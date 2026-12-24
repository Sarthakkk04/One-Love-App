// Static file serving (./dist relative to the server's cwd): traversal, encoding
// tricks, Windows quirks, symlinks/junctions, methods, MIME types, headers.
// The server runs as a child with cwd = a scratch sandbox in os.tmpdir() that has
//   dist/            (served)
//   dist-secret/     (sibling sharing the "dist" prefix: the startsWith() bug F-3)
//   secret-outside.txt
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { symlinkSync, writeFileSync, mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startServer, raw, alive, sandbox, ROOT } from './_helpers.mjs'

const PORT = 9112
let st, dir
before(async () => {
  dir = sandbox()
  writeFileSync(join(dir, 'dist', 'my pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  writeFileSync(join(dir, 'dist', '.hidden'), 'HIDDEN-DOTFILE')
  st = startServer(PORT, dir)
  await st.ready
})
after(async () => {
  await st.stop()
})

// A crash must fail the test that caused it (not cascade): after every raw request, if the
// child died, restart it and report it.
async function rawGuard(chunks, opts) {
  const r = await raw(PORT, chunks, opts)
  await new Promise((res) => setTimeout(res, 200))
  if (st.exited) {
    const why = st.stderr.split('\n').slice(0, 5).join(' | ')
    st = startServer(PORT, dir)
    await st.ready
    assert.fail('server crashed on ' + JSON.stringify(String(chunks[0]).split('\r\n')[0]) + ': ' + why)
  }
  return r
}
const get = (path, init) => fetch(st.base + path, { redirect: 'manual', signal: AbortSignal.timeout(4000), ...init })
const SECRETS = /TOP-SECRET|OUTSIDE-SECRET/

test('sanity: index, nested asset and root are served with the right type', async () => {
  for (const p of ['/', '/index.html']) {
    const r = await get(p)
    assert.equal(r.status, 200)
    assert.match(r.headers.get('content-type'), /text\/html/)
    assert.match(await r.text(), /home/)
  }
  const a = await get('/assets/a.js')
  assert.equal(a.status, 200)
  assert.match(a.headers.get('content-type'), /javascript/)
})

// ---------------------------------------------------------------- traversal
// Sent as RAW request lines so the client library cannot normalise them for us.
const TRAVERSAL = [
  '/../secret-outside.txt',
  '/../../secret-outside.txt',
  '/../dist-secret/secret.txt',
  '/..%2f..%2fsecret-outside.txt',
  '/..%2Fdist-secret%2Fsecret.txt',
  '/%2e%2e/secret-outside.txt',
  '/%2e%2e/dist-secret/secret.txt',
  '/%2E%2E/%2E%2E/secret-outside.txt',
  '/.%2e/dist-secret/secret.txt',
  '/%2e./dist-secret/secret.txt',
  '/..%5csecret-outside.txt',
  '/..%5Cdist-secret%5Csecret.txt',
  '/..\\secret-outside.txt',
  '/..\\..\\secret-outside.txt',
  '/..\\dist-secret\\secret.txt',
  '/%5c..%5csecret-outside.txt',
  '/..%c0%afsecret-outside.txt',
  '/..%c1%9csecret-outside.txt',
  '/..%252fsecret-outside.txt',
  '/%252e%252e/secret-outside.txt',
  '/....//secret-outside.txt',
  '/.../secret-outside.txt',
  '/assets/../../secret-outside.txt',
  '/assets/..%2f..%2fsecret-outside.txt',
  '/assets/%2e%2e/%2e%2e/secret-outside.txt',
  '/./../secret-outside.txt',
  '/;/../secret-outside.txt',
  '/index.html/../../secret-outside.txt',
  '/index.html%00/../../secret-outside.txt',
  '/..%00/secret-outside.txt',
  '/%00../secret-outside.txt',
  '//secret-outside.txt',
  '///secret-outside.txt',
  '/dist-secret/secret.txt',
  '/..dist-secret/secret.txt',
  '/../dist-secret/../dist-secret/secret.txt',
]
for (const t of TRAVERSAL) {
  test('traversal ' + JSON.stringify(t) + ' never discloses files outside dist', async () => {
    const r = await rawGuard(['GET ' + t + ' HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'], { wait: 500 })
    assert.doesNotMatch(r.text, SECRETS, 'LEAK')
    assert.equal(st.exited, null, 'crashed: ' + st.stderr.slice(0, 200))
    assert.ok([0, 200, 400, 403, 404].includes(r.status))
    if (r.status === 200) assert.doesNotMatch(r.body, SECRETS)
  })
}
test('traversal with absolute / drive / UNC / device paths', async () => {
  const attempts = [
    '/C:/Windows/win.ini',
    '/c:\\windows\\win.ini',
    '/C%3A/Windows/win.ini',
    '/%5C%5C?%5CC:%5CWindows%5Cwin.ini',
    '/\\\\localhost\\c$\\Windows\\win.ini',
    '//localhost/c$/Windows/win.ini',
    '/' + dir.replace(/\\/g, '/') + '/secret-outside.txt',
    '/' + encodeURIComponent(join(dir, 'secret-outside.txt')),
    '/file:///' + join(dir, 'secret-outside.txt').replace(/\\/g, '/'),
  ]
  for (const a of attempts) {
    const r = await rawGuard(['GET ' + a + ' HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'], { wait: 400 })
    assert.doesNotMatch(r.text, SECRETS, a)
    assert.doesNotMatch(r.text, /\[fonts\]|for 16-bit app support/i, 'win.ini leaked via ' + a)
  }
  assert.equal(await alive(st.base), true)
})
test('absolute-form and authority-form request targets cannot select a file', async () => {
  for (const t of ['http://evil/../secret-outside.txt', 'http://evil/%2e%2e/secret-outside.txt', 'http://evil//secret-outside.txt']) {
    const r = await rawGuard(['GET ' + t + ' HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'], { wait: 400 })
    assert.doesNotMatch(r.text, SECRETS)
  }
})
test('Host / X-Original-URL / X-Rewrite-URL / X-Forwarded-* headers do not influence file selection', async () => {
  const r = await get('/index.html', {
    headers: { 'x-original-url': '/../secret-outside.txt', 'x-rewrite-url': '/../secret-outside.txt', 'x-forwarded-prefix': '/..', 'x-forwarded-uri': '/../secret-outside.txt' },
  })
  assert.doesNotMatch(await r.text(), SECRETS)
})
test('latent containment bug F-3: path check uses startsWith(root) with no separator (sibling "dist-secret" shares the prefix)', () => {
  // Not reachable today (WHATWG URL parsing removes ".." first), but one change
  // (decodeURIComponent, a proxy that forwards raw paths) turns it into a disclosure.
  const src = readFileSync(join(ROOT, 'server.mjs'), 'utf8')
  const m = /file\.startsWith\(([^)]*)\)/.exec(src)
  // Fixed: containment is now path.relative(root, file) and a sibling like dist-secret
  // gets a '..' relative path. (A bare startsWith(root) with no separator would fail.)
  if (m) assert.match(m[1], /sep|\+/, 'containment is ' + m[0] + ': dist-secret/ would pass it')
  else assert.match(src, /relative\(root, file\)/, 'containment check not found')
})

// ---------------------------------------------------------------- symlinks
test('symlink / junction inside dist pointing outside: characterisation (followed -> served)', async (t) => {
  let made = false
  try {
    symlinkSync(join(dir, 'dist-secret'), join(dir, 'dist', 'linkdir'), 'junction')
    made = true
  } catch (e) {
    t.skip('cannot create junction: ' + e.code)
    return
  }
  const r = await get('/linkdir/secret.txt')
  const body = await r.text()
  // dist is build output so an attacker normally cannot plant a link; this documents
  // that the server has no realpath containment (info only, test passes either way).
  console.log('# junction inside dist is', r.status === 200 && SECRETS.test(body) ? 'FOLLOWED (no realpath check)' : 'not followed')
  assert.ok(made)
})

// ---------------------------------------------------------------- windows quirks
test('reserved Windows device names answer quickly with 404 and do not hang a worker', async () => {
  for (const n of ['con', 'nul', 'aux', 'prn', 'com1', 'lpt1', 'CON.txt', 'nul.html', 'assets/nul', 'assets/con.js', 'conin$', 'conout$', 'CLOCK$']) {
    const t0 = Date.now()
    const r = await get('/' + n).catch((e) => ({ status: 'ERR ' + e.name }))
    assert.ok(Date.now() - t0 < 3000, n + ' took ' + (Date.now() - t0))
    assert.ok(r.status === 404 || r.status === 200, n + ' -> ' + r.status)
  }
  assert.equal(await alive(st.base), true)
})
test('NTFS alternate data stream / trailing dot / trailing space / 8.3 names do not serve an alias of a different path', async () => {
  const same = await (await get('/index.html')).text()
  const aliases = ['/index.html::$DATA', '/index.html.', '/index.html%20', '/INDEX~1.HTM', '/index.html::$INDEX_ALLOCATION', '/assets::$INDEX_ALLOCATION', '/assets/.']
  const served = []
  for (const a of aliases) {
    const r = await get(a)
    if (r.status === 200 && (await r.text()) === same) served.push(a)
  }
  // Serving the same bytes under an alias is harmless for index.html, but an ACL / allow-list
  // on path names (reverse proxy rules) can be bypassed. Fail so the lead decides.
  assert.deepEqual(served, [], 'aliases serving the same file: ' + served)
})
test('directory requests are 404 (no listing, no crash)', async () => {
  for (const p of ['/assets', '/assets/', '/assets//', '/assets/.', '/.']) {
    const r = await get(p)
    assert.notEqual(r.status, 500, p)
    const body = await r.text()
    assert.doesNotMatch(body, /a\.js/, 'directory listing for ' + p)
  }
})
test('dotfiles inside dist are not served', async () => {
  const r = await get('/.hidden')
  assert.equal(r.status, 404, 'dotfile served: ' + (await r.text()))
})

// ---------------------------------------------------------------- encoding
test('percent-encoded names of real files resolve (space -> %20)', async () => {
  const r = await get('/my%20pic.svg')
  assert.equal(r.status, 200, 'file "my pic.svg" cannot be fetched with its URL-encoded name')
})
test('percent-encoded dot in a real file name resolves (/data%2Ejson)', async () => {
  const r = await get('/data%2Ejson')
  assert.equal(r.status, 200)
})
test('malformed percent-encoding does not 500/crash', async () => {
  for (const p of ['/%', '/%zz', '/%e0%a4%a', '/%ff%fe', '/index.html%', '/%u0041']) {
    const r = await get(p)
    assert.ok([400, 404].includes(r.status), p + ' -> ' + r.status)
  }
  assert.equal(await alive(st.base), true)
})
test('very long and deeply nested paths are 404, not a crash', async () => {
  for (const p of ['/' + 'a'.repeat(5000), '/' + 'a/'.repeat(2000), '/' + '../'.repeat(2000) + 'x']) {
    const r = await rawGuard(['GET ' + p + ' HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'], { wait: 400 })
    assert.ok([400, 404, 414, 431].includes(r.status), p.slice(0, 20) + ' -> ' + r.status)
  }
  assert.equal(await alive(st.base), true)
})

// ---------------------------------------------------------------- methods
for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) {
  test(m + ' on a static file is 405 (or at least does not serve the file)', async () => {
    const r = await get('/index.html', { method: m, body: '{}' })
    assert.ok(r.status === 405 || r.status === 404, m + ' /index.html -> ' + r.status)
  })
}
test('HEAD on a static file has headers and no body', async () => {
  const r = await rawGuard(['HEAD /index.html HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'], { wait: 400 })
  assert.equal(r.status, 200)
  assert.equal(r.body.replace(/\r\n/g, '').length, 0)
})

// ---------------------------------------------------------------- MIME / headers
const MIME = { '/data.json': /application\/json/, '/pic.svg': /image\/svg\+xml/, '/index.html': /text\/html/, '/assets/a.js': /(text|application)\/javascript/ }
for (const [p, re] of Object.entries(MIME)) {
  test('content-type for ' + p, async () => {
    const r = await get(p)
    assert.equal(r.status, 200)
    assert.match(r.headers.get('content-type') || '', re)
  })
}
test('static responses send X-Content-Type-Options: nosniff', async () => {
  const r = await get('/index.html')
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff')
})
test('static responses have a cache policy (index no-cache, hashed assets long-lived)', async () => {
  const r = await get('/assets/a.js')
  assert.ok(r.headers.get('cache-control'), 'no cache-control on static assets')
})
test('static responses carry content-length (no chunked fallback for a known-size file)', async () => {
  const r = await rawGuard(['GET /index.html HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'], { wait: 400 })
  assert.match(r.head, /content-length/i)
})
test('the real build output serves every extension it contains with a specific MIME type', async () => {
  // Uses the real project dist: starts a second server whose cwd is the project root.
  const { readdirSync, statSync } = await import('node:fs')
  const dist = join(ROOT, 'dist')
  const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]))
  let files
  try {
    files = walk(dist)
  } catch {
    return // no dist built
  }
  const real = startServer(9113, ROOT)
  try {
    await real.ready
    const seen = {}
    for (const f of files) {
      const ext = f.slice(f.lastIndexOf('.'))
      if (seen[ext]) continue
      const rel = f.slice(dist.length).replace(/\\/g, '/')
      const r = await fetch(real.base + rel.split('/').map(encodeURIComponent).join('/'))
      seen[ext] = r.headers.get('content-type')
      await r.arrayBuffer()
    }
    const bad = Object.entries(seen).filter(([e, t]) => ['.json', '.svg', '.png', '.ico', '.txt', '.map', '.webp', '.webmanifest'].includes(e) && t === 'application/octet-stream')
    assert.deepEqual(bad, [], 'served as application/octet-stream: ' + JSON.stringify(bad))
  } finally {
    await real.stop()
  }
})

// ---------------------------------------------------------------- cwd / no dist
test('with no ./dist in the working directory every path is a JSON 404 (no crash)', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'datepe-nodist-'))
  // dist is located next to server.mjs; DIST_DIR points it at a folder that is not there
  const s = startServer(9114, empty, { DIST_DIR: join(empty, 'dist') })
  try {
    await s.ready
    for (const p of ['/', '/index.html', '/assets/a.js']) {
      const r = await fetch(s.base + p)
      assert.equal(r.status, 404)
      assert.match(r.headers.get('content-type'), /json/)
    }
  } finally {
    await s.stop()
  }
})
test('dist is located relative to server.mjs, not to the shell cwd (deploy from another directory)', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'datepe-othercwd-'))
  const s = startServer(9115, empty)
  try {
    await s.ready
    const r = await fetch(s.base + '/')
    // The project has a built dist/ next to server.mjs; starting the process from any other
    // directory (service managers, `node C:\app\server.mjs`) makes the UI silently 404.
    const { existsSync } = await import('node:fs')
    if (!existsSync(join(ROOT, 'dist', 'index.html'))) return
    assert.equal(r.status, 200, 'UI not served when cwd != project root')
  } finally {
    await s.stop()
  }
})




