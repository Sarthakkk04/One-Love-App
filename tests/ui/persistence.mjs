// Verified-state persistence: reload, "Redo the selfie check", two tabs on the
// same localStorage, corrupted storage, camera error messages, Back button.
// Run: node tests/ui/persistence.mjs   (dev server on :5173)
import { check, finish, step, launch, openApp, fixtures, input, resultsReady, summary, mockApi, unexpected, sleep, waitFor, KEY, SELFIE, URL_DEV } from './_lib.mjs'

const b = await launch()
const p = await openApp(b)
const f = await fixtures(p)
const stored = (pg = p) => pg.evaluate((k) => localStorage.getItem(k), KEY)
const verified = (pg = p) => pg.getByText('Verified with your live selfie').isVisible().catch(() => false)
const enrollCard = (pg = p) => pg.getByText('Verify it’s you, once').isVisible().catch(() => false)

await step('reload keeps the verified state, results are not persisted', async () => {
  check(await verified(), 'verified before reload')
  await p.reload()
  check(await verified(), 'verified after reload')
  const raw = JSON.parse(await stored())
  check(Array.isArray(raw.descriptors) && raw.descriptors.length >= 1 && raw.descriptors[0].length === 128, 'stored value is descriptors only (128 numbers each)', Object.keys(raw))
  await input(p).setInputFiles(f.sample1)
  await resultsReady(p)
  await p.reload()
  check(await verified(), 'still verified after reloading on the results page')
  check((await p.locator('article').count()) === 0, 'the report is not persisted (photos are never stored)')
  const ls = await p.evaluate(() => Object.keys(localStorage))
  check(JSON.stringify(ls) === JSON.stringify([KEY]), 'localStorage holds only the identity key', ls)
  const ss = await p.evaluate(() => [Object.keys(sessionStorage).length, document.cookie])
  check(ss[0] === 0 && ss[1] === '', 'no sessionStorage or cookies', ss)
  const idb = await p.evaluate(async () => (indexedDB.databases ? (await indexedDB.databases()).map((d) => d.name) : []))
  console.log('   indexedDB databases:', JSON.stringify(idb))
  check(!idb.some((n) => /photo|image|selfie|identity/i.test(n)), 'no photo/identity database in IndexedDB', idb)
})

await step('Redo the selfie check', async () => {
  await p.getByRole('button', { name: 'Redo the selfie check' }).click()
  check(await enrollCard(), 'the selfie card is shown again')
  check((await stored()) === null, 'stored descriptors are removed')
  check(!(await verified()), 'verified banner is gone')
  check((await p.locator('button.drop').count()) === 0, 'the file drop zone is gone while unverified')
  check((await input(p).count()) === 1, 'the hidden file input is still in the DOM')
  // the hidden input must still refuse real photos while unverified
  await input(p).setInputFiles(f.sample1)
  await p.locator('.upload [role=alert]').waitFor()
  check(/Verify with a live selfie first/.test(await p.locator('.upload [role=alert]').innerText()), 'a photo is refused with the verify-first message')
  check((await p.locator('article').count()) === 0 && !(await p.locator('.progress').count()), 'nothing was analysed')
  const live = await p.evaluate(() => window.__liveUrls.size)
  check(live === 0, 'the refused photo\'s object URL was revoked', live)
  // samples still work while unverified (they skip the selfie)
  await p.getByRole('button', { name: /Try an AI sample/ }).click()
  await resultsReady(p)
  check(!/selfie/i.test(await p.locator('.chips').first().innerText()), 'an AI sample works without a selfie and shows no selfie chip')
  await p.getByRole('button', { name: /start over/i }).click()
  check(await enrollCard(), 'back to the selfie card after the sample')
})

await step('camera errors: messages and retry label', async () => {
  const cases = [
    ['NotAllowedError', /Camera access was blocked/],
    ['NotFoundError', /No camera was found/],
    ['NotReadableError', /camera could not be started|Could not start video source|scripted|in use by another app/i],
    ['__none__', /This browser cannot open the camera/],
  ]
  for (const [name, re] of cases) {
    await p.evaluate((name) => {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value:
          name === '__none__'
            ? undefined
            : {
                getUserMedia: async () => {
                  const e = new Error('scripted ' + name)
                  e.name = name
                  throw e
                },
              },
      })
    }, name)
    await p.getByRole('button', { name: /open camera|try again/i }).click()
    await p.locator('.enroll [role=alert]').waitFor({ timeout: 5000 })
    const msg = await p.locator('.enroll [role=alert]').innerText()
    check(re.test(msg), name + ': message "' + msg + '"')
    check(/Try again/.test(await p.locator('.enroll button.primary').innerText()), name + ': the button now says Try again')
    check(await p.locator('.enroll button.primary').isEnabled(), name + ': the button is enabled')
    check(!(await verified()), name + ': never verified by a failed camera')
  }
  check((await stored()) === null, 'nothing stored after failed camera attempts')
})

await step('two tabs share localStorage', async () => {
  const ctx = p.context()
  const tabB = await ctx.newPage()
  tabB.log = { api: [], pageErrors: [], errors: [], warnings: [], external: [], failed: [] }
  tabB.on('pageerror', (e) => tabB.log.pageErrors.push(String(e.message)))
  await mockApi(tabB, 'online')
  await tabB.goto(URL_DEV)
  check(await enrollCard(tabB), 'tab B (opened while unverified) shows the selfie card')
  // seed through tab A, as a finished selfie check would
  await p.evaluate(([k, d]) => localStorage.setItem(k, JSON.stringify({ descriptors: d })), [KEY, SELFIE.descriptors])
  await sleep(500)
  const bNow = await verified(tabB)
  check(bNow, 'tab B notices that the other tab has verified (storage event) without a reload', { verified: bNow, card: await enrollCard(tabB) })
  await tabB.reload()
  check(await verified(tabB), 'after a reload tab B is verified')
  // Redo in tab B, then upload in tab A (still holding the old descriptors in memory)
  await p.reload()
  check(await verified(p), 'tab A verified')
  await tabB.getByRole('button', { name: 'Redo the selfie check' }).click()
  check((await stored(tabB)) === null, 'tab B cleared the stored selfie')
  await sleep(300)
  const aStale = await verified(p)
  check(!aStale, 'tab A must not keep the cleared selfie: it still shows Verified and would match photos against a selfie the user deleted', { aStillVerified: aStale })
  if (aStale) {
    await input(p).setInputFiles(f.sample1)
    await resultsReady(p)
    const s = await summary(p)
    check(!/Matches your selfie/.test(s.chips), 'tab A analysed a photo against the deleted selfie', s.chips)
    await p.getByRole('button', { name: /start over/i }).click()
  }
  check(tabB.log.pageErrors.length === 0, 'no page errors in tab B', tabB.log.pageErrors)
  await tabB.close()
  await p.reload()
  await p.evaluate(([k, d]) => localStorage.setItem(k, JSON.stringify({ descriptors: d })), [KEY, SELFIE.descriptors])
  await p.reload()
})

await step('corrupted or forged localStorage', async () => {
  const good = SELFIE.descriptors
  const bad = [
    ['empty string', ''],
    ['the word null', 'null'],
    ['broken JSON', '{bad'],
    ['an array', '[]'],
    ['descriptors: []', JSON.stringify({ descriptors: [] })],
    ['descriptors: "x"', JSON.stringify({ descriptors: 'x' })],
    ['descriptors: [[]]', JSON.stringify({ descriptors: [[]] })],
  ]
  for (const [label, val] of bad) {
    await p.evaluate(([k, v]) => localStorage.setItem(k, v), [KEY, val])
    await p.reload()
    check(await enrollCard(), label + ': treated as not verified (selfie card, no crash)', { verified: await verified() })
  }
  check(p.log.pageErrors.length === 0, 'no page errors from corrupted storage', p.log.pageErrors)
  // a descriptor with the wrong length or non-numbers must not verify
  const shapes = [
    ['3 numbers', [[0.1, 0.2, 0.3]]],
    ['strings', [Array(128).fill('a')]],
    ['nulls', [Array(128).fill(null)]],
  ]
  for (const [label, d] of shapes) {
    await p.evaluate(([k, v]) => localStorage.setItem(k, v), [KEY, JSON.stringify({ descriptors: d })])
    await p.reload()
    const isVerified = await verified()
    let outcome = ''
    if (isVerified) {
      await input(p).setInputFiles(f.stranger)
      await resultsReady(p)
      const s = await summary(p)
      outcome = s.chips + ' | ' + s.trust + ' | ' + s.score
      await p.getByRole('button', { name: /start over/i }).click()
    }
    check(!isVerified || /blocked|Not you|Not matched|Weak/.test(outcome) === true, label + ': a malformed selfie must not verify the user or let a stranger through (' + (isVerified ? 'verified; stranger result: ' + outcome : 'rejected') + ')', outcome)
  }
  await p.evaluate(([k, v]) => localStorage.setItem(k, v), [KEY, JSON.stringify({ descriptors: good })])
  await p.reload()
  check(await verified(), 'restored a good value: verified again')
})

await step('Back button', async () => {
  const q = await b.newPage()
  q.log = { api: [], pageErrors: [], errors: [], warnings: [], external: [], failed: [] } // mockApi logs into page.log
  await q.goto('about:blank')
  await mockApi(q, 'online')
  await q.goto(URL_DEV)
  await q.evaluate(([k, d]) => localStorage.setItem(k, JSON.stringify({ descriptors: d })), [KEY, SELFIE.descriptors])
  await q.reload()
  await input(q).setInputFiles(f.sample1)
  await resultsReady(q)
  const len = await q.evaluate(() => history.length)
  await q.goBack()
  const url = q.url()
  const stillApp = url.startsWith(URL_DEV)
  check(stillApp, 'Back from the report stays in the app (returns to the upload screen) instead of leaving the site and throwing the report away', { url, historyLength: len })
  await q.close()
})

const u = unexpected(p, [/Failed to load resource/, /scripted/])
check(u.pageErrors.length === 0, 'no uncaught page errors', u.pageErrors)
check(u.errors.length === 0, 'no unexpected console errors', u.errors)
check(p.log.external.length === 0, 'zero external requests', p.log.external)
await b.close()
finish('persistence')
