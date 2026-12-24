import React, { useState, useRef, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Heart,
  CircleHelp,
  X,
  ImagePlus,
  Images,
  Image as Picture,
  LockKeyhole,
  ArrowRight,
  ArrowLeft,
  Printer,
  Sparkles,
  ScanFace,
  Check,
  ChevronRight,
  LoaderCircle,
  ShieldCheck,
  Eye,
  Scale,
  TrendingUp,
} from 'lucide-react'
import '@fontsource-variable/dm-sans/wght.css'
import '@fontsource-variable/fraunces/wght.css'
import '@fontsource-variable/fraunces/wght-italic.css'
import './style.css'
import {
  evaluate,
  rank,
  compare,
  spec,
  weights,
  pillars,
  MAIN_AT,
  USABLE_AT,
  IDENTITY,
} from './score'
import { analyze, inspect, prints } from './analysis'
import * as identity from './identity'
import Enroll from './enroll'

if (import.meta.env.DEV) {
  // calibration probes, dev only
  window.__analyze = analyze
  window.__inspect = inspect
  window.__prints = prints
  window.__identity = identity
}
const BASE = import.meta.env.BASE_URL
const samples = ['sample0.jpg', 'sample1.jpg', 'sample2.jpg'].map(
  (f) => BASE + f,
)
const checks = {
  cover: 'Dark glasses or a covered face',
  old: 'Outdated or heavily edited',
  unsafe: 'Explicit, private or missing consent',
}

const roleLabel = {
  main: 'Lead photo',
  support: 'Supporting photo',
  skip: 'Skip',
}
const API_TIMEOUT_MS = 20000
const num = (v) => typeof v === 'number' && Number.isFinite(v)
const text = (v) => typeof v === 'string'
const textOrNone = (v) => v == null || typeof v === 'string'
// Is this API result complete enough to render? Anything else is treated as a
// failure for that photo and scored locally instead of crashing the report.
function usable(r) {
  if (!r || typeof r !== 'object') return false
  const rows = Array.isArray(r.rows) ? r.rows : []
  return (
    num(r.score) &&
    num(r.raw) &&
    num(r.cap) &&
    num(r.confidence) &&
    text(r.verdict) &&
    text(r.headline) &&
    text(r.roleNote) &&
    textOrNone(r.note) &&
    textOrNone(r.capWhy) &&
    roleLabel[r.role] !== undefined &&
    spec.every((s) => rows.some((x) => x?.name === s.name)) &&
    rows.every(
      (x) =>
        x &&
        text(x.name) &&
        text(x.reason) &&
        textOrNone(x.evidence) &&
        num(x.points) &&
        num(x.max) &&
        num(x.credit),
    ) &&
    r.integrity &&
    ['clear', 'review', 'high'].includes(r.integrity.level) &&
    Array.isArray(r.integrity.signals) &&
    r.integrity.signals.every((s) => s && text(s.id) && text(s.text)) &&
    r.pillarScores &&
    pillars.every(
      (p) => num(r.pillarScores[p]?.got) && num(r.pillarScores[p]?.max),
    ) &&
    Array.isArray(r.plan) &&
    r.plan.every((p) => p && text(p.name) && text(p.tip) && num(p.gain)) &&
    Array.isArray(r.lost) &&
    r.lost.every((x) => x && text(x.name)) &&
    (r.potential === null || num(r.potential))
  )
}
// The verdict is decided by the DatePe scoring API (same score.js policy, run on
// the server so the browser cannot edit it). Only measurements are sent, never
// the photo, the selfie or its face numbers. Each photo is labelled by where its
// result really came from: if the API is unreachable, slow (20 s), or answers
// with something unusable for a photo, that photo is scored locally and says so.
async function scoreOnApi(items, outer) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), API_TIMEOUT_MS)
  const cancel = () => ctl.abort()
  outer?.addEventListener('abort', cancel)
  let results = []
  try {
    const res = await fetch(BASE + 'api/score', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: ctl.signal,
      body: JSON.stringify({
        items: items.map((i) => ({
          id: i.id,
          flags: i.flags,
          metrics: { ...i.metrics, overlay: undefined, hash: undefined },
        })),
      }),
    })
    if (!res.ok) throw Error('api ' + res.status)
    const body = await res.json()
    if (!Array.isArray(body?.results)) throw Error('api returned no results')
    results = body.results
  } catch (e) {
    console.warn(
      'Scoring API unavailable, scored locally.',
      ctl.signal.aborted ? 'no answer in time' : String(e?.message ?? e),
    )
  } finally {
    clearTimeout(timer)
    outer?.removeEventListener('abort', cancel)
  }
  return items.map((i) => {
    const r = results.find((x) => x?.id === i.id)
    if (usable(r))
      return {
        ...i,
        ...r,
        id: i.id,
        src: i.src,
        metrics: i.metrics,
        flags: i.flags,
        via: 'api',
      }
    return { ...i, ...evaluate(i.metrics, i.flags), via: 'local' }
  })
}
const confLabel = (c) => (c >= 0.85 ? 'High' : c >= 0.55 ? 'Medium' : 'Low')
const fmt = (n) => +n.toFixed(2)

function Header() {
  const dialog = useRef()
  return (
    <header>
      <div className="brand">
        <span>
          <Heart fill="currentColor" />
        </span>
        DatePe
      </div>
      <button onClick={() => dialog.current.showModal()}>
        <CircleHelp />
        How it works
      </button>
      <dialog ref={dialog} aria-label="How it works">
        <div className="dialog-head">
          <h2>How it works</h2>
          <button aria-label="Close" onClick={() => dialog.current.close()}>
            <X />
          </button>
        </div>
        <p>
          Pick one photo or compare three. Everything runs in this browser, so
          your photo is never uploaded. Only use adult photos you have
          permission to analyze.
        </p>
        <h3>Two vision models, then our own rules</h3>
        <p>
          MediaPipe FaceLandmarker reads head pose, gaze and expression. A
          second detector, BlazeFace, cross-checks the face count. If they
          disagree we lower our confidence instead of guessing. Our rules then
          turn the measurements into points. We never work out who anyone is:
          the only comparison is between your photos and your own live selfie.
        </p>
        <h3>Live selfie check</h3>
        <p>
          The first time, you take a live selfie with your camera (no file
          upload) and follow two random prompts, like turning your head or
          smiling, which a held-up photo cannot do. We keep three or four sets
          of values, at most 512 numbers in all, that describe your face, never
          the picture. They stay in this browser’s local storage, and “Redo the
          selfie check” deletes them. Each photo you add is then compared with
          them. A photo of someone else, a celebrity, an idol, a poster or an AI
          portrait will not match and is blocked. Collages, files labelled as
          AI-generated and photos that our explicit-content screen flags are
          blocked too. Pictures under 400 px are not blocked, but their score is
          capped at 5.
        </p>
        <h3>Frontend and backend</h3>
        <p>
          A React frontend runs the vision models and the explicit-content
          screen in your browser, so the photo stays on your device. Nothing
          else leaves it except what the scoring API needs: a few dozen
          measurements (sharpness, light, head angle and similar), one number
          for how close the face is to your selfie, the screen’s two scores, and
          the camera, software and date text from the photo’s own metadata.
          Never the picture, the selfie or the 256 face numbers. A small Node
          scoring API runs the same rules and returns the verdict, so the score
          can’t be edited in the browser. If the API is down, slow or answers
          badly, the page scores locally and says so for each photo.
        </p>
        <h3>Ten factors, 10 points</h3>
        {spec.map((s) => (
          <div className="line" key={s.name}>
            {s.name}
            <small>{s.pillar}</small>
            <b>{s.max === 1 ? '1 pt' : s.max + ' pts'}</b>
          </div>
        ))}
        <p>
          Each factor earns a smooth credit from 0 to 1. Hard problems cap the
          total: no face (2), not your face, a collage or an AI-marked file (3),
          any other blocked trust check, such as an explicit or flagged photo
          (4), group photo, hidden eyes or a picture under 400 px (5), blur or
          unreadable light (5.5), eyes closed or a tiny face (6).
        </p>
        <h3>Verdict</h3>
        <p>
          {MAIN_AT}+ with a clear face and eye contact: use as your lead photo.{' '}
          {USABLE_AT}+: use as a supporting photo. Lower, or any safety flag:
          choose another.
        </p>
        <h3>Fairness</h3>
        <p>
          We score the photo, never the person. Age, gender, skin tone, hair,
          clothing and attractiveness are not measured. Lighting looks at the
          brightest part of the face, and eyes are compared with the same
          person’s cheeks, so darker skin is never marked down for being darker.
          Expression is a small, optional-feeling factor: a calm face still
          scores well.
        </p>
        <h3>What it cannot do</h3>
        <p>
          Pixels alone cannot prove a photo is real or recent, and the live
          selfie check runs in this browser, so a determined cheater could
          bypass it: a live service repeats it on the server. You still tick
          consent and recency yourself. Detection can vary across people and
          environments, so a Low confidence badge means: double-check by eye.
        </p>
      </dialog>
    </header>
  )
}
function Hero() {
  return (
    <section className="hero">
      <div>
        <div className="eyebrow">
          <ScanFace />
          Profile photo analyzer
        </div>
        <h1 tabIndex={-1}>
          Put your best
          <br />
          <em>photo</em> forward.
        </h1>
        <p>
          Find out if a photo is right for your profile, get a score out of 10,
          see exactly why, and learn what to change to raise it.
        </p>
      </div>
      <div className="art" aria-hidden="true">
        {[2, 1, 0].map((i) => (
          <img key={i} src={samples[i]} alt="" />
        ))}
        <span>
          <Heart fill="currentColor" />
        </span>
        <svg className="rays" viewBox="0 0 60 60">
          <path d="M5 38L22 44M18 12L33 31M47 5L46 24" />
        </svg>
      </div>
    </section>
  )
}
function Progress({ log, index, total }) {
  return (
    <div className="progress" role="status">
      <LoaderCircle className="spin" />
      <strong>
        {total > 1
          ? 'Photo ' + (index + 1) + ' of ' + total
          : 'Analysing your photo'}
      </strong>
      <ol>
        {log.map((t, i) => (
          <li key={t} className={i === log.length - 1 ? 'now' : 'done'}>
            {i === log.length - 1 ? (
              <LoaderCircle className="spin" />
            ) : (
              <Check />
            )}
            {t}
          </li>
        ))}
      </ol>
    </div>
  )
}
function Upload({
  start,
  error,
  setError,
  busy,
  verified,
  skipped,
  skip,
  verify,
  forget,
}) {
  const [three, mode] = useState(false)
  const [drag, hover] = useState(false)
  const input = useRef()
  const was = useRef(verified)
  // The control that had focus (Redo the selfie check, or the camera card) is
  // unmounted when this flips, so move focus to its replacement.
  useEffect(() => {
    if (was.current !== verified)
      document
        .querySelector(verified ? 'button.drop' : '.enroll button')
        ?.focus()
    was.current = verified
  }, [verified])
  function files(list) {
    if (busy) return
    if (list.length !== (three ? 3 : 1))
      return setError(
        three
          ? 'Choose exactly three photos together.'
          : 'Choose one photo or switch to Compare 3.',
      )
    if (
      [...list].some(
        (f) =>
          !['image/jpeg', 'image/png', 'image/webp'].includes(f.type) ||
          f.size > 10 * 1024 ** 2,
      )
    )
      return setError('Use JPEG, PNG or WebP files up to 10 MB each.')
    start(
      [...list].map((f) => URL.createObjectURL(f)),
      false,
    )
  }
  return (
    <>
      <Hero />
      <section className="panel upload">
        <div className="tabs">
          {[false, true].map((t) => (
            <button
              key={String(t)}
              disabled={!!busy}
              aria-pressed={t === three}
              onClick={() => {
                mode(t)
                setError('')
              }}
            >
              {t ? <Images /> : <Picture />}
              {t ? 'Compare 3' : 'Single photo'}
            </button>
          ))}
        </div>
        <input
          type="file"
          hidden
          multiple={three}
          accept="image/png,image/jpeg,image/webp"
          ref={input}
          onChange={(e) => {
            files(e.target.files)
            e.target.value = ''
          }}
        />
        {skipped && !busy && (
          <p className="verified unverified">
            <ShieldCheck /> Not verified. Photos are scored on quality only, and
            none can take the lead spot until you verify.
            <button onClick={() => skip(false)}>Verify with a selfie</button>
          </p>
        )}
        {verified && !busy && (
          <p className="verified">
            <ShieldCheck /> Verified with your live selfie. Photos are checked
            against it.
            <button onClick={forget}>Redo the selfie check</button>
          </p>
        )}
        {busy ? (
          <div className="drop busy">
            <Progress {...busy} />
          </div>
        ) : !verified && !skipped ? (
          <Enroll onDone={verify} onSkip={() => skip(true)} />
        ) : (
          <button
            className={'drop ' + (drag ? 'drag' : '')}
            onDragOver={(e) => {
              e.preventDefault()
              hover(true)
            }}
            onDragLeave={() => hover(false)}
            onDrop={(e) => {
              e.preventDefault()
              hover(false)
              files(e.dataTransfer.files)
            }}
            onClick={() => input.current.click()}
          >
            <span className="icon">
              <ImagePlus />
            </span>
            <strong>Drop {three ? 'three photos' : 'your photo'} here</strong>
            <small>JPG, PNG or WebP · Up to 10 MB{three ? ' each' : ''}</small>
            <span className="primary">
              Choose {three ? '3 photos' : 'photo'} <ArrowRight />
            </span>
          </button>
        )}
        {error && <p role="alert">{error}</p>}{' '}
        <div className="sample">
          <span>No photo handy?</span>
          <button
            disabled={!!busy}
            onClick={() =>
              start(
                three ? [samples[1], samples[2], samples[0]] : [samples[1]],
                true,
              )
            }
          >
            <span>
              {(three ? samples : [samples[1]]).map((s) => (
                <img key={s} src={s} alt="" />
              ))}
            </span>
            Try {three ? 'AI samples' : 'an AI sample'} <ChevronRight />
          </button>
        </div>
      </section>
      <footer>
        <LockKeyhole />
        Photos stay on your device. Only measurements go to the scoring API.
        Only use photos you have permission to analyze.
      </footer>
    </>
  )
}
// What the models saw: face box, eyes, subject zone and rule-of-thirds guide.
function Overlay({ item, on }) {
  const { metrics: m } = item
  const o = m.overlay
  if (!on || !o) return null
  const pc = (v) => v * 100
  return (
    <svg
      className="overlay"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {[33.3, 66.6].map((p) => (
        <g key={p}>
          <line x1={p} x2={p} y1="0" y2="100" />
          <line y1={p} y2={p} x1="0" x2="100" />
        </g>
      ))}
      {o.zone && (
        <rect
          className="zone"
          x={pc(o.zone[0])}
          y={pc(o.zone[1])}
          width={pc(o.zone[2])}
          height={pc(o.zone[3])}
        />
      )}
      {o.box && (
        <rect
          className="face"
          x={pc(o.box[0])}
          y={pc(o.box[1])}
          width={pc(o.box[2])}
          height={pc(o.box[3])}
          rx="1.5"
        />
      )}
      {o.iris?.map((p, i) => (
        <circle key={i} className="iris" cx={pc(p[0])} cy={pc(p[1])} r="1.1" />
      ))}
    </svg>
  )
}
function Bar({ value, max, tone }) {
  return (
    <div
      className={'bar ' + tone}
      role="img"
      aria-label={fmt(value) + ' of ' + max}
    >
      <i style={{ width: (value / max) * 100 + '%' }} />
    </div>
  )
}
function Report({ item, update, active, position }) {
  const {
    id,
    src,
    score,
    verdict,
    role,
    roleNote,
    note,
    rows,
    flags,
    raw,
    cap,
    capWhy,
    metrics: m,
  } = item
  const [guide, setGuide] = useState(true)
  const level = item.integrity.level,
    clear = level === 'clear',
    // moderate() returns null when the NSFW model fails to load: say so instead
    // of letting "no integrity signals found" imply the screen ran and passed.
    unchecked =
      m.mod == null &&
      !item.integrity.signals.some((s) => /moderation|nsfw/i.test(s.id))
  const lost = rows
    .filter((r) => r.max - r.points >= 0.15)
    .sort((a, b) => b.max - b.points - (a.max - a.points))
  return (
    <article className={'panel ' + (active ? 'active' : '')}>
      <div className="portrait">
        <div
          className="frame"
          style={{
            width: 'min(100%, ' + 400 * (m.width / m.height) + 'px)',
            aspectRatio: m.width / m.height,
          }}
        >
          <img src={src} alt={'Photo ' + (id + 1)} />
          <Overlay item={item} on={guide} />
        </div>
        <button
          className="toggle"
          aria-pressed={guide}
          onClick={() => setGuide(!guide)}
        >
          <Eye /> {guide ? 'Hide' : 'Show'} what the models saw
        </button>
        <small className="legend">
          Pink box: face · dots: eyes · dashed: subject zone · grid: thirds
        </small>
        <div className="manual">
          <b>
            <ShieldCheck /> Your checks
          </b>
          <small>Flag anything that applies. These checks are manual.</small>
          {Object.entries(checks).map(([key, label]) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={!!flags[key]}
                onChange={() => update(id, key)}
              />
              {label}
            </label>
          ))}
        </div>
      </div>
      <div className="summary">
        <div className="rating">
          <div className="ring" style={{ '--score': score * 10 + '%' }}>
            <b>
              {fmt(score)}
              <small>/10</small>
            </b>
          </div>
          <div>
            <div className="eyebrow">
              {position}Photo {id + 1} · Likeability
            </div>
            <h2>{verdict}</h2>
            <div className="chips">
              <span className={'chip ' + role}>{roleLabel[role]}</span>
              {m.identity && (
                <span
                  className={
                    'chip ' +
                    (m.identity.distance == null
                      ? m.identity.unreadable
                        ? 'skip'
                        : 'support'
                      : m.identity.distance <= IDENTITY.MATCH
                        ? 'main'
                        : m.identity.distance <= IDENTITY.MISMATCH
                          ? 'support'
                          : 'skip')
                  }
                  title="Compared with your live selfie. Lower distance means more alike."
                >
                  {m.identity.distance == null
                    ? m.identity.unreadable
                      ? 'Not a readable face'
                      : m.identity.skipped
                        ? 'Not verified'
                        : 'Not matched'
                    : m.identity.distance <= IDENTITY.MATCH
                      ? 'Matches your selfie'
                      : m.identity.distance <= IDENTITY.MISMATCH
                        ? 'Weak selfie match'
                        : 'Not you'}
                </span>
              )}
              <span
                className={'chip conf c' + confLabel(m.confidence)}
                title="Do the two detectors and the geometry agree?"
              >
                {confLabel(m.confidence)} confidence
              </span>
            </div>
          </div>
        </div>
        {note && <p role="alert">{note}</p>}
        <p className="headline">{item.headline}</p>
        <p className="rolenote">{roleNote}</p>

        <div className="pillars">
          {pillars.map((p) => {
            const v = item.pillarScores[p]
            return (
              <div key={p}>
                <small>{p}</small>
                <b>
                  {fmt(v.got)}
                  <i>/{v.max}</i>
                </b>
                <Bar
                  value={v.got}
                  max={v.max}
                  tone={
                    v.got / v.max >= 0.8
                      ? 'good'
                      : v.got / v.max >= 0.5
                        ? 'mid'
                        : 'low'
                  }
                />
              </div>
            )
          })}
        </div>

        <div className={'integrity ' + (unchecked && clear ? 'review' : level)}>
          <b>
            <ShieldCheck />
            {unchecked && clear
              ? 'Trust check: explicit-content screen did not run'
              : level === 'clear'
                ? 'Trust check: no integrity signals found'
                : level === 'high'
                  ? 'Trust check: blocked'
                  : 'Trust check: needs a human look'}
          </b>
          {item.integrity.signals.map((s) => (
            <p key={s.id}>{s.text}</p>
          ))}
          {unchecked && (
            <p>
              The explicit-content screen could not run (its model did not
              load), so this photo has not been checked for explicit content.
              Treat the result as unchecked, then reload and try again.
            </p>
          )}
          <small>
            Signals, never proof. We can’t tell a real photo from an AI or
            stolen one by pixels alone, so photos are matched to your live
            selfie instead. This runs in your browser: a live service repeats it
            on the server and adds reverse-image search.
          </small>
        </div>
        <h3>Why this score</h3>
        {rows.map((r) => (
          <div className="line factor" key={r.name}>
            <span
              className={
                r.credit >= 0.75 ? 'good' : r.credit >= 0.5 ? 'mid' : 'warn'
              }
            >
              {r.credit >= 0.75 ? <Check /> : '!'}
            </span>
            <div>
              <b>{r.name}</b> {r.reason}
              {r.evidence && <em className="ev">{r.evidence}</em>}
            </div>
            <div className="pts">
              <b>
                {fmt(Math.round(r.points * 100) / 100)}/{r.max}
              </b>
              <Bar
                value={r.points}
                max={r.max}
                tone={
                  r.credit >= 0.75 ? 'good' : r.credit >= 0.5 ? 'mid' : 'low'
                }
              />
            </div>
          </div>
        ))}
        {raw > cap && (
          <p className="cap">
            <b>Score capped at {cap}/10.</b> {capWhy} Raw total before the cap:{' '}
            {fmt(Math.round(raw * 10) / 10)}.
          </p>
        )}
        {lost.length > 0 && score < 9.5 && (
          <p className="whynot">
            <b>Why not higher?</b> The lost points:{' '}
            {lost
              .map(
                (r) =>
                  r.name.toLowerCase() +
                  ' −' +
                  fmt(Math.round((r.max - r.points) * 10) / 10),
              )
              .join(', ')}
            .
          </p>
        )}

        {item.integrity.level === 'high' ? (
          <aside>
            <h3>
              <Sparkles />
              What to do
            </h3>
            <p>
              Choose a different photo of yourself. Picture-quality tips do not
              apply to a photo that failed a trust check.
            </p>
          </aside>
        ) : (
          <aside>
            <h3>
              <Sparkles />
              {item.plan.length ? 'How to improve it' : 'Keep what works'}
            </h3>
            {item.plan.length > 0 && item.potential && (
              <div className="path">
                <TrendingUp />
                <b>{fmt(score)}</b> <ArrowRight /> <b>{fmt(item.potential)}</b>
                <span>
                  if you apply the {item.plan.length}{' '}
                  {item.plan.length > 1 ? 'changes' : 'change'} below
                </span>
              </div>
            )}
            {item.plan.length ? (
              <ol>
                {item.plan.map((p) => (
                  <li key={p.name}>
                    <span className="gain">
                      +{fmt(Math.round(p.gain * 10) / 10)}
                    </span>
                    <div>
                      <b>{p.name}</b> {p.tip}
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <p>
                Keep this distance, light and framing. For variety, add a candid
                shot and a full-body shot elsewhere in your profile.
              </p>
            )}
          </aside>
        )}
        <p className="xcheck">
          <b>
            {item.via === 'api'
              ? 'Scored by the DatePe scoring API'
              : 'Scored in your browser (API offline)'}
            .
          </b>{' '}
          Cross-check: FaceLandmarker saw {m.detectors.landmarker} face,
          BlazeFace saw {m.detectors.blaze}
          {m.agree
            ? ' (agree).'
            : ' (disagree, so confidence is reduced).'}{' '}
          Consent and recency are unverified: check them yourself.
        </p>
      </div>
    </article>
  )
}
function Compare({ items, selected, select }) {
  const ordered = rank(items)
  const why = Object.fromEntries(compare(items).map((c) => [c.id, c.text]))
  // A blocked photo goes last because of the specific check it failed, not
  // because of a generic safety or recency flag.
  for (const i of ordered) {
    const hit = i.integrity.signals.find((s) => s.level === 'high')
    if (i.blocked && hit)
      why[i.id] =
        'Moved to the end because a trust check blocked it. ' + hit.text
  }
  return (
    <section className="panel verdicts">
      <h2>Likeability order</h2>
      <div className="ranking">
        {ordered.map((i, index) => (
          <button
            key={i.id}
            aria-pressed={i.id === selected}
            onClick={() => select(i.id)}
          >
            <img src={i.src} alt="" />
            <div>
              <small>
                {i.blocked ? 'Flagged' : '#' + (index + 1)} · Photo {i.id + 1}
              </small>
              <b>{fmt(i.score)}/10</b>
              <small className={'role ' + i.role}>{roleLabel[i.role]}</small>
            </div>
          </button>
        ))}
      </div>
      <ol className="order">
        {ordered.map((i, index) => (
          <li key={i.id}>
            <b>
              #{index + 1} · Photo {i.id + 1} · {fmt(i.score)}/10
            </b>{' '}
            {why[i.id]} {i.headline}
          </li>
        ))}
      </ol>
      <table>
        <thead>
          <tr>
            <th>
              <span className="sr">Factor</span>
            </th>
            {ordered.map((i) => (
              <th key={i.id}>Photo {i.id + 1}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {spec.map((s) => (
            <tr key={s.name}>
              <td>
                {s.name} <small>/{s.max}</small>
              </td>
              {ordered.map((i) => {
                const r = i.rows.find((x) => x.name === s.name)
                return (
                  <td
                    key={i.id}
                    className={
                      r.credit >= 0.75
                        ? 'good'
                        : r.credit >= 0.5
                          ? 'mid'
                          : 'low'
                    }
                  >
                    {fmt(Math.round(r.points * 100) / 100)}
                  </td>
                )
              })}
            </tr>
          ))}
          <tr className="total">
            <td>Total</td>
            {ordered.map((i) => (
              <td key={i.id}>{fmt(i.score)}</td>
            ))}
          </tr>
        </tbody>
      </table>
      <p className="caption">
        Highest score first. Safety and recency flags move a photo to the end,
        and so does a photo that fails a trust check. Ties keep upload order.
      </p>
    </section>
  )
}
// A render error inside a report must not blank the whole page.
class Boundary extends React.Component {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch(e) {
    console.error(e)
  }
  render() {
    return this.state.failed ? (
      <p role="alert">
        Sorry, this report could not be shown. Choose Start over and try again.
      </p>
    ) : (
      this.props.children
    )
  }
}
function App() {
  const [items, setItems] = useState([]),
    [busy, status] = useState(null),
    [error, setError] = useState(''),
    [selected, select] = useState(0),
    [demo, sample] = useState(false),
    [reference, setReference] = useState(() => identity.loadReference()),
    [skipped, setSkipped] = useState(
      () => sessionStorage.getItem('datepe.skip') === '1',
    )
  // itemsRef always holds the latest items, so async code never works from a
  // stale snapshot. session changes whenever the results are discarded, and seqs
  // numbers the scoring requests per photo, so late responses can be recognised.
  const itemsRef = useRef([]),
    session = useRef(0),
    seqs = useRef({}),
    inflight = useRef(new Set()),
    wasShown = useRef(false)
  const set = (next) => {
    itemsRef.current = next
    setItems(next)
  }
  function score(list) {
    const ctl = new AbortController()
    inflight.current.add(ctl)
    return scoreOnApi(list, ctl.signal).finally(() =>
      inflight.current.delete(ctl),
    )
  }
  function discard() {
    itemsRef.current.forEach((i) => URL.revokeObjectURL(i.src))
    session.current++
    seqs.current = {}
    inflight.current.forEach((c) => c.abort())
    set([])
    window.scrollTo(0, 0)
  }
  // Back from the report returns to the upload screen instead of leaving the app.
  useEffect(() => {
    const onPop = () => {
      if (itemsRef.current.length) discard()
    }
    // The selfie reference may be redone or cleared in another tab.
    const onStorage = (e) => {
      if (e.key === null || e.key.startsWith('datepe.identity'))
        setReference(identity.loadReference())
    }
    window.addEventListener('popstate', onPop)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener('popstate', onPop)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  // Entering or leaving the report unmounts the focused control: move focus to
  // the new view's heading, and give the report a history entry for Back.
  const shown = items.length > 0
  useEffect(() => {
    if (shown && !wasShown.current) {
      if (history.state?.datepe !== 'report')
        history.pushState({ datepe: 'report' }, '')
      document.querySelector('h1.title')?.focus()
    } else if (!shown && wasShown.current) {
      document.querySelector('main h1')?.focus()
    }
    wasShown.current = shown
  }, [shown])
  function forget() {
    identity.clearReference()
    setReference(null)
    skip(false)
  }
  function skip(on = true) {
    if (on) sessionStorage.setItem('datepe.skip', '1')
    else sessionStorage.removeItem('datepe.skip')
    setSkipped(on)
  }
  async function start(sources, isSample) {
    setError('')
    // Re-read the stored selfie: another tab may have redone or cleared it.
    const ref = isSample ? null : identity.loadReference()
    if (!isSample) setReference(ref)
    if (!isSample && !ref && !skipped) {
      sources.forEach((s) => URL.revokeObjectURL(s))
      return setError('Verify with a live selfie first, then add your photos.')
    }
    sample(isSample)
    const results = []
    try {
      for (const [id, src] of sources.entries()) {
        const log = ['Reading the photo']
        const push = (t) => {
          if (log[log.length - 1] !== t) log.push(t)
          status({ log: [...log], index: id, total: sources.length })
        }
        push('Reading the photo')
        // AI sample photos are demos of nobody, so they skip the selfie match
        await analyze(src, push, ref).then((metrics) => {
          push('Scoring 10 factors')
          // Verification skipped: no selfie to compare with, so it cannot lead.
          if (!isSample && !ref)
            metrics = {
              ...metrics,
              identity: {
                distance: null,
                faces: 1,
                unreadable: false,
                skipped: true,
              },
            }
          results.push({ id, src, metrics, flags: {}, ...evaluate(metrics) })
        })
        await new Promise((r) => setTimeout(r, 350))
      }
      const ham = (a, b) => [...a].filter((c, i) => c !== b[i]).length
      results.forEach((r, i) => {
        const d = results
          .slice(0, i)
          .find((o) => ham(o.metrics.hash, r.metrics.hash) <= 6)
        if (d) {
          r.metrics = { ...r.metrics, dup: d.id }
          Object.assign(r, evaluate(r.metrics))
        }
      })
      const scored = await score(results)
      session.current++
      seqs.current = {}
      set(scored)
      select(rank(scored)[0].id)
      window.scrollTo(0, 0)
    } catch (e) {
      sources.forEach((s) => URL.revokeObjectURL(s))
      console.error(e)
      // Failures are not always Errors: a script that fails to load rejects
      // with a DOM Event, which has no message.
      const msg = typeof e?.message === 'string' ? e.message : ''
      setError(
        msg.startsWith('Could') || msg.startsWith('Please')
          ? msg
          : !msg
            ? 'Could not load the analysis files. Check your network connection, then reload and try again.'
            : 'Analysis failed. It may need WebGL graphics, which this browser or device could not provide. Reload and try again, or try another browser or device.',
      )
    } finally {
      status(null)
    }
  }
  // Back button and Start over share one path: pop the report's history entry,
  // and the popstate handler discards the results.
  function back() {
    if (history.state?.datepe === 'report') history.back()
    else discard()
  }
  async function update(id, key) {
    const cur = itemsRef.current.find((i) => i.id === id)
    if (!cur) return
    const mine = session.current
    const seq = (seqs.current[id] = (seqs.current[id] || 0) + 1)
    const flags = { ...cur.flags, [key]: !cur.flags[key] }
    const changed = { ...cur, flags }
    // instant local result, then the API's authoritative one
    set(
      itemsRef.current.map((i) =>
        i.id === id
          ? { ...changed, ...evaluate(i.metrics, flags), via: 'local' }
          : i,
      ),
    )
    const [fresh] = await score([changed])
    // Ignore the answer if the results were discarded or this photo has been
    // toggled again since: a newer request will apply its own answer.
    if (mine !== session.current || seq !== seqs.current[id]) return
    set(itemsRef.current.map((i) => (i.id === id ? fresh : i)))
  }
  const ordered = rank(items),
    multi = items.length > 1
  return (
    <>
      <Header />
      <main>
        {!items.length ? (
          <Upload
            {...{ busy, start, error, setError, forget }}
            verified={!!reference}
            skipped={skipped && !reference}
            skip={skip}
            verify={(r) => (skip(false), setReference(r))}
          />
        ) : (
          <>
            <nav>
              <button onClick={back}>
                <ArrowLeft />
                Start over
              </button>
              <button onClick={() => window.print()}>
                <Printer />
                Print / Save PDF
              </button>
            </nav>
            <h1 className="title" tabIndex={-1}>
              {multi ? 'Your photo ranking' : 'Your photo report'}
            </h1>
            <p className="caption">
              {demo ? 'AI-generated sample · ' : ''}
              Scores reflect photo presentation only. They don’t predict likes
              or rate appearance.
            </p>
            {items.some((i) => i.via !== 'api') &&
              items.some((i) => i.via === 'api') && (
                <p className="caption">
                  Some photos were scored by the DatePe scoring API and some in
                  your browser. Each report says which.
                </p>
              )}
            <Boundary>
              {multi && (
                <Compare items={items} selected={selected} select={select} />
              )}
              {ordered.map((i, index) => (
                <Report
                  key={i.id}
                  item={i}
                  active={selected === i.id}
                  position={multi ? '#' + (index + 1) + ' · ' : ''}
                  update={update}
                />
              ))}
            </Boundary>
            <footer>
              <Scale />
              We score photo quality and presentation only. Whether the photo
              shows you is checked against your live selfie. Consent and recency
              are unverified: check them yourself.
            </footer>
          </>
        )}
      </main>
    </>
  )
}
createRoot(document.getElementById('root')).render(<App />)
