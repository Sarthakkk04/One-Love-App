// Core user flows on every engine, with a seeded verified selfie
// (fixtures/selfie.json -> localStorage datepe.identity.v2):
//   page load + console, AI sample, own photo matches, stranger blocked,
//   collage blocked. Then compares what each engine decided for the same files.
//   node tests/cross-browser/core.mjs      (dev server on :5173)
import { launchAll, openApp, fixtures, input, resultsReady, summary, check, finish, step, note, unexpected } from './_lib.mjs'

const engines = await launchAll()
check(engines.length >= 2, 'at least two engines launched (' + engines.map((e) => e.name + ' ' + e.version).join(', ') + ')')
const results = {} // engine -> label -> summary

for (const e of engines) {
  await step(e.name, async () => {
    const page = await openApp(e.browser)
    const fx = await fixtures(page)
    const r = (results[e.name] = {})
    check((await page.title()).includes('DatePe'), e.name + ': title')
    check(await page.getByText(/Verified with your live selfie/).isVisible(), e.name + ': seeded state shows Verified')
    check(!(await page.locator('.enroll').count()), e.name + ': no enrol card when verified')
    let u = unexpected(page)
    check(u.pageErrors.length === 0, e.name + ': no page errors on load', u.pageErrors)
    check(u.errors.length === 0, e.name + ': no unexpected console errors on load', u.errors)
    check(page.log.external.length === 0, e.name + ': zero external requests on load', page.log.external)

    // AI sample (skips the selfie match)
    await page.getByRole('button', { name: /Try an AI sample/ }).click()
    await resultsReady(page)
    r.sample = await summary(page)
    check(r.sample.score > 6 && r.sample.via.includes('API'), e.name + ': AI sample scores and goes through the API', r.sample)
    check(!/Matches your selfie|Not you/.test(r.sample.chips), e.name + ': AI sample skips the selfie match', r.sample.chips)
    await page.getByRole('button', { name: /start over/i }).click()

    const run = async (label, file, test) => {
      await input(page).setInputFiles(file)
      await resultsReady(page)
      r[label] = await summary(page)
      check(test(r[label]), e.name + ': ' + label + ' -> ' + JSON.stringify(r[label]), r[label])
      await page.getByRole('button', { name: /start over/i }).click()
    }
    await run('own', fx.own, (s) => /Matches your selfie/.test(s.chips) && /no integrity/.test(s.trust) && s.score > 6)
    await run('stranger', fx.stranger, (s) => /Not you/.test(s.chips) && /blocked/.test(s.trust) && s.score <= 3)
    await run('collage', fx.collage, (s) => /blocked/.test(s.trust) && s.score <= 3)

    u = unexpected(page)
    check(u.pageErrors.length === 0, e.name + ': no page errors after the flows', u.pageErrors)
    check(u.errors.length === 0, e.name + ': no unexpected console errors after the flows', u.errors)
    check(page.log.external.length === 0, e.name + ': zero external requests after the flows', page.log.external)
    await page.context().close()
  })
}

// ---- cross-engine agreement ---------------------------------------------------
const names = Object.keys(results)
if (names.length > 1) {
  for (const label of ['sample', 'own', 'stranger', 'collage']) {
    const rows = names.map((n) => ({ n, s: results[n][label] })).filter((x) => x.s)
    const scores = rows.map((x) => x.s.score)
    const spread = Math.max(...scores) - Math.min(...scores)
    check(spread <= 0.6, 'cross-engine: ' + label + ' score drift <= 0.6 (' + rows.map((x) => x.n + '=' + x.s.score).join(', ') + ')', { spread })
    check(new Set(rows.map((x) => x.s.verdict)).size === 1, 'cross-engine: ' + label + ' same verdict (' + rows.map((x) => x.n + '=' + x.s.verdict).join(' | ') + ')')
    check(new Set(rows.map((x) => x.s.chips)).size === 1, 'cross-engine: ' + label + ' same chips', rows.map((x) => x.n + '=' + x.s.chips))
  }
}
for (const e of engines) await e.browser.close()
finish('cross-browser core')
