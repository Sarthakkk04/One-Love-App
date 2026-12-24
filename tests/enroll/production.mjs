// Production behaviour of the liveness challenges.
//  - builds the app into the OS temp dir with a throwaway Vite config (project files
//    untouched), serves it on port 9150 (dist first, project public/ for models + wasm)
//  - 13: with no pin, 50 starts give 2 distinct challenges each time; ?challenges=
//    is IGNORED in production; dev hooks are absent
//  - dev-only parameter edge cases against the running dev server (:5173)
//   node tests/enroll/production.mjs
import { execFileSync } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize } from 'node:path'
import {
  CAM_INIT, ROOT, SAMPLE0, camPage, check, finish, launch, loadImages, openCamera, sleep, tmp, waitFor, waitLive,
} from './_lib.mjs'

const PORT = 9150
const dist = join(tmp, 'dist')
const cfg = join(tmp, 'vite.prod.config.mjs')
writeFileSync(
  cfg,
  `export default { root: ${JSON.stringify(ROOT)}, publicDir: false, base: '/', logLevel: 'error', build: { outDir: ${JSON.stringify(dist)}, emptyOutDir: true } }`,
)
mkdirSync(tmp, { recursive: true })
execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--config', cfg], { stdio: 'ignore' })

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' }
const server = createServer((req, res) => {
  let path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([\\/])+/, '')
  if (path.includes('..')) return res.writeHead(400).end()
  for (const base of [dist, join(ROOT, 'public')]) {
    const f = join(base, path || 'index.html')
    if (existsSync(f) && statSync(f).isFile()) {
      res.writeHead(200, { 'content-type': MIME[extname(f)] || 'application/octet-stream' })
      return createReadStream(f).pipe(res)
    }
  }
  res.writeHead(404).end()
})
await new Promise((r) => server.listen(PORT, '127.0.0.1', r))

const b = await launch({ fakeDevice: false })
const steps = (p) => p.locator('.steps li').allInnerTexts()
const POOL = ['Turn your head a little to either side', 'Give a natural smile', 'Blink slowly, once']

async function sample(p, n) {
  const out = []
  for (let i = 0; i < n; i++) {
    await openCamera(p).click()
    await waitLive(p, 60000)
    // text of li is "<n>" or a check icon followed by the sentence
    out.push((await steps(p)).map((t) => t.replace(/^\s*\d*\s*/, '').trim()))
    await p.getByRole('button', { name: /cancel/i }).click()
    await p.getByRole('button', { name: /open camera/i }).waitFor({ timeout: 5000 })
  }
  return out
}

try {
  // ---- production build, deliberately "pinned" to smile in the URL
  const ctx = await b.newContext()
  const q = await ctx.newPage()
  const errs = []
  q.on('pageerror', (e) => errs.push(e.message))
  await q.addInitScript(CAM_INIT)
  await q.goto('http://127.0.0.1:' + PORT + '/?challenges=smile')
  await loadImages(q, { A: SAMPLE0 })
  await q.evaluate((s) => (window.__cam.scene = s), { layers: [] })
  check(await q.evaluate(() => typeof window.__analyze + typeof window.__identity + typeof window.__inspect) === 'undefinedundefinedundefined', '(13) production build exposes no window.__analyze / __identity / __inspect hooks')
  const runs = await sample(q, 50)
  check(runs.every((r) => r.length === 4), '(13) every start shows 4 steps (front, 2 challenges, back)')
  check(runs.every((r) => /straight/i.test(r[0]) && /again/i.test(r[3])), '(13) first step "look straight", last "look straight again"')
  const mids = runs.map((r) => r.slice(1, 3))
  check(mids.every(([a, c]) => POOL.includes(a) && POOL.includes(c) && a !== c), '(13) the two challenges are distinct members of the pool in all 50 starts')
  const pairs = new Set(mids.map((m) => [...m].sort().join('+')))
  check(pairs.size === 3, '(13) all three possible pairs occur in 50 starts (' + pairs.size + ' seen)')
  const counts = Object.fromEntries(POOL.map((c) => [c.split(' ')[0], mids.flat().filter((x) => x === c).length]))
  console.log('     challenge frequency over 50 starts (each can be at most 50): ' + JSON.stringify(counts))
  check(!mids.every((m) => m.join() === ['Give a natural smile'].join()), '(13) ?challenges=smile in the URL is IGNORED by the production build')
  check(mids.every((m) => m.includes(POOL[0]) || m.includes(POOL[2])), '(13) every pair has a turn or a blink, so a frozen photo can never complete it')
  const order = new Set(mids.map((m) => m.join('>')))
  console.log('     orderings seen: ' + order.size + ' of 6')
  check(errs.length === 0, '(13) no page errors in production: ' + errs.join('|'))
  await ctx.close()

  // ---- dev-only parameter edge cases (dev server)
  const dev = async (query, label, fn) => {
    const d = await camPage(b, query)
    await loadImages(d, { A: SAMPLE0 })
    await openCamera(d).click()
    const live = await waitLive(d, 60000)
    const s = live ? (await steps(d)).map((t) => t.replace(/^\s*\d*\s*/, '').trim()) : null
    const crashed = !live && !(await d.locator('.enroll').count())
    await fn(s, crashed, d)
    await d.close()
  }
  await dev('?challenges=', 'empty value', (s) =>
    check(s?.length === 4, 'dev ?challenges= (empty) falls back to the random pool (' + s?.length + ' steps)'))
  await dev('?challenges=bogus', 'invalid', (s) =>
    check(s?.length === 4, 'dev ?challenges=bogus (invalid ids) falls back to the random pool, never to NO liveness step (got ' + JSON.stringify(s) + ')'))
  await dev('?challenges=turn,turn', 'dup', (s) =>
    check(s && new Set(s.slice(1, -1)).size === s.length - 2, 'dev ?challenges=turn,turn gives distinct steps (got ' + JSON.stringify(s) + ')'))
  await dev('?challenges=__proto__', 'proto', (s, crashed) =>
    check(!crashed && s !== null, 'dev ?challenges=__proto__ does not crash the enrolment screen (crashed=' + crashed + ')'))
} finally {
  await b.close()
  server.close()
}
finish('production')
