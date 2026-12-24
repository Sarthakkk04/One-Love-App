// Image-handling differences between engines, with the SAME underlying photo:
//   * EXIF orientation 2 / 3 / 6 / 8 (pixels stored rotated, tag says how to show
//     them): every engine must show it upright, find the face, match the selfie
//   * embedded ICC profiles (AdobeRGB, ProPhoto): colour-managed and unmanaged
//     engines decode different pixels; decisions and score must not depend on it
//   * PNG and lossy / lossless WebP re-encodes of the same photo
//   * JPEG chroma-subsampled / progressive re-encode is covered by numeric.mjs
//   node tests/cross-browser/images.mjs   (dev server on :5173, or BASE_URL=...)
// Fixtures are built in Node / Chrome and written to the OS temp dir.
import { readFileSync } from 'node:fs'
import { launchAll, openApp, bytes, check, finish, step, note, canvasFile, write, SAMPLE1, SELFIE } from './_lib.mjs'
import { evaluate, IDENTITY } from '../../score.js'

// ---------- tiny JPEG segment injector ----------
function insertSegment(jpeg, marker, payload) {
  // after SOI and any APP0 (JFIF) so the file stays well-formed
  let p = 2
  while (jpeg[p] === 0xff && (jpeg[p + 1] === 0xe0 || jpeg[p + 1] === 0xe1) && p < 60) p += 2 + jpeg.readUInt16BE(p + 2)
  const seg = Buffer.alloc(4 + payload.length)
  seg[0] = 0xff
  seg[1] = marker
  seg.writeUInt16BE(payload.length + 2, 2)
  payload.copy(seg, 4)
  return Buffer.concat([jpeg.subarray(0, p), seg, jpeg.subarray(p)])
}
function exifOrientation(n) {
  const t = Buffer.alloc(8 + 2 + 12 + 4)
  t.write('MM', 0)
  t.writeUInt16BE(42, 2)
  t.writeUInt32BE(8, 4)
  t.writeUInt16BE(1, 8) // one entry
  t.writeUInt16BE(0x0112, 10)
  t.writeUInt16BE(3, 12) // SHORT
  t.writeUInt32BE(1, 14)
  t.writeUInt16BE(n, 18)
  return Buffer.concat([Buffer.from('Exif\0\0'), t])
}
// Minimal ICC v2 matrix/TRC display profile.
function icc(name, [r, g, b], gamma) {
  const s15 = (v) => {
    const x = Buffer.alloc(4)
    x.writeInt32BE(Math.round(v * 65536))
    return x
  }
  const xyz = (v) => Buffer.concat([Buffer.from('XYZ \0\0\0\0'), s15(v[0]), s15(v[1]), s15(v[2])])
  const curv = Buffer.concat([Buffer.from('curv\0\0\0\0'), Buffer.from([0, 0, 0, 1]), Buffer.from([Math.floor(gamma), Math.round((gamma % 1) * 256) & 255, 0, 0])])
  const text = (s) => Buffer.concat([Buffer.from('text\0\0\0\0'), Buffer.from(s + '\0')])
  const desc = (s) => {
    const a = Buffer.from(s + '\0')
    const n = Buffer.alloc(4)
    n.writeUInt32BE(a.length)
    return Buffer.concat([Buffer.from('desc\0\0\0\0'), n, a, Buffer.alloc(4 + 4 + 2 + 1 + 67)])
  }
  const tags = [
    ['desc', desc(name)],
    ['cprt', text('public domain')],
    ['wtpt', xyz([0.9642, 1, 0.8249])],
    ['rXYZ', xyz(r)],
    ['gXYZ', xyz(g)],
    ['bXYZ', xyz(b)],
    ['rTRC', curv],
    ['gTRC', curv],
    ['bTRC', curv],
  ]
  const pad = (x) => Buffer.concat([x, Buffer.alloc((4 - (x.length % 4)) % 4)])
  let off = 128 + 4 + tags.length * 12
  const table = Buffer.alloc(4 + tags.length * 12)
  table.writeUInt32BE(tags.length, 0)
  const bodies = []
  tags.forEach(([sig, data], i) => {
    table.write(sig, 4 + i * 12, 'latin1')
    table.writeUInt32BE(off, 8 + i * 12)
    table.writeUInt32BE(data.length, 12 + i * 12)
    const d = pad(data)
    bodies.push(d)
    off += d.length
  })
  const head = Buffer.alloc(128)
  head.writeUInt32BE(off, 0)
  head.writeUInt32BE(0x02100000, 8)
  head.write('mntr', 12, 'latin1')
  head.write('RGB ', 16, 'latin1')
  head.write('XYZ ', 20, 'latin1')
  head.writeUInt16BE(2024, 24)
  head.writeUInt16BE(1, 26)
  head.writeUInt16BE(1, 28)
  head.write('acsp', 36, 'latin1')
  head.write('MSFT', 40, 'latin1')
  s15(0.9642).copy(head, 68)
  s15(1).copy(head, 72)
  s15(0.8249).copy(head, 76)
  return Buffer.concat([head, table, ...bodies])
}
const ADOBE = icc('Adobe RGB (1998)', [[0.6097, 0.3111, 0.0195], [0.2053, 0.6257, 0.0609], [0.1492, 0.0632, 0.7446]], 2.19921875)
const PROPHOTO = icc('ProPhoto RGB', [[0.7977, 0.288, 0], [0.1352, 0.7119, 0], [0.0313, 0.0001, 0.8249]], 1.8)
const withIcc = (jpeg, p) => insertSegment(jpeg, 0xe2, Buffer.concat([Buffer.from('ICC_PROFILE\0'), Buffer.from([1, 1]), p]))

const engines = await launchAll()
const base = readFileSync(SAMPLE1)
const files = {}
files.plain = { buf: base, mime: 'image/jpeg', name: 'plain.jpg' }
files.adobe = { buf: withIcc(base, ADOBE), mime: 'image/jpeg', name: 'adobe.jpg' }
files.prophoto = { buf: withIcc(base, PROPHOTO), mime: 'image/jpeg', name: 'prophoto.jpg' }

// stored-pixel transforms and PNG / WebP encodes, produced once by Chrome
const first = engines.find((e) => e.name === 'chrome') || engines[0]
if (first) {
  const page = await openApp(first.browser)
  const b64 = 'data:image/jpeg;base64,' + base.toString('base64')
  const make = (kind, type, q) =>
    page.evaluate(
      async ([u, kind, type, q]) => {
        const i = new Image()
        i.src = u
        await i.decode()
        const W = i.naturalWidth,
          H = i.naturalHeight
        const swap = kind === 'r90cw' || kind === 'r90ccw'
        const cv = document.createElement('canvas')
        cv.width = swap ? H : W
        cv.height = swap ? W : H
        const c = cv.getContext('2d')
        c.fillStyle = '#fff'
        c.fillRect(0, 0, cv.width, cv.height)
        if (kind === 'r90cw') (c.translate(H, 0), c.rotate(Math.PI / 2))
        if (kind === 'r90ccw') (c.translate(0, W), c.rotate(-Math.PI / 2))
        if (kind === 'r180') (c.translate(W, H), c.rotate(Math.PI))
        if (kind === 'flip') (c.translate(W, 0), c.scale(-1, 1))
        c.drawImage(i, 0, 0)
        const blob = await new Promise((r) => cv.toBlob(r, type, q))
        return Array.from(new Uint8Array(await blob.arrayBuffer()))
      },
      [b64, kind, type, q],
    ).then((a) => Buffer.from(a))
  // EXIF tag N means "to display, apply transform N to the stored pixels", so the
  // stored pixels are the inverse: 6 -> stored rotated CCW, 8 -> CW, 3 -> 180, 2 -> flipped
  files.exif6 = { buf: insertSegment(await make('r90ccw', 'image/jpeg', 0.95), 0xe1, exifOrientation(6)), mime: 'image/jpeg', name: 'exif6.jpg' }
  files.exif8 = { buf: insertSegment(await make('r90cw', 'image/jpeg', 0.95), 0xe1, exifOrientation(8)), mime: 'image/jpeg', name: 'exif8.jpg' }
  files.exif3 = { buf: insertSegment(await make('r180', 'image/jpeg', 0.95), 0xe1, exifOrientation(3)), mime: 'image/jpeg', name: 'exif3.jpg' }
  files.exif2 = { buf: insertSegment(await make('flip', 'image/jpeg', 0.95), 0xe1, exifOrientation(2)), mime: 'image/jpeg', name: 'exif2.jpg' }
  files.png = { buf: await make('none', 'image/png'), mime: 'image/png', name: 'plain.png' }
  files.webp = { buf: await make('none', 'image/webp', 0.9), mime: 'image/webp', name: 'plain.webp' }
  files.webpLossless = { buf: await make('none', 'image/webp', 1), mime: 'image/webp', name: 'lossless.webp' }
  for (const [k, f] of Object.entries(files)) write('img-' + k + (f.mime === 'image/png' ? '.png' : f.mime === 'image/webp' ? '.webp' : '.jpg'), f.buf)
  await page.context().close()
}

const decision = (d) => (d == null ? 'none' : d <= IDENTITY.MATCH ? 'match' : d > IDENTITY.MISMATCH ? 'mismatch' : 'weak')
const all = {}
for (const e of engines) {
  await step(e.name, async () => {
    const page = await openApp(e.browser)
    await page.waitForFunction(() => window.__analyze, null, { timeout: 60000 })
    all[e.name] = {}
    for (const [label, f] of Object.entries(files)) {
      const r = await page.evaluate(
        async ([b64, mime, ref]) => {
          try {
            const arr = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
            const m = await window.__analyze(URL.createObjectURL(new Blob([arr], { type: mime })), () => {}, ref)
            delete m.overlay
            return { m }
          } catch (er) {
            return { error: String(er.message || er) }
          }
        },
        [f.buf.toString('base64'), f.mime, SELFIE.descriptors],
      )
      if (r.error) {
        all[e.name][label] = { error: r.error }
        check(false, e.name + ': ' + label + ' analysed without an error', r.error)
        continue
      }
      const ev = evaluate(r.m, {})
      all[e.name][label] = { count: r.m.count, w: r.m.width ?? null, d: r.m.identity?.distance ?? null, dec: decision(r.m.identity?.distance ?? null), score: ev.score, hi: r.m.hi, range: r.m.range, detail: r.m.detail, yaw: r.m.yaw, roll: r.m.roll, ids: ev.integrity.signals.map((s) => s.id).join(',') }
    }
    // within-engine: re-encodes of the same photo agree with the plain JPEG
    const p = all[e.name].plain
    for (const label of Object.keys(files)) {
      const r = all[e.name][label]
      if (!r || r.error || label === 'plain') continue
      check(r.count === 1, e.name + ': ' + label + ' finds exactly one face', r)
      if (label.startsWith('exif')) {
        check(r.dec === 'match', e.name + ': ' + label + ' (EXIF orientation honoured) still matches the selfie (d=' + (r.d ?? 'n/a') + ')', r)
        check(Math.abs(r.score - p.score) <= 0.6, e.name + ': ' + label + ' score within 0.6 of the upright original (' + r.score + ' vs ' + p.score + ')', r)
        check(Math.abs(r.roll ?? 0) < 20, e.name + ': ' + label + ' head roll is near upright, so the picture was rotated correctly (roll=' + r.roll + ')', r)
      } else {
        check(Math.abs(r.score - p.score) <= 0.6, e.name + ': ' + label + ' score within 0.6 of the plain JPEG (' + r.score + ' vs ' + p.score + ')', r)
        if (label === 'adobe' || label === 'prophoto') note(e.name + ': ' + label + ' ICC -> score ' + r.score + ' d=' + (r.d == null ? 'n/a' : r.d.toFixed(3)) + ' hi=' + r.hi?.toFixed(1) + ' (plain ' + p.score + ' d=' + p.d?.toFixed(3) + ' hi=' + p.hi?.toFixed(1) + ')')
        else check(r.dec === p.dec, e.name + ': ' + label + ' same selfie decision as the plain JPEG', { r, p })
      }
    }
    await page.context().close()
  })
}
const names = Object.keys(all)
if (names.length > 1) {
  for (const label of Object.keys(files)) {
    const rows = names.map((n) => all[n][label]).filter((r) => r && !r.error)
    if (rows.length < 2) continue
    const sc = rows.map((r) => r.score)
    check(Math.max(...sc) - Math.min(...sc) <= 0.6, 'cross-engine: ' + label + ' score drift <= 0.6 (' + names.map((n) => n + '=' + all[n][label]?.score).join(' ') + ')')
    check(new Set(rows.map((r) => r.dec)).size === 1, 'cross-engine: ' + label + ' same selfie decision (' + names.map((n) => n + '=' + all[n][label]?.dec + '/' + all[n][label]?.d?.toFixed?.(3)).join(' ') + ')')
    check(new Set(rows.map((r) => r.count)).size === 1, 'cross-engine: ' + label + ' same face count', rows.map((r) => r.count))
    check(new Set(rows.map((r) => r.ids)).size === 1, 'cross-engine: ' + label + ' same integrity signals', names.map((n) => n + '=' + all[n][label]?.ids))
  }
}
for (const e of engines) await e.browser.close()
finish('cross-browser images')
