// How the UI behaves when the scoring API is online, offline, failing, garbled,
// slow or hung. The API is mocked with page.route (the dev server has no /api).
// Run: node tests/ui/api.mjs   (dev server on :5173)
import { check, finish, step, launch, openApp, fixtures, input, resultsReady, summary, mockApi, realScore, unexpected, sleep, waitFor } from './_lib.mjs'

const b = await launch()
const p = await openApp(b)
const f = await fixtures(p)
const ONLINE = 'Scored by the DatePe scoring API.'
const OFFLINE = 'Scored in your browser (API offline).'
const startOver = async () => {
  await p.getByRole('button', { name: /start over/i }).click()
  await p.locator('.upload').waitFor()
}
const run = async (file) => {
  await input(p).setInputFiles(file)
  await resultsReady(p)
  return summary(p)
}

await step('online: text, request shape, no pixels', async () => {
  const n0 = p.log.api.length
  const s = await run(f.sample1)
  check(s.via === ONLINE, 'online text', s.via)
  check(p.log.api.length === n0 + 1, 'exactly one scoring request for one photo', p.log.api.length - n0)
  const req = p.log.api.at(-1)
  check(req.method === 'POST' && /\/api\/score$/.test(req.url), 'POST /api/score', req.url)
  const raw = JSON.stringify(req.body)
  check(raw.length < 8000, 'request is numbers only (small)', raw.length)
  check(!/blob:|data:image|base64|\/9j\//.test(raw), 'request carries no photo, URL or base64', raw.slice(0, 120))
  check(!('overlay' in req.body.items[0].metrics), 'overlay is stripped before sending')
  check(req.body.items[0].metrics.identity && typeof req.body.items[0].metrics.identity.distance === 'number', 'selfie distance is sent as a number')
  check(JSON.stringify(Object.keys(req.body.items[0]).sort()) === '["flags","id","metrics"]', 'item has id, metrics, flags only', Object.keys(req.body.items[0]))
  await startOver()
})

await step('offline (connection refused): local fallback text + warning', async () => {
  await mockApi(p, 'offline')
  const w0 = p.log.warnings.length
  const s = await run(f.sample1)
  check(s.via === OFFLINE, 'offline text', s.via)
  check(p.log.warnings.slice(w0).some((w) => /Scoring API unavailable/.test(w)), 'a console warning says the API was unavailable')
  const onlineScore = 8.5
  check(s.score === onlineScore, 'local score equals the online score for the same photo', s.score)
  check(/Matches your selfie/.test(s.chips), 'selfie chip still shown offline', s.chips)
  await startOver()
})

for (const mode of ['500', 'html', 'garbage', 'empty']) {
  await step('API ' + mode + ' -> falls back', async () => {
    await mockApi(p, mode)
    const s = await run(f.sample1)
    check(s.via === OFFLINE, mode + ': shown as scored in the browser', s.via)
    check(s.score === 8.5 && /Matches your selfie/.test(s.chips), mode + ': result is still correct', s)
    await startOver()
  })
}

await step('API {"results":[]} must not be labelled as scored by the API', async () => {
  await mockApi(p, 'noresults')
  const s = await run(f.sample1)
  check(s.via === OFFLINE, 'an API that returned no results for the photo is not credited with the score', s.via)
  check(s.score > 0, 'a score is still shown', s.score)
  await startOver()
})

await step('malformed but valid-JSON results do not blank the page', async () => {
  for (const [label, payload] of [
    ['score is a string', { results: [{ id: 0, score: 'abc' }] }],
    ['rows is null', { results: [{ id: 0, rows: null }] }],
    ['results is not an array', { results: { id: 0 } }],
    ['integrity missing', { results: [{ id: 0, integrity: null }] }],
    ['null entry', { results: [null] }],
  ]) {
    await mockApi(p, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) }))
    const pe0 = p.log.pageErrors.length
    await input(p).setInputFiles(f.sample1)
    const shown = await waitFor(async () => (await p.locator('article.active').count()) || (await p.locator('.upload [role=alert]').count()), 60000)
    await sleep(500)
    const root = await p.evaluate(() => document.getElementById('root').innerText.length)
    check(root > 50 && p.log.pageErrors.length === pe0, label + ': the app still renders (no white screen, no uncaught error)', { rootChars: root, pageErrors: p.log.pageErrors.slice(pe0) })
    if (root <= 50) await p.reload()
    else if (await p.locator('article.active').count()) await startOver()
  }
})

await step('a slow API (6 s) still ends in a result and a correct label', async () => {
  await mockApi(p, async (route, req, body) => {
    await sleep(6000)
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(realScore(body)) })
  })
  const t0 = Date.now()
  await input(p).setInputFiles(f.sample1)
  await p.locator('.progress').waitFor({ timeout: 10000 })
  await resultsReady(p)
  const s = await summary(p)
  check(s.via === ONLINE && Date.now() - t0 >= 6000, 'the app waited for the slow answer', { ms: Date.now() - t0, via: s.via })
  await startOver()
})

await step('a HUNG API must not trap the user on the spinner forever', async () => {
  let release
  const gate = new Promise((r) => (release = r))
  await mockApi(p, async (route) => {
    await gate
    await route.abort('failed').catch(() => {})
  })
  await input(p).setInputFiles(f.sample1)
  const got = await waitFor(async () => (await p.locator('article.active').count()) > 0, 25000)
  check(got, 'within 25 s of a server that never answers the app falls back to local scoring (a request timeout)')
  if (!got) {
    check(await p.locator('.progress').isVisible().catch(() => false), '(observed) the progress panel is still spinning with no way to cancel')
    check((await p.locator('.tabs button').first().isDisabled().catch(() => false)), '(observed) tabs are disabled while hung')
  }
  release()
  await waitFor(async () => (await p.locator('article.active').count()) > 0, 20000)
  if (await p.locator('article.active').count()) await startOver()
  else await p.reload()
})

await step('API 400 for a photo the server refuses: local fallback', async () => {
  await mockApi(p, (route) => route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"bad image size"}' }))
  const s = await run(f.sample1)
  check(s.via === OFFLINE, '400 -> local', s.via)
  await startOver()
  await mockApi(p, 'online')
})

await step('API recovers: next upload is online again', async () => {
  await mockApi(p, 'offline')
  let s = await run(f.sample0)
  check(s.via === OFFLINE, 'offline first')
  await startOver()
  await mockApi(p, 'online')
  s = await run(f.sample0)
  check(s.via === ONLINE, 'online again after recovery', s.via)
  await startOver()
})

const u = unexpected(p, [/Failed to load resource/, /the server responded with a status of/])
check(u.pageErrors.length === 0, 'no uncaught page errors', u.pageErrors)
check(u.errors.length === 0, 'no unexpected console errors', u.errors)
check(u.warnings.length === 0, 'no unexpected console warnings', u.warnings)
check(p.log.external.length === 0, 'zero external requests', p.log.external)
await b.close()
finish('api')
