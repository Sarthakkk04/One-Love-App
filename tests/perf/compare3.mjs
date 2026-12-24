// Compare-3 run through the real UI, warm and cold, with main-thread responsiveness:
// longest long task and longest rAF gap while the progress panel is up (a frozen
// progress spinner reads as "hung"). Dev server.
import { readFileSync } from 'node:fs'
import { launch, kill, openApp, reporter, selfieRef, sample, FACEAPI_DEMO, sleep } from './_lib.mjs'

const R = reporter('compare3')
const browser = await launch()
const files = [sample(0), sample(1), readFileSync(FACEAPI_DEMO(1))].map((buffer, i) => ({ name: `c${i}.jpg`, mimeType: 'image/jpeg', buffer }))
try {
  const { ctx, page, errors } = await openApp(browser, { reference: selfieRef() })
  await page.getByText('Verified with your live selfie').waitFor({ timeout: 30000 })
  await page.evaluate(() => {
    window.__g = { gaps: [], t0: performance.now() }
    let last = performance.now()
    const tick = (n) => {
      window.__g.gaps.push([n, n - last])
      last = n
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  const run = async (label) => {
    await page.getByRole('button', { name: /compare 3/i }).click()
    const t0 = await page.evaluate(() => performance.now())
    const lt0 = await page.evaluate(() => window.__perf.longtasks.length)
    const ms0 = Date.now()
    await page.locator('input[type=file]').setInputFiles(files)
    await page.locator('article.active').waitFor({ timeout: 180000 })
    const ms = Date.now() - ms0
    const m = await page.evaluate(([t0, lt0]) => ({ maxGap: Math.round(Math.max(0, ...window.__g.gaps.filter(([n]) => n > t0).map(([, g]) => g))), long: window.__perf.longtasks.slice(lt0).map((l) => Math.round(l.dur)) }), [t0, lt0])
    const rows = await page.locator('.ranking button, .ranking li').count().catch(() => 0)
    R.info(label, { ms, ...m, longest: Math.max(0, ...m.long) })
    await page.getByRole('button', { name: /start over/i }).click()
    await page.getByText('Verified with your live selfie').waitFor()
    return { ms, ...m }
  }
  const cold = await run('Compare-3 cold (models not yet loaded in this tab)')
  R.check(cold.ms < 60000, 'Compare-3 cold < 60 s', cold.ms + ' ms')
  R.check(cold.maxGap < 5000, 'progress panel/spinner never freezes > 5 s on the cold first run (model init must not block the main thread)', cold.maxGap + ' ms, longest long task ' + Math.max(...cold.long) + ' ms')
  const warm = await run('Compare-3 warm')
  R.check(warm.ms < 15000, 'Compare-3 warm < 15 s (3 photos incl. 3 x 350 ms UI pauses)', warm.ms + ' ms')
  R.check(warm.maxGap < 1500, 'progress panel never freezes > 1.5 s on a warm run', warm.maxGap + ' ms')
  R.check(Math.max(0, ...warm.long) < 1000, 'no main-thread long task > 1 s on a warm run', Math.max(0, ...warm.long))
  R.check(errors.filter((e) => !/XNNPACK|odml/.test(e) && !/502/.test(e)).length === 0, 'no page errors', errors.slice(0, 3))
  await ctx.close()
} finally {
  await kill(browser)
}
R.done()
