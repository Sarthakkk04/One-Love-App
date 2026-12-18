import { chromium } from 'playwright'
const b = await chromium.launch({ channel: 'chrome' })
const p = await b.newPage()
p.on('pageerror', e => console.log('ERR', e.message))
p.on('console', m => { if (m.type()==='error') console.log('CONSOLE', m.text()) })
await p.goto('http://127.0.0.1:5173/')
for (const f of process.argv.slice(2)) {
  const r = await p.evaluate(async (f) => { const m = await window.__analyze(f); return m }, f)
  const o = {}; for (const [k,v] of Object.entries(r)) o[k] = typeof v === 'number' ? +v.toFixed(3) : v
  delete o.overlay
  console.log(f, JSON.stringify(o))
}
await b.close()
