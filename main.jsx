import React, { useState, useRef } from 'react'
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
} from './score'
import { analyze } from './analysis'

if (import.meta.env.DEV) window.__analyze = analyze // calibration probe, dev only
const samples = ['/sample0.jpg', '/sample1.jpg', '/sample2.jpg']
const checks = {
  cover: 'Dark glasses or a covered face',
  old: 'Outdated or heavily edited',
  unsafe: 'Explicit, private or missing consent',
}

// The verdict is decided by the DatePe scoring API (same score.js policy, run on
// the server so the browser cannot edit it). Only numbers are sent, never the
// photo. If the API is unreachable we fall back to scoring locally and say so.
async function scoreOnApi(items) {
  try {
    const res = await fetch('/api/score', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        items: items.map((i) => ({
          id: i.id,
          flags: i.flags,
          metrics: { ...i.metrics, overlay: undefined },
        })),
      }),
    })
    if (!res.ok) throw Error('api ' + res.status)
    const { results } = await res.json()
    return items.map((i) => ({
      ...i,
      ...results.find((r) => r.id === i.id),
      via: 'api',
    }))
  } catch (e) {
    console.warn('Scoring API unavailable, scored locally.', e.message)
    return items.map((i) => ({
      ...i,
      ...evaluate(i.metrics, i.flags),
      via: 'local',
    }))
  }
}
const roleLabel = {
  main: 'Lead photo',
  support: 'Supporting photo',
  skip: 'Skip',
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
        <button aria-label="Close" onClick={() => dialog.current.close()}>
          <X />
        </button>
        <h2>How it works</h2>
        <p>
          Pick one photo or compare three. Everything runs in this browser, so
          your photo is never uploaded. Only use adult photos you have
          permission to analyze.
        </p>
        <h4>Two vision models, then our own rules</h4>
        <p>
          MediaPipe FaceLandmarker reads head pose, gaze and expression. A
          second detector, BlazeFace, cross-checks the face count. If they
          disagree we lower our confidence instead of guessing. Our rules then
          turn the measurements into points. Nothing identifies anyone.
        </p>
        <h4>Frontend and backend</h4>
        <p>
          A React frontend runs both vision models in your browser, so the photo
          stays on your device. It sends only numbers to a small Node scoring
          API, which runs the same rules and returns the verdict, so the score
          can’t be edited in the browser. If the API is down, the page scores
          locally and says so.
        </p>
        <h4>Ten factors, 10 points</h4>
        {spec.map((s) => (
          <div className="line" key={s.name}>
            {s.name}
            <small>{s.pillar}</small>
            <b>{s.max === 1 ? '1 pt' : s.max + ' pts'}</b>
          </div>
        ))}
        <p>
          Each factor earns a smooth credit from 0 to 1. Hard problems cap the
          total: no face (2), group photo or hidden eyes (5), blur or unreadable
          light (5.5), eyes closed or a tiny face (6).
        </p>
        <h4>Verdict</h4>
        <p>
          {MAIN_AT}+ with a clear face and eye contact: use as your lead photo.{' '}
          {USABLE_AT}+: use as a supporting photo. Lower, or any safety flag:
          choose another.
        </p>
        <h4>Fairness</h4>
        <p>
          We score the photo, never the person. Age, gender, skin tone, hair,
          clothing and attractiveness are not measured. Lighting looks at the
          brightest part of the face, and eyes are compared with the same
          person’s cheeks, so darker skin is never marked down for being darker.
          Expression is a small, optional-feeling factor: a calm face still
          scores well.
        </p>
        <h4>What it cannot do</h4>
        <p>
          We do not verify authenticity or moderate content. You tick safety,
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
        <h1>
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
function Upload({ start, error, setError, busy }) {
  const [three, mode] = useState(false)
  const [drag, hover] = useState(false)
  const input = useRef()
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
        {busy ? (
          <div className="drop busy">
            <Progress {...busy} />
          </div>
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
        {error && <p role="alert">{error}</p>}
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
        Photos stay on your device. Only use photos you have permission to
        analyze.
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

        <div className={'integrity ' + item.integrity.level}>
          <b>
            <ShieldCheck />
            {item.integrity.level === 'clear'
              ? 'Trust check: no integrity signals found'
              : item.integrity.level === 'high'
                ? 'Trust check: blocked'
                : 'Trust check: needs a human look'}
          </b>
          {item.integrity.signals.map((s) => (
            <p key={s.id}>{s.text}</p>
          ))}
          <small>
            Signals, never proof. We can’t tell a real photo from an AI or
            stolen one by pixels alone. A live service also needs reverse-image
            search and a live selfie check on the server.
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
          Authenticity, consent and safety are unverified: check them yourself.
        </p>
      </div>
    </article>
  )
}
function Compare({ items, selected, select }) {
  const ordered = rank(items)
  const why = Object.fromEntries(compare(items).map((c) => [c.id, c.text]))
  return (
    <section className="panel verdicts">
      <h3>Likeability order</h3>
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
            <th></th>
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
        Highest score first. Safety and recency flags move a photo to the end.
        Ties keep upload order.
      </p>
    </section>
  )
}
function App() {
  const [items, set] = useState([]),
    [busy, status] = useState(null),
    [error, setError] = useState(''),
    [selected, select] = useState(0),
    [demo, sample] = useState(false)
  async function start(sources, isSample) {
    setError('')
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
        await analyze(src, push).then((metrics) => {
          push('Scoring 10 factors')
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
      const scored = await scoreOnApi(results)
      set(scored)
      select(rank(scored)[0].id)
      window.scrollTo(0, 0)
    } catch (e) {
      sources.forEach((s) => URL.revokeObjectURL(s))
      console.error(e)
      setError(
        e.message.startsWith('Could') || e.message.startsWith('Please')
          ? e.message
          : 'Analysis failed. Reload and try again in Chrome.',
      )
    } finally {
      status(null)
    }
  }
  function reset() {
    items.forEach((i) => URL.revokeObjectURL(i.src))
    set([])
    window.scrollTo(0, 0)
  }
  async function update(id, key) {
    const flags = { ...items[id].flags, [key]: !items[id].flags[key] }
    const changed = { ...items[id], flags }
    // instant local result, then the API's authoritative one
    set(
      items.map((i) =>
        i.id === id ? { ...changed, ...evaluate(i.metrics, flags) } : i,
      ),
    )
    const [fresh] = await scoreOnApi([changed])
    set((cur) => cur.map((i) => (i.id === id ? fresh : i)))
  }
  const ordered = rank(items),
    multi = items.length > 1
  return (
    <>
      <Header />
      <main>
        {!items.length ? (
          <Upload {...{ busy, start, error, setError }} />
        ) : (
          <>
            <nav>
              <button onClick={reset}>
                <ArrowLeft />
                Start over
              </button>
              <button onClick={() => window.print()}>
                <Printer />
                Print / Save PDF
              </button>
            </nav>
            <h2 className="title">
              {multi ? 'Your photo ranking' : 'Your photo report'}
            </h2>
            <p className="caption">
              {demo ? 'AI-generated sample · ' : ''}Scores reflect photo
              presentation only. They don’t predict likes or rate appearance.
            </p>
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
            <footer>
              <Scale />
              We score photo quality and presentation only. Authenticity,
              consent and safety are unverified: check them yourself.
            </footer>
          </>
        )}
      </main>
    </>
  )
}
createRoot(document.getElementById('root')).render(<App />)
