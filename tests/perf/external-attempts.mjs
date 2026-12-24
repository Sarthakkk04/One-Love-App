// The README and smoke test promise "zero external requests". Chrome's CSP
// (meta tag in index.html) is what actually enforces that for MediaPipe: after
// ~20 s of continuous detection the tasks-vision bundle tries to POST usage logs to
// https://odml.pa.googleapis.com/v1/log. CSP blocks it, but the app is trying.
// This test runs sustained detection (the enrolment workload) and fails if the page
// ATTEMPTS any non-local network request (seen as CSP violations, console errors or
// request events). Dev server; ~90 s.
import { launch, kill, openApp, makeImage, reporter, selfieRef, sample, sleep } from './_lib.mjs'

const R = reporter('external-attempts')
const browser = await launch()
try {
  const { ctx, page } = await openApp(browser, { reference: selfieRef() })
  const attempts = []
  const t0 = Date.now()
  page.on('console', (m) => {
    const t = m.text()
    const url = t.match(/https?:\/\/(?!127\.0\.0\.1|localhost)[^\s'"]+/)?.[0]
    if (url) attempts.push({ s: Math.round((Date.now() - t0) / 1000), url, via: 'console' })
  })
  page.on('request', (r) => {
    if (!/^(http:\/\/127\.0\.0\.1|ws:\/\/127\.0\.0\.1|blob:|data:)/.test(r.url())) attempts.push({ s: Math.round((Date.now() - t0) / 1000), url: r.url(), via: 'request' })
  })
  page.on('requestfailed', (r) => {
    if (!/^(http:\/\/127\.0\.0\.1|blob:|data:)/.test(r.url())) attempts.push({ s: Math.round((Date.now() - t0) / 1000), url: r.url(), via: 'requestfailed' })
  })
  await page.evaluate(async (b64) => {
    const img = new Image()
    img.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/jpeg' }))
    await img.decode()
    const cv = document.createElement('canvas')
    cv.width = 640
    cv.height = 480
    cv.getContext('2d').drawImage(img, 60, 240, 440, 330, 0, 0, 640, 480)
    window.__frame = cv
  }, sample(0).toString('base64'))
  // enrolment-like workload: inspect() every ~130 ms for up to 100 s, stop early on first attempt
  const end = Date.now() + 100000
  let calls = 0
  while (Date.now() < end && !attempts.length) {
    calls += await page.evaluate(async () => {
      for (let i = 0; i < 40; i++) await window.__inspect(window.__frame, false)
      return 40
    })
  }
  await sleep(1500)
  console.log('INFO inspections run:', calls, 'seconds:', Math.round((Date.now() - t0) / 1000), 'attempts:', JSON.stringify(attempts))
  R.check(attempts.length === 0, 'sustained face detection makes no attempt to reach an external host', attempts.map((a) => `${a.url} (${a.via}, +${a.s}s)`).join('; '))
  await ctx.close()
} finally {
  await kill(browser)
}
R.done()
