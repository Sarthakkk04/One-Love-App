// Diagnostic: after N upload -> Start over cycles on the production bundle, take a
// V8 heap snapshot and print the retaining path of detached DOM nodes.
import { build, serve } from './_build.mjs'
import { launch, kill, selfieRef, sample } from './_lib.mjs'

const b = build()
const srv = await serve(b.dist, 9203)
const browser = await launch()
const ctx = await browser.newContext()
await ctx.addInitScript((d) => localStorage.setItem('datepe.identity.v2', JSON.stringify({ descriptors: d })), selfieRef())
const page = await ctx.newPage()
await page.goto('http://127.0.0.1:9203/')
await page.getByText('Verified with your live selfie').waitFor({ timeout: 30000 })
const input = page.locator('input[type=file]')
for (let i = 0; i < 4; i++) {
  await input.setInputFiles({ name: 'p.jpg', mimeType: 'image/jpeg', buffer: sample(i % 3) })
  await page.locator('article.active').waitFor({ timeout: 120000 })
  await page.getByRole('button', { name: /start over/i }).click()
  await page.getByText('Verified with your live selfie').waitFor()
}
const s = await ctx.newCDPSession(page)
await s.send('HeapProfiler.enable')
for (let i = 0; i < 3; i++) await s.send('HeapProfiler.collectGarbage')
let chunks = []
s.on('HeapProfiler.addHeapSnapshotChunk', (e) => chunks.push(e.chunk))
await s.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false })
const snap = JSON.parse(chunks.join(''))
chunks = []
const { node_fields: nf, edge_fields: ef, node_types: nt, edge_types: et } = snap.snapshot.meta
const N = nf.length, E = ef.length
const nodes = snap.nodes, edges = snap.edges, strings = snap.strings
const count = nodes.length / N
const typeOf = (i) => nt[0][nodes[i * N + nf.indexOf('type')]]
const nameOf = (i) => strings[nodes[i * N + nf.indexOf('name')]]
const ecount = (i) => nodes[i * N + nf.indexOf('edge_count')]
// forward edges + reverse index
const first = new Uint32Array(count + 1)
for (let i = 0, e = 0; i < count; i++) { first[i] = e; e += ecount(i) }
first[count] = edges.length / E
const rev = Array.from({ length: count }, () => [])
for (let i = 0; i < count; i++)
  for (let e = first[i]; e < first[i + 1]; e++) {
    const type = et[0][edges[e * E + ef.indexOf('type')]]
    if (type === 'weak') continue
    const to = edges[e * E + ef.indexOf('to_node')] / N
    const nm = type === 'element' || type === 'hidden' ? edges[e * E + ef.indexOf('name_or_index')] : strings[edges[e * E + ef.indexOf('name_or_index')]]
    rev[to].push([i, type, nm])
  }
const detached = []
const dI = nf.indexOf('detachedness')
for (let i = 0; i < count; i++) if (nodes[i * N + dI] === 2) detached.push(i)
const tally = {}
for (const i of detached) tally[nameOf(i)] = (tally[nameOf(i)] || 0) + 1
console.log('detached nodes by type', tally)
// BFS from a detached <img> back to a root
const pathTo = (target) => {
  const prev = new Map([[target, null]])
  const q = [target]
  while (q.length) {
    const n = q.shift()
    if (nameOf(n) === '(GC roots)' || typeOf(n) === 'synthetic' && n === 0) {
      const p = []
      for (let c = n; c !== null; c = prev.get(c)?.[0] ?? null) p.push(prev.get(c) ? `${nameOf(c).slice(0, 40)} <-[${prev.get(c)[1]}:${prev.get(c)[2]}]-` : nameOf(c).slice(0, 40))
      return p
    }
    for (const [from, type, nm] of rev[n]) if (!prev.has(from)) { prev.set(from, [n, type, nm]); q.push(from) }
  }
  return null
}
const img = detached.find((i) => /Image|<img/i.test(nameOf(i)))
console.log('sample detached node:', img != null ? nameOf(img) : none())
function none() { return 'none' }
if (img != null) {
  // walk back (shortest path, skipping the DOM-internal parent/child chain edges)
  const prev = new Map([[img, null]])
  const q = [img]
  let found = null
  while (q.length && !found) {
    const n = q.shift()
    if (typeOf(n) === 'synthetic' && /GC roots|\(Strong roots\)|Global handles/.test(nameOf(n))) { found = n; break }
    for (const [from, type, nm] of rev[n]) if (!prev.has(from)) { prev.set(from, [n, type, nm]); q.push(from) }
  }
  const path = []
  for (let c = found; c != null; ) { const p = prev.get(c); path.push(`${typeOf(c)}:${nameOf(c).slice(0, 60)}${p ? `  --${p[1]}:${p[2]}-->` : ''}`); c = p ? p[0] : null }
  console.log(path.join('\n'))
}
await kill(browser)
await srv.close()

