import React, { useEffect, useRef, useState } from 'react'
import { Camera, Check, LoaderCircle, ShieldCheck, X } from 'lucide-react'
import { ready, inspect } from './analysis'
import { average, distance, saveReference } from './identity'

// Live selfie check, done once. Camera only: there is no way to upload a file
// here, which is the point. The person must be in front of the lens, and must
// do a couple of random things a held-up photo cannot: turn, smile, blink.
// Only two face descriptors (128 numbers each) are kept. The frames are dropped.
const POOL = {
  turn: 'Turn your head a little to either side',
  smile: 'Give a natural smile',
  blink: 'Blink slowly, once',
}
const FRONT = 'Look straight at the camera'
const BACK = 'Now look straight at the camera again'
const STEP_MS = 14000 // time allowed per step
const NOTICE_MS = 3500 // how long the reason for a restart stays on screen

// What the two straight-on frames must look like. Those two frames are the only
// thing every later photo is compared with, so they are held to a higher bar than
// the liveness steps in between. A dim, grainy or soft enrolment makes the stored
// descriptors vague: strangers then land closer to them (false accepts) and the
// user's own clean photos land further away (false "weak match"). Calibrated on
// simulated webcams in tests/identity/REPORT.md: a clean enrolment keeps strangers
// at >= 0.54, a poor one (mean luminance ~50, noise 14, blur 1.2) lets one in at 0.43.
const SAME_PERSON = 0.45 // front and back frames must be this alike (clean pairs: ~0.25)
const LOOSE = { size: 0.22, dark: 45, bright: 225 } // liveness steps
const STRICT = { size: 0.24, dark: 55, bright: 215 } // front and back frames, first seconds
const RELAX_MS = 6000 // after this long on one frame, accept any usable one: never a dead end
const SOFT = 3.5 // mean |Laplacian| of the face at 96 px wide: below = out of focus
const GRAINY = 26 // ... above = sensor noise (clean 8..13, noise sigma 14 gives 21)

const frontal = (s) =>
  Math.abs(s.yaw) < 14 && Math.abs(s.pitch) < 20 && s.blink < 0.35

// Detail of the face, from the live frame: the face box is resampled to 96 px
// wide (which averages most sensor noise away) and the mean absolute Laplacian
// is taken. Low = soft / out of focus. Very high = grain.
let scratch
function detail(cv, s) {
  const W = 96,
    H = 120
  scratch ??= document.createElement('canvas')
  scratch.width = W
  scratch.height = H
  const x = scratch.getContext('2d', { willReadFrequently: true })
  x.imageSmoothingQuality = 'high'
  const fw = s.size * cv.width
  x.drawImage(
    cv,
    s.centre[0] * cv.width - fw / 2,
    s.centre[1] * cv.height - fw * 0.625,
    fw,
    fw * 1.25,
    0,
    0,
    W,
    H,
  )
  const d = x.getImageData(0, 0, W, H).data
  const v = new Float32Array(W * H)
  for (let i = 0; i < v.length; i++)
    v[i] = 0.213 * d[i * 4] + 0.715 * d[i * 4 + 1] + 0.072 * d[i * 4 + 2]
  let sum = 0
  for (let y = 1; y < H - 1; y++)
    for (let i = y * W + 1; i < y * W + W - 1; i++)
      sum += Math.abs(4 * v[i] - v[i - 1] - v[i + 1] - v[i - W] - v[i + W])
  return sum / ((W - 2) * (H - 2))
}

// Why a straight-on frame cannot be used yet, or '' when it can. `strict` is
// true for the front and back frames.
function problem(s, cv, strict, relaxed) {
  if (relaxed) strict = false
  const need = strict ? STRICT : LOOSE
  if (s.size < need.size)
    return strict
      ? 'Come closer. Your face should fill most of the oval.'
      : 'Come a little closer.'
  if (s.light < need.dark)
    return strict
      ? 'Too dark for a clear selfie. Face a window or a lamp.'
      : 'It is too dark. Face a light.'
  if (s.light > need.bright) return 'Too bright. Move away from the light.'
  if (!strict || !frontal(s)) return ''
  const sharp = detail(cv, s)
  if (sharp < SOFT)
    return 'The picture is soft. Hold still and clean the camera lens.'
  if (sharp > GRAINY)
    return 'The picture is grainy. Add more light on your face.'
  return ''
}

// Fisher-Yates: every order is equally likely (sort(() => Math.random() - 0.5)
// is not, and favoured the weakest challenge).
function shuffle(a) {
  const r = crypto.getRandomValues(new Uint32Array(a.length))
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor((r[i] / 2 ** 32) * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}
// Dev/test only: ?challenges=turn,smile pins the challenges.
function pick() {
  const pinned = import.meta.env.DEV
    ? new URLSearchParams(location.search).get('challenges')
    : null
  const pins = pinned
    ? [...new Set(pinned.split(',').filter((k) => Object.hasOwn(POOL, k)))]
    : []
  const ids = pins.length ? pins : shuffle(Object.keys(POOL)).slice(0, 2)
  return [
    { id: 'front', text: FRONT },
    ...ids.map((k) => ({ id: k, text: POOL[k] })),
    { id: 'back', text: BACK },
  ]
}

// What the person is told, by the kind of failure. Raw browser text (for example
// "Could not start video source") means nothing to them.
const fault = (name) => Object.assign(new Error(name), { name })
const WHY = {
  NotAllowedError:
    'Camera access was blocked. Allow the camera for this site, then try again.',
  SecurityError:
    'Camera access was blocked. Allow the camera for this site, then try again.',
  NotFoundError: 'No camera was found on this device.',
  DevicesNotFoundError: 'No camera was found on this device.',
  NotReadableError:
    'Your camera is in use by another app. Close it (for example Zoom or Teams), then try again.',
  TrackStartError:
    'Your camera is in use by another app. Close it (for example Zoom or Teams), then try again.',
  OverconstrainedError:
    'This camera cannot give a usable picture. Try another camera.',
  ConstraintNotSatisfiedError:
    'This camera cannot give a usable picture. Try another camera.',
  AbortError: 'The camera was interrupted. Please try again.',
  Unsupported: 'This browser cannot open the camera.',
  TrackEnded:
    'The camera stopped. Check that it is still connected, then try again.',
  ModelFailed:
    'The face check could not be loaded. Check your connection and try again.',
  SaveFailed:
    'Your browser would not save the check (storage is full or blocked). Free some space or allow site data, then try again.',
}
const explain = (e, otherwise) => WHY[e?.name] || otherwise

const goodPrint = (p) =>
  Array.isArray(p) && p.length === 128 && p.every(Number.isFinite)

export default function Enroll({ onDone, onSkip }) {
  const video = useRef(),
    frame = useRef(null),
    gen = useRef(0), // bumped by every stop(): older starts and loops must quit
    stream = useRef(null),
    busy = useRef(false), // a start is in flight or the camera is open
    timer = useRef(0)
  // intro | asking (waiting for the permission prompt) | live | error
  const [phase, setPhase] = useState('intro')
  const [steps, setSteps] = useState([])
  const [at, setAt] = useState(0)
  const [hint, setHint] = useState('')
  const [notice, setNotice] = useState('') // why the check restarted, kept readable
  const [error, setError] = useState('')

  // Not `video.current.srcObject`: React clears refs before this cleanup runs on
  // unmount, which used to leave the camera on. The stream has its own ref.
  useEffect(() => () => stop(), [])

  // Keep keyboard focus on a control when the one the user just used goes away
  // (Open camera -> Cancel, Cancel -> Open camera). Not on first render.
  const root = useRef(null),
    seen = useRef(false)
  useEffect(() => {
    if (!seen.current) {
      seen.current = true
      return
    }
    const live = phase === 'live' || phase === 'asking'
    root.current?.querySelector(live ? '.ghost' : '.primary')?.focus()
  }, [phase])
  function stop() {
    gen.current++
    busy.current = false
    clearTimeout(timer.current)
    const s = stream.current
    stream.current = null
    s?.getTracks().forEach((t) => t.stop())
    const v = video.current
    if (v) {
      v.srcObject?.getTracks?.().forEach((t) => t.stop())
      v.srcObject = null
    }
  }
  // Something went wrong: release the camera and say why.
  function fail(e, otherwise) {
    stop()
    setNotice('')
    setPhase('error')
    setError(explain(e, otherwise))
  }
  function cancel() {
    stop()
    setNotice('')
    setError('')
    setPhase('intro')
  }
  async function start() {
    if (busy.current) return // a second click while the first start is pending
    busy.current = true
    const my = ++gen.current
    const stale = () => my !== gen.current
    const camera = 'The camera could not be started. Please try again.'
    let started = false // the frame loop is running
    setError('')
    setNotice('')
    setPhase('asking')
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw fault('Unsupported')
      const s = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
        audio: false,
      })
      if (stale()) {
        // cancelled or left the screen while the prompt was open
        s.getTracks().forEach((t) => t.stop())
        return
      }
      stream.current = s
      // unplugged, permission revoked, taken by another app
      s.getTracks().forEach((t) =>
        t.addEventListener('ended', () => {
          if (!stale()) fail(fault('TrackEnded'), camera)
        }),
      )
      setPhase('live')
      setHint('Starting the camera…')
      video.current.srcObject = s
      await video.current.play()
      if (stale()) return
      await ready().catch(() => {
        throw fault('ModelFailed')
      })
      if (stale()) return
      started = true
      await run(pick(), my)
    } catch (e) {
      if (!stale())
        fail(
          e,
          started
            ? 'The check stopped unexpectedly. Please try again.'
            : camera,
        )
    }
  }
  // The loop. All mutable state lives in locals so stale renders cannot race it.
  // It ends as soon as `my` is no longer the current start (cancel, unmount, error).
  async function run(list, my) {
    setSteps(list)
    let i = 0,
      hold = 0,
      since = Date.now(),
      sawOpen = false,
      blocker = '' // what kept the straight-on frame from being used
    const prints = {}
    // Several frames per straight-on shot are averaged (less sensor noise), and a
    // smiling frame is kept as a third reference (people rarely match with a
    // neutral face only).
    const bank = { front: [], back: [] },
      extra = []
    setAt(0)
    const restart = (why) => {
      bank.front = []
      bank.back = []
      extra.length = 0
      setNotice(why)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setNotice(''), NOTICE_MS)
      list = pick()
      setSteps(list)
      i = hold = 0
      sawOpen = false
      blocker = ''
      since = Date.now()
      setAt(0)
    }
    frame.current ??= document.createElement('canvas')
    while (my === gen.current) {
      await new Promise((r) => setTimeout(r, 130))
      if (my !== gen.current) return
      const t = stream.current?.getVideoTracks()[0]
      if (!t || t.readyState === 'ended') return fail(fault('TrackEnded'))
      const v = video.current
      if (!v?.videoWidth) continue
      const cv = frame.current
      cv.width = v.videoWidth
      cv.height = v.videoHeight
      cv.getContext('2d').drawImage(v, 0, 0)
      const s = await inspect(cv)
      if (my !== gen.current) return
      if (Date.now() - since > STEP_MS) {
        restart(
          blocker
            ? blocker + ' Let’s start again.'
            : 'That took too long. Let’s start again with new steps.',
        )
        continue
      }
      const step = list[i]
      const capture = step.id === 'front' || step.id === 'back'
      if (s.count !== 1) {
        hold = 0
        setHint(
          s.count
            ? 'Only one face, please.'
            : 'We can’t see your face. Move into the frame.',
        )
        continue
      }
      const why = problem(s, cv, capture, Date.now() - since > RELAX_MS)
      blocker = capture ? why : ''
      if (why) {
        hold = 0
        setHint(why)
        continue
      }
      let ok = false
      if (capture) {
        hold = frontal(s) ? hold + 1 : 0
        ok = hold >= 3
        setHint(frontal(s) ? 'Hold still…' : step.text)
      } else if (step.id === 'turn') {
        hold = Math.abs(s.yaw) >= 22 ? hold + 1 : 0
        ok = hold >= 2
        setHint(step.text)
      } else if (step.id === 'smile') {
        hold = s.smile >= 0.45 ? hold + 1 : 0
        ok = hold >= 2
        setHint(step.text)
      } else if (step.id === 'blink') {
        if (s.blink < 0.2) sawOpen = true
        ok = sawOpen && s.blink > 0.5
        setHint(step.text)
      }
      if (!ok) continue
      if (capture) {
        // freeze this frame as a face print
        const p = (await inspect(cv, true)).print
        if (my !== gen.current) return
        if (!goodPrint(p)) {
          hold = 0
          continue
        }
        bank[step.id].push(p)
        if (bank[step.id].length < 3) continue // keep holding for more frames
        prints[step.id] = average(bank[step.id])
      } else if (step.id === 'smile' && Math.abs(s.yaw) < 20) {
        const p = (await inspect(cv, true)).print
        if (my !== gen.current) return
        if (goodPrint(p) && extra.length < 2) extra.push(p)
      }
      i++
      hold = 0
      sawOpen = false
      since = Date.now()
      setAt(i)
      if (i < list.length) continue
      // all steps done: the same person must be in both straight-on frames
      if (distance(prints.front, prints.back) > SAME_PERSON) {
        restart(
          'The face changed between the two straight-on frames. Face the light, keep still, and we’ll start again.',
        )
        continue
      }
      const refs = [prints.front, prints.back, ...extra]
      try {
        saveReference(refs)
      } catch {
        return fail(fault('SaveFailed'))
      }
      stop()
      onDone(refs)
      return
    }
  }
  return (
    <div className="enroll" ref={root}>
      <div className="camera" hidden={phase !== 'live'}>
        <video ref={video} playsInline muted />
        <div className="oval" aria-hidden="true" />
      </div>
      {phase === 'live' ? (
        <>
          <ol className="steps">
            {steps.map((s, k) => (
              <li key={k} className={k < at ? 'done' : k === at ? 'now' : ''}>
                <span>{k < at ? <Check /> : k + 1}</span>
                {s.text}
              </li>
            ))}
          </ol>
          {notice && (
            <p className="notice" role="status">
              <strong>{notice}</strong>
            </p>
          )}
          <p className="hint" role="status">
            {hint}
          </p>
          <button className="ghost" onClick={cancel}>
            <X /> Cancel
          </button>
          {onSkip && (
            <button className="link" onClick={() => (cancel(), onSkip())}>
              Camera not working? Continue without verifying
            </button>
          )}
        </>
      ) : (
        <>
          <span className="icon">
            <ShieldCheck />
          </span>
          <strong>Verify it’s you, once</strong>
          <p>
            Take a live selfie with your camera and follow a few short prompts.
            Every photo you add later is checked against it, so only photos of{' '}
            <i>you</i> get through.
          </p>
          <small>
            We keep three or four sets of values, at most 512 numbers in all,
            describing your face, not the picture. They stay in this browser.
            The camera stops the moment you finish.
          </small>
          {error && <p role="alert">{error}</p>}
          {phase === 'asking' && (
            <p role="status">
              Waiting for camera permission. Choose Allow in the prompt.
            </p>
          )}
          <button
            className="primary"
            onClick={start}
            disabled={phase === 'asking'}
            aria-busy={phase === 'asking'}
          >
            {phase === 'asking' ? <LoaderCircle /> : <Camera />}
            {phase === 'asking'
              ? 'Waiting for permission…'
              : phase === 'error'
                ? 'Try again'
                : 'Open camera'}
          </button>
          {phase === 'asking' && (
            <button className="ghost" onClick={cancel}>
              <X /> Cancel
            </button>
          )}
          {onSkip && (
            <button className="link" onClick={onSkip}>
              Skip for now, I’ll verify later
            </button>
          )}
        </>
      )}
    </div>
  )
}
