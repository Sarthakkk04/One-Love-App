// Regenerates fixtures/selfie.json: the face descriptor of public/sample0.jpg,
// used by smoke.mjs as a stand-in for a completed live-selfie check (a script
// cannot pass random liveness prompts). Needs the dev server on :5173.
import { chromium } from 'playwright'
import { readFileSync, writeFileSync } from 'node:fs'
const b = await chromium.launch({ channel: 'chrome' })
const p = await b.newPage()
await p.goto('http://127.0.0.1:5173/')
await p.waitForFunction(() => window.__prints)
const url = 'data:image/jpeg;base64,' + readFileSync('public/sample0.jpg').toString('base64')
const [print] = await p.evaluate(async (u) => {
  const bin = atob(u.slice(u.indexOf(',') + 1))
  const arr = Uint8Array.from(bin, (c) => c.charCodeAt(0))
  return window.__prints(URL.createObjectURL(new Blob([arr], { type: 'image/jpeg' })))
}, url)
writeFileSync('fixtures/selfie.json', JSON.stringify({ descriptors: [print] }))
console.log('wrote fixtures/selfie.json (' + print.length + ' numbers)')
await b.close()
