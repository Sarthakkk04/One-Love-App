// UX copy audit: every factual claim the UI makes about privacy, the selfie check and the
// scoring caps is verified against what the code really does.
//   - "We keep 128 numbers ... not the picture. They stay in this browser."
//   - "The camera stops the moment you finish." / on Cancel
//   - "your photo is never uploaded ... sends only numbers to a small Node scoring API"
//   - "Collages, very small pictures and files labelled as AI-generated are blocked too."
//   - "follow two quick prompts" vs the steps that are listed
//   - the cap list in the How-it-works dialog vs score.js
// Run: node tests/a11y/claims.mjs   (dev server on :5173)
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { check, suggest, finish, launch, stillVideo, upload, reportReady, step, sleep, waitFor, URL_DEV, KEY, SELFIE, SAMPLE1, ROOT } from './_lib.mjs'
import { evaluate, MAIN_AT, USABLE_AT, IDENTITY } from '../../score.js'

const cam = stillVideo('still')
const b = await launch(['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=' + cam])
const ctx = await b.newContext({ permissions: ['camera'] })
// record every stream the app opens, to see whether the camera really stops
await ctx.addInitScript(() => {
  const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  window.__streams = []
  navigator.mediaDevices.getUserMedia = async (c) => {
    const s = await real(c)
    window.__streams.push(s)
    return s
  }
})
const p = await ctx.newPage()
p.setDefaultTimeout(60000)
const requests = []
p.on('request', (r) => requests.push({ method: r.method(), url: r.url(), body: r.postData() || '' }))
await p.goto(URL_DEV + '?challenges=smile')
await p.evaluate(() => localStorage.clear())
await p.reload()
await p.locator('h1').waitFor()

const live = () => p.evaluate(() => window.__streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === 'live').length)
const cardText = await p.locator('.enroll').innerText()
await p.getByRole('button', { name: /how it works/i }).click()
const dialogText = await p.locator('dialog').innerText()
await p.keyboard.press('Escape')

// ---- Cancel really stops the camera ----------------------------------------
await step('cancel stops the camera', async () => {
  await p.getByRole('button', { name: /open camera/i }).click()
  await p.locator('.steps li').first().waitFor({ timeout: 60000 })
  check((await live()) >= 1, 'camera is on while the check runs')
  await p.getByRole('button', { name: /cancel/i }).click()
  await sleep(300)
  check((await live()) === 0, 'Cancel stops every camera track (the UI says the camera stops when you finish)', await live())
})

// ---- a real enrolment -----------------------------------------------------
let stored
await step('real enrolment', async () => {
  await p.getByRole('button', { name: /open camera/i }).click()
  await p.locator('.steps li').first().waitFor({ timeout: 60000 })
  const seen = new Set()
  const ok = await waitFor(async () => {
    seen.add((await p.locator('.hint').innerText().catch(() => '')) || '')
    return p.getByText(/Verified with your live selfie/).isVisible().catch(() => false)
  }, 90000, 150)
  check(ok, 'the check passes with a live face (smile pinned)')
  console.log('     hints seen: ' + JSON.stringify([...seen]))
  await sleep(500)
  check((await live()) === 0, 'camera tracks are all stopped once the check finishes ("The camera stops the moment you finish")', await live())
  stored = await p.evaluate((k) => localStorage.getItem(k), KEY)
  check(!!stored, 'something is stored in this browser')
  const j = JSON.parse(stored)
  const per = j.descriptors?.[0]?.length
  const total = (j.descriptors || []).reduce((s, d) => s + d.length, 0)
  console.log('     stored: ' + j.descriptors.length + ' descriptors x ' + per + ' numbers = ' + total + ' numbers; keys: ' + Object.keys(j))
  check(!/data:image|\/9j\//.test(stored) && stored.length < 8000, 'no picture is stored, only numbers (size ' + stored.length + ' bytes)')
  const claimed = [...(cardText + dialogText).matchAll(/(\d+) numbers/g)].map((m) => +m[1])
  check(claimed.length >= 2 && claimed.every((n) => n >= total && n <= 512), 'privacy copy states the real amount kept: UI says "' + claimed.join('" and "') + ' numbers", the browser actually stores ' + total + ' (2 descriptors x ' + per + ')', { claimed, stored: total })
  suggest(/two (sets|descriptors|face)|2 [x\u00d7] 128|256/i.test(cardText), 'the selfie card says it keeps two sets of 128 numbers (it says only "128 numbers")', cardText.match(/We keep[^.]*\./)?.[0])
  const banner = await p.locator('.verified').evaluate((e) => ({ role: e.getAttribute('role'), live: e.getAttribute('aria-live') }))
  suggest(banner.role === 'status' || !!banner.live, 'the success banner "Verified with your live selfie" is announced (role=status); it currently appears silently', banner)
})

// ---- network: nothing but numbers leave the page ----------------------------
await step('network privacy', async () => {
  requests.length = 0
  await upload(p, SAMPLE1)
  await reportReady(p)
  const external = requests.filter((r) => !(r.url.startsWith(new URL(URL_DEV).origin) || /^(blob:|data:|ws:\/\/127\.0\.0\.1)/.test(r.url)))
  check(external.length === 0, 'zero requests leave the dev origin during an analysis', external.map((r) => r.url))
  const posts = requests.filter((r) => r.method !== 'GET')
  check(posts.length >= 1 && posts.every((r) => /\/api\/score$/.test(r.url)), 'the only non-GET request is POST /api/score', posts.map((r) => r.method + ' ' + r.url))
  for (const r of posts) {
    const body = r.body
    check(body.length < 6000, 'score request is small (' + body.length + ' bytes), so it cannot contain the photo (' + r.url.split('/').pop() + ')')
    check(!/data:image|\/9j\/|iVBOR|blob:/.test(body), 'score request carries no image data or blob URLs')
    const j = JSON.parse(body)
    const stray = JSON.stringify(j).match(/\[(-?\d*\.\d{3,},){20,}/)
    check(!stray, 'score request carries no 128-number face descriptor ("They stay in this browser")')
    const keys = Object.keys(j.items[0].metrics.identity || {})
    console.log('     identity fields sent: ' + JSON.stringify(keys))
  }
  const cap = await p.locator('.caption').first().innerText()
  check(/Scored in your browser|Scored by the DatePe scoring API/.test(await p.locator('.xcheck').first().innerText()), 'the report states honestly where the score was computed', await p.locator('.xcheck b').first().innerText())
})

// ---- dialog claims vs score.js ---------------------------------------------
await step('dialog vs score.js', async () => {
  const score = readFileSync(join(ROOT, 'score.js'), 'utf8')
  const capsInCode = new Set([...score.matchAll(/\[(\d+(?:\.\d+)?), '/g)].map((m) => +m[1]))
  const capLine = dialogText.match(/Hard problems cap the\s+total:([\s\S]*?)\.\s/)?.[1] || dialogText
  const claimedCaps = [...capLine.matchAll(/\((\d+(?:\.\d+)?)\)/g)].map((m) => +m[1])
  check(claimedCaps.length >= 4 && claimedCaps.every((c) => capsInCode.has(c)), 'every cap number in the dialog exists in score.js', { claimedCaps, code: [...capsInCode] })
  check(dialogText.includes(MAIN_AT + '+') && dialogText.includes(USABLE_AT + '+'), 'verdict thresholds in the dialog match score.js (' + MAIN_AT + ' / ' + USABLE_AT + ')')
  check(IDENTITY.MATCH < IDENTITY.MISMATCH, 'identity thresholds ordered (0.45 match, 0.55 blocked)')
  // "very small pictures ... are blocked too": what does the policy really do?
  const base = JSON.parse(await p.evaluate(async ([ref]) => {
    const img = new Image()
    img.src = '/sample1.jpg'
    await img.decode()
    const cv = document.createElement('canvas')
    cv.width = 180
    cv.height = Math.round((180 * img.height) / img.width)
    cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height)
    const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.92))
    const m = await window.__analyze(URL.createObjectURL(blob), () => {}, ref)
    delete m.overlay
    return JSON.stringify(m)
  }, [JSON.parse(SELFIE).descriptors]))
  const r = evaluate(base, {})
  console.log('     180px photo: score ' + r.score + ', role ' + r.role + ', integrity ' + r.integrity.level + ' [' + r.integrity.signals.map((s) => s.id) + '], cap ' + r.cap + ' (' + r.capWhy + ')')
  const claimsBlocked = /very\s+small pictures[\s\S]{0,80}blocked/.test(dialogText)
  check(!claimsBlocked || r.integrity.level === 'high', 'dialog says very small pictures are "blocked", the report shows Trust check: ' + r.integrity.level + ' (score cap ' + r.cap + ')', { dialog: dialogText.match(/Collages[^.]*\./)?.[0], level: r.integrity.level })
  // "follow two quick prompts" vs the steps that are listed
  await p.goto(URL_DEV) // no pinned challenge: the real random flow
  await p.getByRole('button', { name: /redo the selfie/i }).click()
  await p.getByRole('button', { name: /open camera/i }).click()
  await p.locator('.steps li').first().waitFor({ timeout: 60000 })
  const steps = await p.locator('.steps li').count()
  suggest(!/two quick prompts/.test(cardText) || steps === 2, 'card says "follow two quick prompts", the live view lists ' + steps + ' steps (look straight, 2 random prompts, look straight again). Say "four short steps" or "two prompts between two straight-on shots"', cardText.match(/Take a live selfie[^.]*\./)?.[0])
  await p.getByRole('button', { name: /cancel/i }).click()
})

await b.close()
finish('claims')


