// enroll.jsx: frames that must never advance or verify, and the hint they show.
//   no face (test pattern / solid / bars), two faces, too small, too dark, too bright
// Real Chrome fake webcam (ffmpeg y4m) for the static scenes, scripted canvas
// camera for the exposure / size scenes.   node tests/enroll/liveness-hints.mjs
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import {
  A_FACE, DEMO, SAMPLE0, URL, camPage, check, finish, faceVideo, launch, loadImages,
  openCamera, probeHint, scene, sh, tmp, video,
} from './_lib.mjs'

// ---- 1 + 2: ffmpeg fake webcams ----------------------------------------
const fakes = {
  testPattern: video('testsrc', ['-f', 'lavfi', '-t', '5', '-i', 'testsrc=size=640x480:rate=10'], 'scale=640:480'),
  solidGrey: video('solid', ['-f', 'lavfi', '-t', '5', '-i', 'color=c=0x909090:s=640x480:r=10'], 'scale=640:480'),
  bars: video('bars', ['-f', 'lavfi', '-t', '5', '-i', 'smptebars=size=640x480:rate=10'], 'scale=640:480'),
  fractal: video('fractal', ['-f', 'lavfi', '-t', '5', '-i', 'mandelbrot=size=640x480:rate=10'], 'scale=640:480'),
  noise: video('noise', ['-f', 'lavfi', '-t', '5', '-i', 'nullsrc=size=640x480:rate=10,geq=random(1)*255:128:128'], 'scale=640:480'),
}
const twoFaces = join(tmp, 'twofaces.y4m')
sh([
  '-loop', '1', '-t', '5', '-i', SAMPLE0, '-loop', '1', '-t', '5', '-i', DEMO(6), '-filter_complex',
  '[0:v]crop=440:330:60:240,scale=320:240[a];[1:v]crop=513:384:1338:232,scale=320:240[b];[a][b]hstack,pad=640:480:0:120:gray,fps=10[v]',
  '-map', '[v]', '-pix_fmt', 'yuv420p', twoFaces,
])
fakes.twoFaces = twoFaces

for (const [name, file] of Object.entries(fakes)) {
  const b = await launch({ fakeVideo: file })
  const ctx = await b.newContext({ permissions: ['camera'] })
  const p = await ctx.newPage()
  const errs = []
  p.on('pageerror', (e) => errs.push(e.message))
  await p.goto(URL)
  await p.evaluate(() => localStorage.clear())
  await p.reload()
  const want = name === 'twoFaces' ? /Only one face/ : /see your face/
  const r = await probeHint(p, want, { within: 25000 })
  check(r.live, name + ': camera opens and the guided steps appear')
  check(r.matched, name + ': shows hint ' + want + ' (last hint: "' + r.hint + '")')
  check(!r.verified && r.done === 0, name + ': never verifies, no step completes (done=' + r.done + ')')
  check(errs.length === 0, name + ': no page errors ' + errs.join('|'))
  await b.close()
}

// ---- 3: scripted camera: size, dark, bright, boundary --------------------
const b = await launch({ fakeDevice: false })
const p = await camPage(b)
await loadImages(p, { A: SAMPLE0, D3: DEMO(3) })
const face = (w, filter, fill) => ({
  fill,
  layers: [{ img: 'A', crop: [60, 240, 440, 330], dest: [320 - w / 2, 240 - w * 0.375, w, w * 0.75], filter }],
})
const scenes = [
  ['small face (about 0.15 of frame width)', face(200), /closer/i],
  ['small face just under the limit (0.215)', face(280), /closer/i],
  // front/back frames are the stored descriptors: they need a face of >= 0.28 (liveness steps keep 0.22)
  ['face of 0.25: too small to enrol from', face(330), /closer/i],
  ['dim room (frame mean about 55): enrolment needs >= 70', { ...A_FACE, filter: 'brightness(0.65)', fill: '#202020' }, /too dark/i],
  ['too dark (frame mean about 25)', { ...A_FACE, filter: 'brightness(0.3)', fill: '#000' }, /too dark/i],
  ['too bright (frame mean above 225)', face(400, 'brightness(3)', '#fff'), /too bright/i],
  ['two faces in one photo (face-api demo 3)', { layers: [{ img: 'D3', crop: [0, 0, 1920, 1350], dest: [0, 20, 640, 450] }] }, /Only one face/i],
]
for (const [label, s, re] of scenes) {
  await scene(p, s)
  const r = await probeHint(p, re, { within: 20000 })
  check(r.matched, label + ': hint ' + re + ' (last: "' + r.hint + '")')
  check(!r.verified && r.done === 0, label + ': nothing completes, never verifies')
}
// positive control: a face at 0.30 of the frame in normal light is NOT blocked by the hints
await scene(p, face(400))
await openCamera(p).click()
await p.waitForFunction(() => document.querySelectorAll('.steps li').length > 0, null, { timeout: 40000 })
await p.waitForFunction(() => /Hold still|Look straight|Turn|smile|Blink/i.test(document.querySelector('.hint')?.textContent || ''), null, { timeout: 20000 })
check(true, 'control: face of 0.30 in normal light gets a pose prompt (not a quality hint)')
await p.getByRole('button', { name: /cancel/i }).click()
check(p.errors.length === 0, 'no page errors: ' + p.errors.join('|'))
await b.close()
finish('liveness-hints')
