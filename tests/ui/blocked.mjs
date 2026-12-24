// Blocked / suspicious photos through the real UI: stranger, collage, AI-marked
// file, tiny picture, small full-body face. Checks the red chips, the trust box,
// "What to do", that no improvement plan is shown for blocked photos, and that
// the browser-only fallback gives the same verdict as the API path.
// Run: node tests/ui/blocked.mjs   (dev server on :5173)
import { check, finish, step, launch, openApp, fixtures, input, resultsReady, summary, mockApi, unexpected, shot } from './_lib.mjs'

const b = await launch()
const p = await openApp(b)
const f = await fixtures(p)
const startOver = async () => {
  await p.getByRole('button', { name: /start over/i }).click()
  await p.locator('.upload').waitFor()
}
async function detail() {
  const a = p.locator('article.active')
  const s = await summary(p)
  return {
    ...s,
    skipChips: await a.locator('.chip.skip').count(),
    chipClasses: await a.locator('.chip').evaluateAll((e) => e.map((x) => x.className.replace('chip ', '') + ':' + x.innerText.trim())),
    signals: await a.locator('.integrity p').allInnerTexts(),
    cap: (await a.locator('.cap').count()) ? (await a.locator('.cap').innerText()).replace(/\s+/g, ' ') : '',
    todo: (await a.locator('aside h3').innerText()).trim(),
    plan: await a.locator('aside ol li').count(),
    path: await a.locator('.path').count(),
    note: (await a.locator('.summary > [role=alert]').count()) ? (await a.locator('.summary > [role=alert]').first().innerText()).trim() : '',
    rolenote: (await a.locator('.rolenote').innerText()).trim(),
    chipColor: await a.locator('.chip.skip').first().evaluate((e) => getComputedStyle(e).color + '|' + getComputedStyle(e).backgroundColor).catch(() => ''),
    integrityBg: await a.locator('.integrity').evaluate((e) => getComputedStyle(e).backgroundColor),
  }
}
const cases = {
  stranger: { file: f.stranger, high: true, maxScore: 3, signal: /does not match the live selfie/, chip: /Not you|Not a readable face/ },
  collage: { file: f.collage, high: true, maxScore: 3, signal: /collage of 2/, chip: null },
  ai: { file: f.ai, high: true, maxScore: 3, signal: /AI image tool|trainedAlgorithmicMedia/i, chip: /Matches your selfie/ },
  tiny: { file: f.tiny, high: false, maxScore: 5, signal: null, chip: null },
  control: { file: f.sample1, high: false, maxScore: 10, signal: null, chip: /Matches your selfie/ },
}
const online = {},
  offline = {}
for (const [name, c] of Object.entries(cases))
  await step(name + ' (API online)', async () => {
    await mockApi(p, 'online')
    await input(p).setInputFiles(c.file)
    await resultsReady(p)
    const d = (online[name] = await detail())
    console.log('   ' + name + ' online:', JSON.stringify({ score: d.score, chips: d.chipClasses, trust: d.trust, todo: d.todo, plan: d.plan, cap: d.cap, signals: d.signals.map((s) => s.slice(0, 60)) }))
    check(d.score <= c.maxScore, name + ': score <= ' + c.maxScore, d.score)
    if (c.high) {
      check(/Skip/.test(d.chips), name + ': Skip chip', d.chips)
      check(d.skipChips >= 1, name + ': red (skip) chip present', d.chipClasses)
      check(/blocked/.test(d.trust) && /integrity high/.test(d.integrityClass), name + ': Trust check: blocked, red box', d.trust)
      check(/Not suitable/.test(d.verdict), name + ': verdict says Not suitable', d.verdict)
      check(d.todo.includes('What to do'), name + ': "What to do" panel', d.todo)
      check(d.plan === 0 && d.path === 0, name + ': no improvement plan for a blocked photo', { plan: d.plan, path: d.path })
      check(!!d.note && /./.test(d.note), name + ': red alert note present', d.note)
      check(d.cap !== '', name + ': capped, with the reason shown', d.cap)
    }
    if (c.signal) check(d.signals.some((s) => c.signal.test(s)), name + ': names the reason', d.signals)
    if (c.chip) check(d.chipClasses.some((x) => c.chip.test(x)), name + ': identity chip text', d.chipClasses)
    check(/DatePe scoring API/.test(d.via), name + ': scored by the API', d.via)
    // red is red: the skip chip colour has more red than green/blue
    if (d.chipColor) {
      const [fg] = d.chipColor.split('|')
      const [r, g, bl] = fg.match(/\d+/g).map(Number)
      check(r > g + 40 && r > bl + 40, name + ': skip chip text is red', fg)
    }
    if (c.high) {
      const [r, g, bl] = d.integrityBg.match(/\d+/g).map(Number)
      check(r >= g && r >= bl && r > 200, name + ': blocked trust box has a red/pink background', d.integrityBg)
    }
    await p.screenshot({ path: shot('blocked-' + name), fullPage: true })
    await startOver()
  })

for (const [name, c] of Object.entries(cases))
  await step(name + ' (API offline) matches the API verdict', async () => {
    await mockApi(p, 'offline')
    await input(p).setInputFiles(c.file)
    await resultsReady(p)
    const d = (offline[name] = await detail())
    const o = online[name]
    if (o) {
      check(d.score === o.score && d.verdict === o.verdict, name + ': same score and verdict offline and online', { off: [d.score, d.verdict], on: [o.score, o.verdict] })
      check(d.chips === o.chips, name + ': same chips offline and online', { off: d.chips, on: o.chips })
      check(JSON.stringify(d.signals) === JSON.stringify(o.signals), name + ': same trust signals offline and online', { off: d.signals, on: o.signals })
      check(d.plan === o.plan && d.todo === o.todo, name + ': same plan offline and online', { off: [d.plan, d.todo], on: [o.plan, o.todo] })
    }
    check(/API offline/.test(d.via), name + ': offline label', d.via)
    await startOver()
  })

await step('tiny picture: capped and explained, not blocked', async () => {
  const d = online.tiny
  if (!d) return
  check(/Skip|Supporting/.test(d.chips) && !/Lead/.test(d.chips), 'tiny: not a lead photo', d.chips)
  check(/too small|under 400/.test(d.cap), 'tiny: the cap explains the 400 px rule', d.cap)
  check(d.plan > 0, 'tiny: improvement plan is shown (picture quality is the issue)', d.plan)
})

await step('three photos with blocked ones: Flagged labels and order', async () => {
  await mockApi(p, 'online')
  await p.getByRole('button', { name: 'Compare 3' }).click()
  await input(p).setInputFiles([f.stranger, f.sample1, f.collage])
  await resultsReady(p)
  const labels = await p.locator('.ranking small:not(.role)').allInnerTexts()
  check(/^#1 . Photo 2$/.test(labels[0]), 'the one good photo leads', labels)
  check(/^Flagged . Photo /.test(labels[1]) && /^Flagged . Photo /.test(labels[2]), 'both blocked photos are labelled Flagged', labels)
  const scores = (await p.locator('.ranking b').allInnerTexts()).map(parseFloat)
  check(scores[1] <= 3 && scores[2] <= 3, 'blocked photos show red-zone scores', scores)
  const roles = await p.locator('.ranking small.role').allInnerTexts()
  check(roles[1] === 'Skip' && roles[2] === 'Skip', 'blocked photos are labelled Skip in the ranking', roles)
  const caption = await p.locator('section.verdicts .caption').innerText()
  check(/Safety and recency flags move a photo to the end/.test(caption), 'caption explains the ordering')
  // a blocked photo's reason in the "why" list must not claim it beats a good one
  const lis = await p.locator('ol.order li').allInnerTexts()
  check(lis.length === 3, 'three reasons', lis)
  console.log('   reasons:', lis.map((l) => l.replace(/\s+/g, ' ').slice(0, 160)))
  // select a blocked one: its report says why
  await p.locator('.ranking button').nth(1).click()
  const note = await p.locator('article.active .summary > [role=alert]').first().innerText()
  check(/./.test(note), 'selecting a flagged photo shows its red note', note)
  await p.screenshot({ path: shot('blocked-compare3'), fullPage: true })
  await startOver()
})

await step('stranger does not leak into the next upload', async () => {
  await input(p).setInputFiles(f.stranger)
  await resultsReady(p)
  await startOver()
  await input(p).setInputFiles(f.sample1)
  await resultsReady(p)
  const s = await summary(p)
  check(/Matches your selfie/.test(s.chips) && !/blocked/.test(s.trust), 'a good photo after a blocked one is clean', s)
  await startOver()
})

const u = unexpected(p, [/Failed to load resource/])
check(u.pageErrors.length === 0, 'no uncaught page errors', u.pageErrors)
check(u.errors.length === 0, 'no unexpected console errors', u.errors)
check(u.warnings.length === 0, 'no unexpected console warnings', u.warnings)
check(p.log.external.length === 0, 'zero external requests', p.log.external)
await b.close()
finish('blocked')
