// The enrolment gate refuses a soft (out of focus) front frame with a specific hint and
// accepts a sharp one. Dark / small frames are covered in liveness-hints.mjs.
//   node tests/enroll/soft.mjs
import { A_FACE, SAMPLE0, camPage, check, finish, launch, loadImages, probeHint } from './_lib.mjs'

const b = await launch({ fakeDevice: false })
const p = await camPage(b, '?challenges=smile')
await loadImages(p, { A: SAMPLE0 })
const blurred = (px) => ({ layers: [{ ...A_FACE.layers[0], filter: `blur(${px}px)` }] })
for (const px of [4, 2]) {
  await p.evaluate((s) => (window.__cam.scene = s), blurred(px))
  const r = await probeHint(p, /soft/i, { within: 20000, hold: 1500 })
  check(r.matched && r.done === 0 && !r.verified, `blur ${px}px: "${r.hint}" and nothing completes`)
}
await p.evaluate((s) => (window.__cam.scene = s), A_FACE)
const ok = await probeHint(p, /Hold still/i, { within: 20000, hold: 1500 })
check(ok.matched, 'sharp frame: gets "Hold still", not a quality hint (last: "' + ok.hint + '")')
check(p.errors.length === 0, 'no page errors ' + p.errors.join('|'))
await b.close()
finish('soft')
