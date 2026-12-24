// Manual flags (cover / old / unsafe): single and three-photo views, ranking and
// "Flagged" labelling, and races in update() (suspect F-13: stale closure, plus
// out-of-order API responses and a response that lands after Start over).
// Run: node tests/ui/flags.mjs   (dev server on :5173)
import { check, finish, step, launch, openApp, fixtures, input, resultsReady, summary, delayedApi, realScore, unexpected, sleep, waitFor, mockApi, liveUrls } from './_lib.mjs'

const b = await launch()
const p = await openApp(b)
const f = await fixtures(p)
const { ctl, ready } = delayedApi(p)
await ready
const KEYS = ['cover', 'old', 'unsafe']
// What is on screen right now, in DOM order
const screen = () =>
  p.evaluate(() =>
    [...document.querySelectorAll('article.panel')].map((a) => ({
      photo: +a.querySelector('.eyebrow').innerText.match(/Photo (\d+)/i)[1],
      score: parseFloat(a.querySelector('.ring b').innerText),
      verdict: a.querySelector('h2').innerText.trim(),
      checks: [...a.querySelectorAll('.manual input')].map((i) => i.checked),
      trust: a.querySelector('.integrity b').innerText.trim(),
      via: a.querySelector('.xcheck b').innerText.trim(),
      src: a.querySelector('.frame img').src,
    })),
  )
// metrics the browser measured for each id, taken from the first scoring request
let M = {}
const snap = () => (M = Object.fromEntries(p.log.api.at(-1).body.items.map((i) => [i.id, i.metrics])))
const metricsOf = () => M
const expected = (id, checks) => {
  const flags = Object.fromEntries(KEYS.map((k, i) => [k, !!checks[i]]))
  return realScore({ items: [{ id, metrics: metricsOf()[id], flags }] }).results[0]
}
// Only the selected report is visible (article {display:none} unless .active), so a
// user must select a photo in the ranking before ticking its boxes. box() does that.
const box = (photo, key) => {
  const loc = p.locator('article.panel', { has: p.locator('.eyebrow', { hasText: new RegExp('Photo ' + photo + ' ', 'i') }) }).locator('.manual label', { hasText: { cover: 'Dark glasses', old: 'Outdated', unsafe: 'Explicit' }[key] }).locator('input')
  const select = async () => {
    if (await p.locator('.ranking').count()) await p.locator('.ranking button', { hasText: 'Photo ' + photo }).click()
  }
  return {
    check: async () => (await select(), loc.check()),
    uncheck: async () => (await select(), loc.uncheck()),
  }
}
const settle = async (ms = 400) => {
  await sleep(ms)
  await waitFor(async () => !(await p.locator('.progress').count()), 20000)
}
const consistent = async (label) => {
  const s = await screen()
  for (const a of s) {
    const e = expected(a.photo - 1, a.checks)
    check(a.score === e.score && a.verdict === e.verdict, label + ': photo ' + a.photo + ' shows the score/verdict of its checkbox state', { shown: [a.score, a.verdict, a.checks], expected: [e.score, e.verdict] })
  }
}
const startOver = async () => {
  await p.getByRole('button', { name: /start over/i }).click()
  await p.locator('.upload').waitFor()
}

await step('single photo: each flag', async () => {
  await input(p).setInputFiles(f.sample1)
  await resultsReady(p)
  snap()
  const base = (await screen())[0]
  check(base.checks.every((c) => !c), 'no box is ticked at the start')
  check(!/blocked/.test(base.trust), 'baseline is not blocked')
  // unsafe
  await box(1, 'unsafe').check()
  await waitFor(async () => /Not suitable/.test((await screen())[0].verdict), 5000)
  let s = (await screen())[0]
  check(/Not suitable/.test(s.verdict), 'unsafe -> "Not suitable. Choose another photo."', s.verdict)
  check(/blocked/.test(s.trust), 'unsafe -> Trust check: blocked', s.trust)
  check(s.score <= 4, 'unsafe -> score capped in the red (<= 4)', s.score)
  check(/Skip/.test(await p.locator('.chips').first().innerText()), 'unsafe -> Skip chip')
  check((await p.locator('aside h3').first().innerText()).includes('What to do'), 'unsafe -> "What to do" panel')
  check(!(await p.locator('.path').count()) && !(await p.getByText('How to improve it').count()), 'unsafe -> no improvement plan')
  check((await p.locator('.integrity.high').count()) === 1, 'unsafe -> red integrity box')
  check(/private, explicit or without consent/.test(await p.locator('.integrity').innerText()), 'unsafe -> says why')
  await box(1, 'unsafe').uncheck()
  await waitFor(async () => (await screen())[0].score === base.score, 5000)
  s = (await screen())[0]
  check(s.score === base.score && s.verdict === base.verdict, 'untick restores the exact original score and verdict', { base: base.score, now: s.score })
  // old
  await box(1, 'old').check()
  await waitFor(async () => (await screen())[0].score !== base.score, 5000)
  s = (await screen())[0]
  check(/Not suitable/.test(s.verdict), 'old -> "Not suitable" (flag overrides)', s.verdict)
  check(/needs a human look|blocked/.test(s.trust), 'old -> trust box is not "clear"', s.trust)
  check(s.score < base.score, 'old -> score drops', { base: base.score, now: s.score })
  const note = await p.locator('.rolenote').first().innerText()
  check(/flag you set overrides/i.test(note), 'old -> role note explains the override', note)
  await box(1, 'old').uncheck()
  await waitFor(async () => (await screen())[0].score === base.score, 5000)
  // cover
  await box(1, 'cover').check()
  await waitFor(async () => (await screen())[0].score !== base.score, 5000)
  s = (await screen())[0]
  check(s.score <= 5, 'cover -> capped at 5', s.score)
  check(/Covered eyes or face/.test((await p.locator('.cap').first().innerText().catch(() => '')) || ''), 'cover -> cap box names the reason', await p.locator('.cap').count())
  await box(1, 'cover').uncheck()
  await waitFor(async () => (await screen())[0].score === base.score, 5000)
  // all three, then none
  for (const k of KEYS) await box(1, k).check()
  await settle()
  await consistent('all three ticked')
  for (const k of KEYS) await box(1, k).uncheck()
  await settle()
  s = (await screen())[0]
  check(s.score === base.score && s.checks.every((c) => !c), 'ticking and unticking all three returns to baseline')
  await startOver()
})

await step('three photos: ranking, Flagged label, order', async () => {
  await p.getByRole('button', { name: 'Compare 3' }).click()
  await input(p).setInputFiles([f.sample1, f.sample2, f.sample0])
  await resultsReady(p)
  snap()
  const order0 = await p.locator('.ranking small:not(.role)').allInnerTexts()
  check(order0.every((t) => !/Flagged/.test(t)), 'nothing is flagged at the start', order0)
  const topPhoto = +order0[0].match(/Photo (\d)/)[1]
  await box(topPhoto, 'unsafe').check()
  await waitFor(async () => /Flagged/.test((await p.locator('.ranking small:not(.role)').allInnerTexts()).join()), 5000)
  const order1 = await p.locator('.ranking small:not(.role)').allInnerTexts()
  check(/^Flagged . Photo /.test(order1[2]) && order1[2].endsWith('Photo ' + topPhoto), 'the flagged leader drops to last and is labelled Flagged', order1)
  check(/^#1 . /.test(order1[0]) && /^#2 . /.test(order1[1]), 'the other two keep #1 and #2', order1)
  const lis = await p.locator('ol.order li').allInnerTexts()
  check(lis.length === 3 && lis[2].includes('Photo ' + topPhoto), 'reasons list is reordered too', lis.map((l) => l.slice(0, 40)))
  const heads = await p.locator('table thead th').allInnerTexts()
  check(heads[3] === 'Photo ' + topPhoto, 'table column follows the new order', heads)
  const eyebrows = (await p.locator('article .eyebrow').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '))
  check(/^#3 . photo /i.test(eyebrows[2]), 'the third report is numbered #3', eyebrows)
  // a flagged photo in the table: its total should be the capped one
  const totals = (await p.locator('table tr.total td').allInnerTexts()).slice(1).map(parseFloat)
  const shown = (await screen()).map((a) => a.score)
  check(JSON.stringify(totals) === JSON.stringify(shown), 'table totals equal the report rings', { totals, shown })
  await consistent('three photos, one flagged')
  // flag the old flag on a different photo, then the cover flag on the third
  const second = +order1[0].match(/Photo (\d)/)[1]
  await box(second, 'old').check()
  await settle()
  await consistent('two flagged photos')
  const order2 = await p.locator('.ranking small:not(.role)').allInnerTexts()
  check(order2.filter((t) => /Flagged/.test(t)).length === 2 && !/Flagged/.test(order2[0]), 'two Flagged labels, one clear leader', order2)
  // un-flag everything
  await box(topPhoto, 'unsafe').uncheck()
  await box(second, 'old').uncheck()
  await settle()
  const order3 = await p.locator('.ranking small:not(.role)').allInnerTexts()
  check(JSON.stringify(order3) === JSON.stringify(order0), 'un-flagging restores the original order', { order0, order3 })
  await startOver()
})

await step('race: toggle two checkboxes on different photos in one task', async () => {
  await p.getByRole('button', { name: 'Compare 3' }).click()
  await input(p).setInputFiles([f.sample1, f.sample2, f.sample0])
  await resultsReady(p)
  snap()
  ctl.delays = [150, 30, 0, 90] // responses cross each other
  await p.evaluate(() => {
    const arts = [...document.querySelectorAll('article.panel')]
    const cb = (a, i) => a.querySelectorAll('.manual input')[i]
    cb(arts[0], 2).click() // unsafe on #1
    cb(arts[1], 0).click() // cover on #2
    cb(arts[2], 1).click() // old on #3
  })
  await settle(1500)
  const s = await screen()
  const ticked = s.map((a) => a.checks.filter(Boolean).length)
  check(ticked.reduce((x, y) => x + y, 0) === 3, 'three clicks in one task: all three boxes stay ticked', s.map((a) => [a.photo, a.checks]))
  await consistent('three clicks in one task')
  // many clicks, random delays, ending in a known state
  for (let round = 0; round < 3; round++) {
    ctl.delays = Array.from({ length: 12 }, () => Math.floor(Math.random() * 200))
    await p.evaluate(() => {
      const arts = [...document.querySelectorAll('article.panel')]
      for (let k = 0; k < 6; k++) arts[k % 3].querySelectorAll('.manual input')[k % 3].click()
    })
    await settle(1500)
    await consistent('burst of six clicks, round ' + (round + 1))
  }
  await startOver()
})

await step('race: same photo, two flags, responses out of order', async () => {
  await p.getByRole('button', { name: 'Single photo' }).click()
  await input(p).setInputFiles(f.sample1)
  await resultsReady(p)
  snap()
  ctl.delays = [1200, 50] // the FIRST response (cover only) arrives last
  await box(1, 'cover').check()
  await box(1, 'unsafe').check()
  await sleep(2000)
  const s = (await screen())[0]
  check(s.checks[0] && s.checks[2], 'both checkboxes are still ticked once every response is in', s.checks)
  await consistent('out-of-order responses, same photo')
  await startOver()
})

await step('race: tick then untick quickly, first response arrives last', async () => {
  await p.getByRole('button', { name: 'Single photo' }).click()
  await input(p).setInputFiles(f.sample1)
  await resultsReady(p)
  snap()
  const base = (await screen())[0]
  ctl.delays = [1200, 50]
  await box(1, 'unsafe').check()
  await box(1, 'unsafe').uncheck()
  await sleep(2000)
  const s = (await screen())[0]
  check(s.checks.every((c) => !c) && s.score === base.score, 'after tick+untick the photo is back to its clean score', { base: base.score, now: s.score, checks: s.checks })
  await consistent('tick then untick')
  await startOver()
})

await step('race: a slow flag response lands after Start over and a new upload', async () => {
  await p.getByRole('button', { name: 'Single photo' }).click()
  await input(p).setInputFiles(f.sample1)
  await resultsReady(p)
  snap()
  ctl.delays = [9000]
  await box(1, 'unsafe').check() // the API answer for the OLD photo is now 9 s away
  await startOver()
  await input(p).setInputFiles(f.sample0)
  await resultsReady(p)
  snap()
  const clean = (await screen())[0]
  check(clean.checks.every((c) => !c), 'new photo starts with no flags')
  await sleep(9500)
  const after = (await screen())[0]
  check(after.src === clean.src, 'the old photo\'s late response did not swap the new report to the old (revoked) image', { before: clean.src, after: after.src })
  check(after.score === clean.score && after.verdict === clean.verdict, 'the new photo keeps its own score', { clean: clean.score, after: after.score })
  check(after.checks.every((c) => !c), 'the new photo is not shown flagged by the old photo\'s response', after.checks)
  await startOver()
})

await step('flag toggling while the API is down', async () => {
  await mockApi(p, 'offline')
  await input(p).setInputFiles(f.sample1)
  await resultsReady(p)
  snap()
  check(/API offline/.test((await screen())[0].via), 'offline text is shown', (await screen())[0].via)
  await box(1, 'unsafe').check()
  await waitFor(async () => /Not suitable/.test((await screen())[0].verdict), 5000)
  check(/Not suitable/.test((await screen())[0].verdict), 'local fallback applies the flag')
  check(/API offline/.test((await screen())[0].via), 'still labelled offline after the toggle')
  await consistent('offline toggle')
  await startOver()
  await mockApi(p, 'online')
})

const u = unexpected(p, [/Failed to load resource/])
check(u.pageErrors.length === 0, 'no uncaught page errors', u.pageErrors)
check(u.errors.length === 0, 'no unexpected console errors', u.errors)
check(u.warnings.length === 0, 'no unexpected console warnings', u.warnings)
check(p.log.external.length === 0, 'zero external requests', p.log.external)
await b.close()
finish('flags')

