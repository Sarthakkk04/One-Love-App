// Policy only: weights, thresholds, caps, wording. analysis.js measures, this decides.
// Every factor returns a credit between 0 and 1 and is worth `max` points.
// The ten points are split by what research and dating-app guidance say moves
// first impressions: can people see you clearly (Technical, Trust), is it a
// well-made picture (Composition), and does it feel like a person looking back
// at you (Connection). See README "Why these weights".

export const spec = [
  { name: 'Face visibility', pillar: 'Trust', max: 1.5 },
  { name: 'Sharpness', pillar: 'Technical', max: 1.5 },
  { name: 'Lighting', pillar: 'Technical', max: 1.5 },
  { name: 'Framing', pillar: 'Composition', max: 1.25 },
  { name: 'Eye contact', pillar: 'Connection', max: 1 },
  { name: 'Pose', pillar: 'Composition', max: 0.75 },
  { name: 'Expression', pillar: 'Connection', max: 0.75 },
  { name: 'Background', pillar: 'Composition', max: 0.75 },
  { name: 'Resolution', pillar: 'Technical', max: 0.5 },
  { name: 'Authenticity', pillar: 'Trust', max: 0.5 },
]
export const weights = Object.fromEntries(spec.map((s) => [s.name, s.max]))
export const pillars = ['Technical', 'Composition', 'Connection', 'Trust']
export const pillarMax = Object.fromEntries(
  pillars.map((p) => [
    p,
    spec.filter((s) => s.pillar === p).reduce((a, s) => a + s.max, 0),
  ]),
)

// Score a retake is realistically able to reach on a factor.
const REACHABLE = 0.9
export const MAIN_AT = 7.5 // score needed to lead a profile
export const USABLE_AT = 6 // score needed to appear at all
// Face-descriptor distance to the live selfie (lower = more alike). Measured
// here: the same person in different photos 0.25-0.31, even from a small noisy
// webcam-like frame; strangers 0.55-0.86 (median 0.82). The model's usual cut
// is 0.6. A false accept matters more than a retry, so both cuts sit below it.
// dlib's own rule of thumb for "same person" is 0.6. Measured here: one person in
// other photos 0.24-0.31 (even from a weak webcam enrolment); strangers 0.59-0.84,
// the idol 0.73-0.77. So 0.58 blocks, and 0.5-0.58 is "weak": the photo may not
// lead, but it is not called someone else.
export const IDENTITY = { MATCH: 0.5, MISMATCH: 0.58 }
export const MIN_SIDE = 400 // shortest edge (px) that still reads as a photo

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))
// ramp(x, a, b): 0 at a, 1 at b, linear between. Works in either direction.
const ramp = (x, a, b) => clamp((x - a) / (b - a))
const r0 = Math.round
const r1 = (x) => Math.round(x * 10) / 10
const finite = (x) => typeof x === 'number' && Number.isFinite(x)
const str = (x) => (typeof x === 'string' ? x : '')

// Measurements this policy cannot do without, with the stand-in used when one
// is missing or not a finite number. Nothing here is ever a NaN, and the
// stand-ins are the unflattering ones, so an unreadable measurement can never
// help a photo. Anything replaced is listed in `_lost`; that adds a review
// signal and caps the score below USABLE_AT (see integrity() and evaluate()).
const NEED = { count: 0, width: 0, height: 0, size: 0, range: 0, hi: 0 }
const NEED_FACE = {
  offset: 0.5,
  eyeY: 0.75,
  clipped: 1,
  balance: 1,
  detail: 0,
  cheekDetail: 0,
  busy: 1,
}
// Head pose, gaze and expression. When any is unreadable the photo is scored
// as "face landmarks unavailable" (neutral rows, flagged as unmeasured).
const NEED_POSE = {
  yaw: 0,
  pitch: 0,
  roll: 0,
  gazeH: 0,
  gazeV: 0,
  smile: 0,
  blink: 0,
  frown: 0,
  jaw: 0,
  eyeRatio: 0.5,
}
function sane(input) {
  const m = { ...(input && typeof input === 'object' ? input : {}) }
  const lost = []
  const need = (defaults) => {
    for (const [k, d] of Object.entries(defaults))
      if (!finite(m[k])) {
        m[k] = d
        lost.push(k)
      }
  }
  need(NEED)
  if (m.count) need(NEED_FACE)
  m.hasLm = Boolean(m.hasLm)
  if (m.count === 1 && m.hasLm) {
    const before = lost.length
    need(NEED_POSE)
    if (lost.length > before) m.hasLm = false
  }
  if (!finite(m.bgPeople)) m.bgPeople = 0
  if (!finite(m.bgShare)) m.bgShare = 1
  if (m.confidence !== undefined && !finite(m.confidence)) m.confidence = 0
  // Whole pictures in one image: a count, so a whole number of at least 1.
  if (m.panels === undefined) m.panels = 1
  else if (!finite(m.panels)) {
    m.panels = 1
    lost.push('panels')
  } else m.panels = Math.max(1, Math.round(m.panels))
  if (m.dup !== undefined && !(Number.isInteger(m.dup) && m.dup >= 0))
    delete m.dup
  // Same text limits as clean() in server.mjs, so a local score reads the same
  // as the API's for a very long label or software string.
  m.shot =
    typeof m.shot === 'string' && m.shot
      ? m.shot.slice(0, 16)
      : m.size >= 0.5
        ? 'close-up'
        : m.size >= 0.22
          ? 'portrait'
          : m.size >= 0.1
            ? 'half-body'
            : 'full-body'
  m.mime = str(m.mime)
  if (m.aiMark) m.aiMark = str(m.aiMark) || 'AI marker'
  const e = m.exif && typeof m.exif === 'object' ? m.exif : {}
  m.exif = {
    make: str(e.make).slice(0, 80),
    model: str(e.model).slice(0, 80),
    software: str(e.software).slice(0, 80),
    ageYears: finite(e.ageYears) ? e.ageYears : undefined,
    year: finite(e.year) ? e.year : undefined,
  }
  if (m.identity) {
    const i = typeof m.identity === 'object' ? m.identity : {}
    // A distance that is not a finite number is "could not compare", never a match.
    m.identity = {
      // (+Infinity means "nothing alike", so it stays a mismatch)
      distance:
        finite(i.distance) || i.distance === Infinity ? i.distance : null,
      faces: finite(i.faces) ? i.faces : 0,
      unreadable: i.unreadable === true,
      skipped: i.skipped === true,
    }
  }
  if (m.mod && typeof m.mod !== 'object') m.mod = {}
  m._lost = lost
  return m
}

// Integrity layer: signals that a photo may not be an honest, current picture
// of the person, or is unsafe. These are SIGNALS FOR REVIEW, never proof, and
// never an accusation. Nothing here identifies anyone or looks at who they are.
// Client-side checks can be bypassed: a live service must repeat them on the
// server and add reverse-image search and a live-selfie check (see README).
const SCREENS = new Set(
  [
    '1170x2532',
    '1179x2556',
    '1290x2796',
    '1284x2778',
    '1242x2688',
    '1125x2436',
    '828x1792',
    '750x1334',
    '1080x1920',
    '1080x2400',
    '1080x2340',
    '1080x2412',
    '1440x3120',
    '1440x3200',
    '1344x2992',
    '1206x2622',
    '1320x2868',
  ].flatMap((s) => [s, s.split('x').reverse().join('x')]),
)
export function integrity(input, flags = {}) {
  return checkIntegrity(sane(input), flags)
}
// `m` has already been through sane().
function checkIntegrity(m, flags = {}) {
  const sig = []
  const high = (id, text) => sig.push({ id, level: 'high', text })
  const review = (id, text) => sig.push({ id, level: 'review', text })
  const e = m.exif
  if (m._lost.length)
    review(
      'unmeasured',
      'Some measurements of this photo were missing or unreadable (' +
        m._lost.join(', ') +
        '), so it could not be fully checked. Try analysing it again.',
    )
  if (m.mod && !finite(m.mod.explicit))
    review(
      'unscreened',
      'Our content screen gave no readable result for this photo, so a person should look.',
    )
  if (m.mod && m.mod.explicit >= 0.6)
    high(
      'explicit',
      'Our screen flagged possible explicit content (' +
        r0(m.mod.explicit * 100) +
        '% confidence). Not allowed on a profile.',
    )
  else if (flags.unsafe)
    high(
      'explicit',
      'You flagged this photo as private, explicit or without consent.',
    )
  const aiTool =
    /midjourney|stable.?diffusion|dall.?e|firefly|imagen|gemini|openart|leonardo/i.test(
      e.software || '',
    )
  if (aiTool || m.aiMark)
    high(
      'ai',
      'The file says it was made by an AI image tool (' +
        (aiTool ? e.software : m.aiMark) +
        '). Profiles must show real photos of the person.',
    )
  if (m.panels > 1)
    high(
      'collage',
      'This looks like a collage of ' +
        m.panels +
        ' pictures in one. Upload a single photo of you.',
    )
  if (m.identity) {
    const d = m.identity.distance
    if (d == null && m.identity.unreadable)
      high(
        'identity-unreadable',
        'A face is there, but it cannot be read as a real human face (a statue, idol, painting, mask or covered face), so it cannot be matched to you. Profile photos must show your own face.',
      )
    else if (d == null && m.identity.skipped)
      review(
        'identity-skipped',
        'You skipped the live selfie check, so we cannot confirm this photo is you. Verify with a quick selfie to unlock the lead-photo spot.',
      )
    else if (d == null)
      review(
        'identity-unchecked',
        'We could not compare this photo with your live selfie (no face large and clear enough). A photo has to be matched to you before it can lead.',
      )
    else if (d > IDENTITY.MISMATCH)
      high(
        'identity',
        'The face in this photo does not match the live selfie you verified with. Profile photos must show you.',
      )
    else if (d > IDENTITY.MATCH)
      review(
        'identity-weak',
        'We could only weakly match this face to your live selfie. Try a clearer, more recent photo facing the camera.',
      )
  }
  if (m.mod && !m.mod.explicit_ok && m.mod.sexy >= 0.8)
    review(
      'sexy',
      'Our screen is unsure about revealing content. Swimwear and beach photos can trigger this, so a person should look.',
    )
  const hasCamera = Boolean(e.make || e.model)
  const dims = m.width + 'x' + m.height
  if (
    !hasCamera &&
    (SCREENS.has(dims) || (m.mime === 'image/png' && m.height / m.width > 1.9))
  )
    review(
      'screenshot',
      'This looks like a screenshot or a photo saved from another app, not an original camera photo.',
    )
  if (
    /photoshop|lightroom|facetune|snapseed|picsart|meitu|remini|canva|gimp/i.test(
      e.software || '',
    )
  )
    review(
      'edited',
      'Saved by editing software (' +
        e.software +
        '). Heavy retouching hides how you really look.',
    )
  if (e.ageYears > 3)
    review(
      'old',
      'Taken about ' +
        r0(e.ageYears) +
        ' years ago' +
        (e.year === undefined ? '' : ' (' + e.year + ')') +
        '. Photos should be recent.',
    )
  if (
    m.count === 1 &&
    !hasCamera &&
    m.detail > 5 &&
    m.cheekDetail < 0.3 * m.detail
  )
    review(
      'smooth',
      'Skin is unusually smooth and there is no camera data, which can mean a beauty filter or retouching.',
    )
  if (m.dup !== undefined)
    review(
      'dup',
      'This is the same image as Photo ' +
        (m.dup + 1) +
        '. Upload different photos.',
    )
  if (flags.old)
    review('flag-old', 'You flagged this photo as outdated or heavily edited.')
  const level = sig.some((s) => s.level === 'high')
    ? 'high'
    : sig.length
      ? 'review'
      : 'clear'
  return { level, signals: sig }
}
export function evaluate(input, flags = {}) {
  const m = sane(input)
  flags = flags && typeof flags === 'object' ? flags : {}
  const solo = m.count === 1
  const sunglasses = solo && m.hasLm && m.size >= 0.08 && m.eyeRatio < 0.38
  const shaded = solo && m.hasLm && m.eyeRatio >= 0.38 && m.eyeRatio < 0.47
  // Blink and eye-darkness estimates are noise on tiny faces (under ~12% of the frame), so they are ignored there.
  const reliable = m.size >= 0.12
  const closed = solo && m.hasLm && reliable && m.blink > 0.55
  const covered = Boolean(flags.cover) || sunglasses
  const rows = []
  const add = (name, credit, reason, tip = '', evidence = '') => {
    const s = spec.find((x) => x.name === name)
    credit = clamp(credit)
    rows.push({
      name,
      pillar: s.pillar,
      max: s.max,
      credit,
      points: Math.round(s.max * credit * 100) / 100,
      reason,
      evidence,
      tip: credit < REACHABLE ? tip : '',
      gain:
        tip && credit < REACHABLE
          ? Math.round(s.max * (REACHABLE - credit) * 100) / 100
          : 0,
    })
  }
  const unmeasured = (name, why) =>
    add(name, 0.5, why + ' Scored neutral.', '', 'not measured')

  // ---- Face visibility ------------------------------------------------
  {
    let c = 1,
      reason = 'One face, eyes visible, nothing cutting it off.',
      tip = ''
    if (!m.count) {
      c = 0
      reason = 'No face could be found, even after zooming in.'
      tip = 'Use a photo where your face is clearly visible, facing the camera.'
    } else if (!solo) {
      c = 0.3
      reason =
        m.count + ' similar-sized faces found: it reads as a group photo.'
      tip = 'Use a solo photo as your lead, so people know which person is you.'
    } else {
      // A flag only ever hurts: on a photo already read as dark lenses it
      // must not lift the credit from 0.2 to 0.3.
      if (sunglasses) {
        c = 0.2
        reason = 'Your eyes look hidden behind dark lenses.'
        tip =
          'Take the sunglasses off. Eyes are the first thing people look for.'
      } else if (flags.cover) {
        c = 0.3
        reason = 'You flagged a covered face or dark glasses.'
        tip =
          'Show your full face with your eyes visible. Take off sunglasses or masks.'
      } else if (shaded) {
        c = 0.65
        reason =
          'Your eyes are partly in shadow (cap brim, hair or glasses glare).'
        tip = 'Tilt your face toward the light so your eyes are lit.'
      }
      if (m.cut) {
        c *= 0.6
        reason += ' Your head touches the edge of the frame.'
        tip ||= 'Leave a little space around your head so nothing is cut off.'
      }
      if (m.bgPeople) {
        c *= 0.85
        reason +=
          ' ' +
          m.bgPeople +
          ' smaller face' +
          (m.bgPeople > 1 ? 's' : '') +
          ' in the background.'
        tip ||= 'Pick a spot with nobody behind you so the focus stays on you.'
      }
    }
    add(
      'Face visibility',
      c,
      reason,
      tip,
      m.count
        ? 'eyes ' +
            (m.hasLm
              ? r0(clamp(m.eyeRatio, 0, 1) * 100) + '% as bright as cheeks'
              : 'n/a')
        : '',
    )
  }

  // ---- Sharpness (face crop re-sampled from the original pixels) --------
  if (!m.count)
    add(
      'Sharpness',
      0,
      'Nothing to measure without a face.',
      'Retake with your face in frame.',
    )
  else {
    // Grain can hide a blur: past detail ~18 the "edges" are mostly noise, so
    // the credit fades instead of reaching full marks.
    const c = ramp(m.detail, 1.5, 5.5) * (1 - 0.5 * ramp(m.detail, 18, 30))
    add(
      'Sharpness',
      c,
      c >= 0.9
        ? 'Eyes, hair and skin edges are crisp.'
        : c > 0.4
          ? 'The face is slightly soft.'
          : m.size < 0.12
            ? 'The face is too small to be crisp. It has only a few pixels of detail.'
            : 'The face is blurry or out of focus.',
      m.size < 0.12
        ? 'Take a closer shot, or crop in, so your face has more pixels.'
        : 'Tap your face to focus, hold the phone with both hands, and shoot in good light so the shutter is fast.',
      'detail ' + m.detail.toFixed(1) + ' (crisp ≥ 5.5)',
    )
  }

  // ---- Lighting: uses the brightest part of the face, so darker skin tones are
  // never penalised for being darker. Only exposure *problems* lose points. ----
  if (!m.count)
    add(
      'Lighting',
      ramp(m.range, 30, 80) * 0.5,
      'No face to light-check; measured the whole frame.',
      'Face a window so your face is evenly lit.',
    )
  else {
    // Full credit from a brightest-face-tone of 70: deep skin in good light
    // peaks around 70-100, and must not be read as underexposed.
    const exposure = ramp(m.hi, 40, 70)
    const blown = ramp(m.clipped, 0.03, 0.2) * 0.6
    const side = ramp(m.balance, 0.3, 0.7) * 0.45
    const flat = m.range < 28 ? 0.2 : 0
    const c = clamp(exposure * (1 - blown) * (1 - side) - flat)
    const why =
      exposure < 0.9
        ? 'Your face is underexposed (dark or backlit).'
        : blown > 0.1
          ? 'Bright patches on your face have lost detail.'
          : side > 0.1
            ? 'One side of your face is much brighter than the other (hard side light).'
            : flat
              ? 'The lighting is flat with little shape.'
              : 'Soft, even light with detail in the bright and shaded areas.'
    add(
      'Lighting',
      c,
      why,
      exposure < 0.9
        ? 'Turn to face a window or soft light. Never stand with a bright sky or lamp behind you.'
        : blown > 0.1
          ? 'Move out of direct sun into open shade, or turn off the flash.'
          : side > 0.1
            ? 'Rotate toward the light so both sides of your face get some of it.'
            : 'Shoot in soft daylight, like near a window or in open shade.',
      'brightest face tone ' +
        r0(m.hi) +
        '/255 · left/right gap ' +
        r0(m.balance * 100) +
        '%',
    )
  }

  // ---- Framing -------------------------------------------------------
  if (!solo)
    add(
      'Framing',
      0,
      m.count
        ? 'Single-person framing could not be checked.'
        : 'No face to frame.',
      'Use a solo photo with your face in the upper half of the frame.',
    )
  else {
    const small = ramp(m.size, 0.1, 0.3)
    const tight = m.size > 0.72 ? ramp(m.size, 0.95, 0.72) * 0.5 + 0.5 : 1
    const sizeC = Math.min(small, tight)
    const centre = 1 - ramp(m.offset, 0.12, 0.35) * 0.35
    const eyeLow = m.eyeY > 0.55 ? ramp(m.eyeY, 0.75, 0.55) * 0.5 + 0.5 : 1
    const wide = 1 - ramp(m.height > 0 ? m.width / m.height : 1, 1.3, 2) * 0.3
    const c = sizeC * centre * eyeLow * wide
    const pctSize = r0(m.size * 100)
    add(
      'Framing',
      c,
      m.size < 0.3
        ? 'Your face spans only ' +
            pctSize +
            '% of the frame width. This reads as a ' +
            m.shot +
            ' shot, not a headshot.'
        : tight < 1
          ? 'The crop is very tight on your face.'
          : centre < 0.9
            ? 'You sit off-centre toward one edge.'
            : eyeLow < 0.9
              ? 'Your eyes sit low in the frame, with lots of empty space above.'
              : wide < 1
                ? 'A wide landscape crop gets cut down on a profile card.'
                : 'Head and shoulders, with comfortable room around you.',
      m.size < 0.3
        ? 'Move closer or crop to head-and-shoulders so your face fills about 30–45% of the width.'
        : tight < 1
          ? 'Step back so your shoulders are in the frame.'
          : centre < 0.9
            ? 'Centre yourself, or use the thirds guide, with your eyes about a third from the top.'
            : eyeLow < 0.9
              ? 'Crop so your eyes sit about a third of the way down from the top.'
              : 'Use a vertical 4:5 crop. Dating apps display photos in portrait.',
      pctSize +
        '% width · ' +
        m.shot +
        ' · eyes ' +
        r0(m.eyeY * 100) +
        '% from top',
    )
  }

  // ---- Eye contact ---------------------------------------------------
  if (!solo)
    add(
      'Eye contact',
      0.3,
      'Eye contact is only judged for solo photos.',
      'Use a solo photo.',
      '',
    )
  else if (!m.hasLm)
    unmeasured(
      'Eye contact',
      'The face was too small or angled for gaze tracking.',
    )
  else {
    const away = Math.hypot(m.gazeH * 30, m.gazeV * 20) + m.yaw * 0.4
    const c = closed ? 0.1 : sunglasses ? 0.3 : Math.max(0.2, ramp(away, 30, 8))
    add(
      'Eye contact',
      c,
      closed
        ? 'Your eyes look closed or half-blinked.'
        : sunglasses
          ? 'Eye contact cannot be seen through dark lenses.'
          : c >= 0.9
            ? 'You look straight into the lens. It feels direct and personal.'
            : c > 0.5
              ? 'You look slightly off to one side.'
              : 'You are looking well away from the camera, so the shot reads as candid, not connecting.',
      closed
        ? 'Retake and take several frames. Look just above the lens for a natural, open-eyed look.'
        : 'Look into the lens, or just above it, with your head and eyes aimed the same way. Keep one candid shot for later in your profile.',
      'gaze ' + r0(away) + '° off the lens',
    )
  }

  // ---- Pose ----------------------------------------------------------
  if (!solo) add('Pose', 0.3, 'Pose is only judged for solo photos.', '', '')
  else if (!m.hasLm) unmeasured('Pose', 'Head angle could not be measured.')
  else {
    const yawC = ramp(m.yaw, 45, 20),
      pitchC = ramp(m.pitch, 35, 15),
      rollC = ramp(m.roll, 25, 8)
    const c = yawC * 0.5 + pitchC * 0.25 + rollC * 0.25
    add(
      'Pose',
      c,
      yawC < 0.8
        ? 'Your head is turned about ' + r0(m.yaw) + '° away from the camera.'
        : pitchC < 0.8
          ? 'The camera is ' +
            (m.pitch ? 'noticeably above or below' : 'off') +
            ' your eye line.'
          : rollC < 0.8
            ? 'Your head is tilted about ' + r0(m.roll) + '°.'
            : 'A relaxed, near-frontal angle. A slight turn would also be fine.',
      yawC < 0.8
        ? 'Turn your shoulders slightly but face the camera with your head.'
        : pitchC < 0.8
          ? 'Hold the camera at eye height, not below your chin or high above your head.'
          : 'Keep the camera level and your head straight.',
      'turn ' +
        r0(m.yaw) +
        '° · tilt ' +
        r0(m.roll) +
        '° · nod ' +
        r0(m.pitch) +
        '°',
    )
  }

  // ---- Expression (a presentation cue, not emotion inference) -----------
  if (!solo)
    add('Expression', 0.3, 'Expression is only judged for solo photos.', '', '')
  else if (!m.hasLm)
    unmeasured('Expression', 'Facial expression could not be measured.')
  else {
    const c = closed
      ? 0.15
      : reliable && m.jaw > 0.45
        ? 0.55
        : reliable && m.frown > 0.4
          ? 0.4
          : m.smile >= 0.3
            ? 1
            : m.smile >= 0.1
              ? 0.8
              : 0.55
    add(
      'Expression',
      c,
      closed
        ? 'Your eyes are shut, which hides your expression.'
        : reliable && m.jaw > 0.45
          ? 'Your mouth is wide open mid-speech or mid-laugh.'
          : reliable && m.frown > 0.4
            ? 'A tense or frowning expression. It can feel cold in a first impression.'
            : m.smile >= 0.3
              ? 'A natural, warm smile.'
              : m.smile >= 0.1
                ? 'A soft, calm half-smile.'
                : 'A neutral, serious expression. This is perfectly fine, but a little warmth helps first impressions.',
      closed
        ? 'Retake with your eyes open.'
        : 'Relax your shoulders, think of something genuinely funny, and let a real smile reach your eyes. Do not force it.',
      'smile signal ' + r0(m.smile * 100) + '%',
    )
  }

  // ---- Background ----------------------------------------------------
  if (!m.count)
    add(
      'Background',
      0.5,
      'Could not separate you from the background.',
      '',
      '',
    )
  else {
    const c = ramp(m.busy, 0.2, 0.04)
    add(
      'Background',
      c,
      m.bgShare < 0.04
        ? 'The frame is almost all subject, so nothing distracts.'
        : c >= 0.9
          ? 'The background is calm and does not compete with you.'
          : c > 0.4
            ? 'The background has noticeable detail behind you.'
            : 'The background is busy and pulls attention away from you.',
      'Step away from the busy backdrop or put some distance between you and it. Plain walls, foliage or soft blur work best.',
      'edge clutter ' + r0(m.busy * 100) + '%',
    )
  }

  // ---- Resolution ----------------------------------------------------
  {
    const side = Math.min(m.width, m.height)
    const facePx = m.size * side
    const c =
      0.5 * ramp(side, 300, 600) + 0.5 * (m.count ? ramp(facePx, 70, 200) : 0.5)
    add(
      'Resolution',
      c,
      c >= 0.9
        ? 'Plenty of pixels for a full-screen profile.'
        : 'The photo is ' +
            m.width +
            ' × ' +
            m.height +
            ' px with a face about ' +
            r0(facePx) +
            ' px wide. It may look pixelated.',
      'Use the original camera file, not a screenshot or a chat copy. Skip heavy zoom.',
      m.width + '×' + m.height + ' px',
    )
  }

  // ---- Authenticity & recency (signals only, nothing is verified) --------
  {
    const e = m.exif
    const editor =
      /photoshop|lightroom|facetune|snapseed|picsart|meitu|remini|midjourney|stable|dall|firefly|gimp|canva/i.test(
        e.software || '',
      )
    const lowTex =
      m.count === 1 && m.detail > 5 && m.cheekDetail < 0.3 * m.detail
    let c = e.make || e.model ? 1 : 0.8
    let reason =
      e.make || e.model
        ? 'Camera data is present (' +
          [e.make, e.model].filter(Boolean).join(' ') +
          ') with no editing software.'
        : 'No camera data. Common for shared photos, so not penalised. Authenticity is not verified.'
    let tip = ''
    const idd = m.identity?.distance
    if (m.identity && idd != null && idd <= IDENTITY.MATCH)
      reason = 'The face matches your live selfie. ' + reason
    if (m.identity && idd != null && idd > IDENTITY.MATCH) {
      c = idd > IDENTITY.MISMATCH ? 0 : 0.4
      reason =
        idd > IDENTITY.MISMATCH
          ? 'The face does not match your live selfie.'
          : 'The face only weakly matches your live selfie.'
      tip = 'Use a recent, clear photo of yourself looking at the camera.'
    }
    if (m.panels > 1) {
      c = 0
      reason = 'This is a collage of ' + m.panels + ' pictures.'
      tip = 'Upload one photo, not several joined together.'
    }
    if (m.aiMark) {
      c = 0
      reason = 'The file carries an AI-generated content marker.'
      tip = 'Use a real photo of yourself.'
    }
    if (editor) {
      c = 0.5
      reason = 'Saved by editing software (' + e.software + ').'
      tip =
        'Lightly edited photos are fine; heavy retouching or filters are not. Use the plain original.'
    }
    if (e.ageYears > 2) {
      c = Math.min(c, 0.55)
      reason =
        'Captured ' +
        (e.year === undefined ? '' : 'in ' + e.year + ', ') +
        'about ' +
        r0(e.ageYears) +
        ' years ago.'
      tip =
        'Use a photo from the last year or two so the person who meets you recognises you.'
    }
    if (lowTex) {
      c *= 0.75
      reason +=
        ' The skin looks unusually smooth, which can mean a beauty filter.'
      tip ||=
        'Turn off beauty filters and smoothing. Natural texture builds trust.'
    }
    if (flags.old) {
      c = Math.min(c, 0.2)
      reason = 'You flagged this photo as outdated or heavily edited.'
      tip = 'Replace it with a recent, honest photo.'
    }
    add(
      'Authenticity',
      c,
      reason,
      tip,
      (finite(idd) ? 'face distance ' + idd.toFixed(2) + ' · ' : '') +
        (e.year
          ? 'taken ' + e.year
          : e.software
            ? 'software: ' + e.software
            : 'no metadata'),
    )
  }

  // ---- Combine: weighted sum, then caps for hard problems ----------------
  const raw = rows.reduce((s, r) => s + r.points, 0)
  const credit = (n) => rows.find((r) => r.name === n).credit
  const integ = checkIntegrity(m, flags)
  const blocked = integ.level === 'high' || Boolean(flags.old)
  const sigIds = integ.signals.map((s) => s.id)
  // A photo that fails a trust check must not look like a good score. The cap
  // keeps its ring in the red; the reason is shown in the red box. Every cap
  // that applies is collected and the LOWEST wins (the first listed on a tie),
  // so a photo with one more problem can never score higher.
  const caps = []
  if (!m.count) caps.push([2, 'No face confirmed.'])
  else {
    if (sigIds.includes('identity') || sigIds.includes('identity-unreadable'))
      caps.push([3, 'This is not a face that matches your live selfie.'])
    if (sigIds.includes('collage'))
      caps.push([3, 'A collage is not a single photo of you.'])
    if (sigIds.includes('identity-weak'))
      caps.push([6, 'Only a weak match with your live selfie.'])
    if (sigIds.includes('identity-skipped'))
      caps.push([
        4,
        'Not verified: scores stay low until you take the live selfie check.',
      ])
    if (sigIds.includes('ai'))
      caps.push([3, 'The file is marked as AI-generated.'])
    if (integ.level === 'high')
      caps.push([4, 'A trust check blocked this photo.'])
    if (flags.old)
      caps.push([4, 'You flagged this photo as outdated or heavily edited.'])
    if (!solo) caps.push([5, 'A group photo cannot be a lead photo.'])
    if (covered) caps.push([5, 'Covered eyes or face.'])
    if (Math.min(m.width, m.height) < MIN_SIDE)
      caps.push([5, 'The picture is too small (under ' + MIN_SIDE + ' px).'])
    if (m._lost.length)
      caps.push([
        5.5,
        'Some measurements were missing, so it was not fully checked.',
      ])
    if (credit('Sharpness') < 0.2) caps.push([5.5, 'The face is too blurry.'])
    if (credit('Lighting') < 0.2) caps.push([5.5, 'Exposure hides the face.'])
    if (Math.abs(m.roll) >= 45)
      caps.push([5.5, 'The head is sideways (rotate the photo upright).'])
    if (closed) caps.push([6, 'Eyes closed.'])
    if (m.size < 0.12) caps.push([6, 'Face is too small to be a lead photo.'])
  }
  const capWhy = caps.reduce((a, b) => (b[0] < a[0] ? b : a), [10, ''])
  const cap = capWhy[0]
  const score = Math.min(cap, r1(raw))
  const eyeOk = credit('Eye contact') >= 0.5
  const role = blocked
    ? 'skip'
    : score >= MAIN_AT && m.size >= 0.2 && eyeOk && integ.level === 'clear'
      ? 'main'
      : score >= USABLE_AT
        ? 'support'
        : 'skip'
  const roleNote =
    role === 'support' && integ.level === 'review'
      ? 'Held back from lead: some integrity signals need a human look (see below). These are signals, not proof.'
      : role === 'main'
        ? 'Strong enough to lead your profile: clear face, good light, looking at the viewer.'
        : role === 'support'
          ? m.size < 0.2
            ? 'Your face is small in this frame. It works well as a 3rd to 5th photo that shows your style and setting, not as your lead.'
            : score >= MAIN_AT && !eyeOk
              ? 'A candid look-away is a great second or third photo. Your lead should show your face looking at the viewer.'
              : 'Fix the points below before you use it as your lead.'
          : integ.level === 'high'
            ? 'A trust check blocked this photo, whatever its picture quality. See the red box below.'
            : blocked
              ? 'A flag you set overrides the score.'
              : 'Retake it using the plan below. It is better left out of your profile for now.'
  const verdict = {
    main: 'Suitable. Use as your main photo.',
    support: 'Usable as a supporting photo, not your lead.',
    skip: 'Not suitable. Choose another photo.',
  }[role]

  const note =
    integ.signals.find((x) => x.level === 'high')?.text ||
    (flags.unsafe
      ? 'Safety flag · Skip private, explicit or non-consensual content.'
      : flags.old
        ? 'Flagged as outdated or heavily edited. Use a recent, representative photo.'
        : '')

  // ---- Explanations ---------------------------------------------------
  const lost = rows
    .map((r) => ({
      name: r.name,
      lost: r1(r.max - r.points),
      pillar: r.pillar,
    }))
    .filter((r) => r.lost >= 0.15)
    .sort((a, b) => b.lost - a.lost)
  const strengths = rows
    .filter((r) => r.credit >= 0.9)
    .sort((a, b) => b.max - a.max)
  const fixes = rows
    .filter((r) => r.tip && r.gain >= 0.1)
    .sort((a, b) => b.gain - a.gain)
  let running = raw
  const plan = fixes.map((r) => {
    running += r.gain
    return {
      name: r.name,
      tip: r.tip,
      gain: r.gain,
      after: Math.min(r1(running), 9.5),
    }
  })
  const potential = blocked
    ? null
    : Math.min(9.5, r1(raw + fixes.reduce((s, r) => s + r.gain, 0)))
  const pillarScores = Object.fromEntries(
    pillars.map((p) => [
      p,
      {
        // rounded to one place, but never shown above the pillar's maximum
        got: Math.min(
          pillarMax[p],
          r1(
            rows
              .filter((r) => r.pillar === p)
              .reduce((s, r) => s + r.points, 0),
          ),
        ),
        max: pillarMax[p],
      },
    ]),
  )
  const headline = (() => {
    if (!m.count)
      return 'We could not find a face, so this cannot work as a profile photo.'
    if (integ.level === 'high')
      return 'Blocked before scoring matters: this cannot be used as a profile photo.'
    const top = strengths.slice(0, 2).map((r) => r.name.toLowerCase())
    const cap1 = (t) => t.charAt(0).toUpperCase() + t.slice(1)
    const weak = lost.slice(0, 2).map((r) => r.name.toLowerCase())
    if (score >= 9)
      return (
        'Excellent. ' +
        (top.length
          ? 'Strong ' + top.join(' and ') + ' leave almost nothing to fix.'
          : '')
      )
    const why = weak.length
      ? 'held back by ' + weak.join(' and ')
      : 'with only small gaps'
    return (
      (score >= 7 ? 'Good, but ' : 'Needs work, ') +
      why +
      '.' +
      (top.length ? ' ' + cap1(top.join(' and ')) + ' work in its favour.' : '')
    )
  })()

  return {
    rows,
    score,
    verdict,
    role,
    roleNote,
    note,
    integrity: integ,
    cap,
    capWhy: capWhy[1],
    raw,
    blocked,
    lost,
    strengths: strengths.map((r) => r.name),
    plan,
    potential,
    pillarScores,
    headline,
    confidence: m.confidence ?? 1,
  }
}

// Photos that may lead come before photos held back from leading, whatever the
// score. Items without a role (or a score that is not a number) rank neutrally.
const ROLE_ORDER = { main: 0, support: 1, skip: 2 }
const roleOf = (x) =>
  Object.hasOwn(ROLE_ORDER, x.role) ? ROLE_ORDER[x.role] : 1
const scoreOf = (x) => (finite(x.score) ? x.score : -1)
export function rank(items) {
  return [...items].sort(
    (a, b) =>
      Number(!!a.blocked) - Number(!!b.blocked) ||
      roleOf(a) - roleOf(b) ||
      scoreOf(b) - scoreOf(a) ||
      a.id - b.id,
  )
}

// Plain-English reason why each photo sits where it does.
export function compare(items) {
  const ordered = rank(items)
  return ordered.map((a, i) => {
    const b = ordered[i + 1]
    if (a.blocked)
      return {
        id: a.id,
        text: 'Moved to the end because of a safety or recency flag, whatever its score.',
      }
    if (!b)
      return {
        id: a.id,
        text:
          ordered.length > 1
            ? 'Lowest-ranked photo. ' +
              (a.lost[0] ? a.lost[0].name + ' cost it the most.' : '')
            : '',
      }
    const diffs = a.rows
      .map((r) => ({
        name: r.name,
        d: r.points - b.rows.find((x) => x.name === r.name).points,
      }))
      .filter((d) => d.d >= 0.15)
      .sort((x, y) => y.d - x.d)
      .slice(0, 3)
    if (b.blocked) return { id: a.id, text: 'Ranks above the flagged photo.' }
    if (roleOf(a) < roleOf(b) && !(scoreOf(a) > scoreOf(b) && diffs.length))
      return {
        id: a.id,
        text:
          'Beats photo ' +
          (b.id + 1) +
          ' because it is allowed to ' +
          (a.role === 'main' ? 'lead' : 'be used') +
          ' and that one is held back, whatever its score.',
      }
    if (!diffs.length)
      return {
        id: a.id,
        text: 'Tied on score with the next photo. Upload order breaks the tie.',
      }
    return {
      id: a.id,
      text:
        'Beats photo ' +
        (b.id + 1) +
        ' mainly on ' +
        diffs
          .map((d) => d.name.toLowerCase() + ' (+' + r1(d.d) + ')')
          .join(', ') +
        '.',
    }
  })
}
