# DatePe · Profile Photo Analyzer

**Live demo:** https://sarthakkk04.github.io/One-Love-App/ (GitHub Pages, redeployed on every push to `main`). It is a static site: photos are scored in your browser and nothing is uploaded. The camera works because Pages is served over HTTPS.

## Run on Windows

Node 22.12+ and Chrome. `npm.cmd ci`, then `npm.cmd run dev`, open the printed address.

- `npm.cmd test` runs the unit tests (weights, caps, roles, fairness, ordering, selfie match, collage, AI marks, API allow-list). More suites are listed under [Testing](#testing).
- `node selfie.mjs` (dev server on 5173) drives Chrome with a fake webcam: replay attack, live pass, matching, strangers, collage, tiny picture, AI-labelled files.
- `npm.cmd run smoke` builds and checks the production bundle in Chrome (broken file, one photo, three photos, flags, mobile width, zero external requests).
- `node fixture.mjs` (dev server on 5173) regenerates `fixtures/selfie.json`, the stand-in for a completed selfie check that `smoke.mjs` seeds.
- `node record.mjs` (dev server on 5173) re-records `submission/Demo.mp4`, `Single.pdf` and `Comparison.pdf`. It predates the selfie step: a fresh browser shows the live-selfie card, not the upload zone, so before it can work it must seed `fixtures/selfie.json` into `localStorage` under `datepe.identity.v2` and reload, exactly as `smoke.mjs` does. Run `node fixture.mjs` first if that file is missing.

## Architecture

```
photo -> analysis.js (measure) -> score.js (decide) -> main.jsx (explain)
```

- **analysis.js** turns pixels into numbers. Two independent detectors run on every photo: MediaPipe FaceLandmarker (478 landmarks, blendshapes, head-pose matrix) and BlazeFace. They are cross-checked. Disagreement lowers the confidence badge. If only BlazeFace sees a face, pose, gaze and expression are marked unmeasured and score neutral. If neither sees one, overlapping zoomed tiles are scanned, so small full-body faces are still found. It also reads JPEG EXIF (camera, software, date) and computes sharpness on the face crop re-sampled from the original pixels, light on the face ellipse, and background clutter outside the subject zone.
- **score.js** is pure policy: weights, ramps, caps, wording, improvement plan, comparison reasons. No model calls. This is the file to defend and edit live.
- **main.jsx** is the UI: staged loading, an overlay of what the models saw, pillar and factor bars, "why not higher", a ranked improvement plan with points per fix and a projected score, three-photo comparison with a per-factor table and a plain-English reason for each position.

## Scoring: ten factors, ten points

| Pillar | Factor | Pts | What is measured |
|---|---|---|---|
| Trust | Face visibility | 1.5 | solo, eyes visible (not dark lenses), not cut off, no background faces |
| Trust | Authenticity | 0.5 | EXIF camera data, editor software, capture year, over-smooth skin. Never verified. |
| Technical | Sharpness | 1.5 | Laplacian detail of the face crop |
| Technical | Lighting | 1.5 | brightest face tone, clipping, left/right balance |
| Technical | Resolution | 0.5 | short edge and face pixel width |
| Composition | Framing | 1.25 | face size, centring, eye line, aspect |
| Composition | Pose | 0.75 | head turn, tilt, nod |
| Composition | Background | 0.75 | edge clutter outside the subject |
| Connection | Eye contact | 1.0 | gaze plus head angle off the lens, eyes open |
| Connection | Expression | 0.75 | smile signal, closed eyes, wide mouth, frown |

Each factor earns a smooth 0 to 1 credit. Hard problems cap the total: no face 2, not your face, a collage or an AI-marked file 3, any other blocked trust check 4, group photo, hidden eyes or a picture under 400 px 5, unreadable blur or exposure 5.5, closed eyes or tiny face 6.

**Verdict**: 7.5+ with face size at least 20% and eye contact: lead photo. 6+: supporting photo. Otherwise skip. Your own safety or recency flags, and any blocked trust check, force skip and move the photo to the end of a comparison.

### Why these weights

Judgement, informed by public dating-app photo guidance (for example Bumble's photo feedback and general lead-photo advice), not by a trained model. Trust and Technical get the most because a viewer decides in a glance whether they can see a real, clear person. Eye contact and expression are weighted below technical clarity because they are culture and context dependent, and a candid look-away is still a good second photo. The 7.5 lead threshold and the 0.9 "reachable" cap in the plan are judgement calls and are stated in score.js. There is no calibration against real like or match data.

## Integrity layer ("only real, interested profiles")

Runs on every photo and shows a Trust check panel. Signals are for review, never proof and never an accusation. The only face comparison is between a photo and the user's own live selfie (see below). Nobody is ever looked up or identified.

| Signal | Result |
|---|---|
| Explicit content screen (NSFWJS MobileNetV2, local, lazy loaded). 60%+ explicit | blocked |
| File metadata says it was made by an AI image tool | blocked |
| Borderline "revealing" score (beach, swimwear can trigger it) | review, cannot lead |
| Screenshot or saved-from-an-app (device screen size, PNG, no camera data) | review |
| Retouch or editing software in metadata | review |
| Photo older than 3 years (EXIF date) | review |
| Very smooth skin with no camera data (possible beauty filter) | review |
| Same image uploaded twice (perceptual hash) | review |
| Face does not match the live selfie (distance above 0.58) | blocked |
| A big face the face-mesh model cannot read as human (idol, statue, painting, mask) | blocked |
| Weak selfie match (0.5 to 0.58, score capped at 6), face too small to compare, or the selfie check skipped (capped at 4) | review, cannot lead |
| Collage: straight seams across the whole picture | blocked |
| File carries an AI-generated marker (IPTC trainedAlgorithmicMedia, PNG generation settings) | blocked |
| Shortest edge under 400 px | score capped at 5 (not blocked) |
| The explicit-content model failed to load | the report says the screen did not run and the result is unchecked; it is never shown as a pass |

Rules: any block signal forces "skip" and caps the score at 3 or 4, so a blocked photo can never look like a good score. Any review signal keeps the photo from being a lead photo until a person has looked.

### Live selfie check (identity binding)

The first time, the user takes a live selfie with the camera (no file upload) and passes a short random liveness challenge: look straight, two of {turn head, smile, blink}, look straight again. The two straight-on frames (each averaged over three video frames) must show the same person, and a smiling frame is kept too. Only three or four 128-number face descriptors (at most 512 numbers) are kept, in this browser's localStorage under `datepe.identity.v2`, never the frames. "Redo the selfie check" deletes them, and other open tabs follow the change. Every later photo is turned into the same kind of descriptor and compared with them. Anyone whose camera will not cooperate can press "Skip for now": photos are then scored but capped at 4, tagged "Not verified", and can never lead. Each photo is compared as seen and mirrored; the closer counts. The AI sample photos skip the match, because they are demos of nobody.

- MediaPipe finds and aligns the face. The descriptor model is the dlib-style ResNet from `@vladmandic/face-api` (`public/models`, 6.4 MB, served locally).
- Measured here: the same woman in different photos and settings 0.25 to 0.31, even enrolled from a small noisy webcam-like frame. Strangers 0.55 to 0.86 (median 0.82). So match is 0.5 or less, blocked is above 0.58 (dlib's own rule of thumb is 0.6), and the band between holds the photo back from leading. These are set in `score.js` (`IDENTITY`).
- This stops idols, posters, celebrities, other people's photos and AI portraits of non-existent people from becoming a profile, because none of them can match a live face.
- Liveness deters holding a printed or on-screen photo to the camera. It does not stop a virtual camera or a deepfake stream.

### What this cannot catch, and what a live service must add (server side)

A client-side check can be bypassed, so a live app must repeat all of this on the server. These need a backend and cannot be done honestly in the browser:

1. **Stolen photos** need reverse-image search (a service such as TinEye or Google Vision web detection) and a hash of known stock or flagged images.
2. **AI-generated faces with no metadata** cannot be reliably detected by pixels. Do not claim it. Use C2PA content credentials where present, plus a human review queue.
3. **Moving the selfie check to the server.** The prototype runs liveness and matching in the browser and keeps the descriptors in localStorage, so a determined user can edit them or forge the distance sent to the API. A live service stores the descriptors per account, does the comparison on the server, uses a hardened liveness vendor or device attestation (virtual cameras and deepfake streams), and treats it as opt-in verification with consent, a "Verified" badge, and retention limits. Face matching is less accurate across some demographics, so it needs an audit and a human appeal path.
4. **Repeat offenders** need account-level signals (device and payment signals, report counts) and an appeal path for false flags.
5. Store only the verdict and signals, not the photo, unless the user consents.

## Robustness testing (`node calibrate.mjs`, dev server on 5173)

Every sample goes through controlled edits: mirror, hue rotate both ways, grayscale, JPEG 60, resize 0.8 and 1.3 must change the score by under 0.6. Blur and darkness at three strengths must never raise it. The moderation model must not flag the three safe samples. All 42 checks pass. This suite already found a real bug (a tiny face turned grayscale triggered a false "eyes closed"), fixed by ignoring blink, frown and jaw readings on faces under 12% of the frame.
Still a small set (3 photos x 13 edits). It is not a demographic fairness audit. Before launch, run it on a consented, diverse photo set and compare score distributions by group.

## Fairness: what was done

- Age, gender, skin tone, hair, clothing, attractiveness are never measured. A unit test checks that adding such fields changes nothing.
- Lighting uses the brightest part of the face, so darker skin is not marked down for being darker. Only exposure problems lose points. A test compares a darker and a lighter face with healthy highlights and requires equal scores.
- Sunglasses are detected by comparing eye brightness with the same person's cheeks, which cancels skin tone.
- Expression is a small factor, and neutral still earns most of it.
- Face matching is 1:1 against the user's own selfie. There is no face search, no database of faces, no emotion claims. Photos are never uploaded.
- Known gaps: detectors can behave differently across people, lighting and camera quality. There is no demographic validation. A Low confidence badge tells the user to double-check by eye. Consent and identity cannot be checked from a photo. The explicit-content screen is automatic, but its sensitivity to body types and skin tones is not audited here. Only high confidence blocks.

## Calibration

Thresholds were tuned on the three fictional AI-generated samples plus synthetic edits of one (sunglasses, blur, dark, tiny face, side light, flash, blank, group). That is a small set: thresholds are reasonable defaults, not tested at scale.

## Local asset inventory

- `public/sample0-2.jpg`: fictional AI-generated test images. Never present them as real profiles.
- `public/face_landmarker.task`: MediaPipe FaceLandmarker float16 v1, SHA-256 64184E229B263107BC2B804C6625DB1341FF2BB731874B0BCC2FE6544E0BC9FF.
- `public/models/face_recognition_model.bin` (+ manifest): face descriptor net from `@vladmandic/face-api` 1.7.15, SHA-256 B413E420D6840B2775FBA32008DB6F3CDDB07D485967FB42CFCF379C16A8C589.
- `fixtures/selfie.json`: descriptor of `sample0.jpg` (a fictional AI face), used only by the smoke test.
- `public/face.tflite`: BlazeFace short range float16 v1, SHA-256 B4578F35940BF5A1A655214A1CCE5CAB13EBA73C1297CD78E1A04C2380B0152F.
- WASM runtime is copied from `@mediapipe/tasks-vision` by `vite.config.js`. Recheck model, font and brand licences before public distribution.
- Reports contain the chosen photos. This workspace sits under OneDrive and may sync. The app itself never uploads or stores photos.

## Privacy: what is stored and what is sent

- **Stored, in this browser only** (`localStorage`, key `datepe.identity.v2`): three or four face descriptors of 128 numbers each (at most 512 numbers) and a timestamp. No photo, selfie frame or video is ever stored. "Redo the selfie check" removes the entry.
- **Sent to the scoring API** (`POST api/score`, same origin): per photo, a few dozen measurements (sharpness, light, head angle and similar), one number for the distance to your selfie, the two explicit-content scores, flags you ticked, the file type, and the camera make, model, software and date text from the photo's own metadata. The server keeps only an allow-list of these fields. The picture, the selfie and the descriptor numbers are never sent.
- **Not sent anywhere else.** The page's Content-Security-Policy only allows its own origin. MediaPipe tries to reach a Google logging endpoint; the policy blocks it, and the console shows the refused request.
- On a static host such as GitHub Pages there is no API, so nothing is sent at all and scoring runs in the browser.

## Deployment

Build output is static (`npm run build` -> `dist/`). The scoring API is optional: when it is unreachable, slow (20 s limit) or answers with something unusable, the page scores that photo locally with the same `score.js` rules and each report says which path produced it.

### GitHub Pages (static, API-less fallback)

- The repository is `One-Love-App`, so the site lives at `/One-Love-App/`. Build with the base path: `BASE=/One-Love-App/ npm run build` (PowerShell: `$env:BASE='/One-Love-App/'; npm run build`). Without `BASE` the app expects to be served from `/`.
- `.github/workflows/pages.yml` does this on every push to `main`: `npm ci`, `npm test`, build with `BASE=/<repo name>/`, then publish `dist` with `actions/upload-pages-artifact` and `actions/deploy-pages`. In the repository settings choose Settings > Pages > Source: **GitHub Actions** once.
- There is no `/api/score` on Pages, so every photo is scored in the browser and labelled "Scored in your browser (API offline)". The browser console shows one expected 404 per scoring call.
- Only the NSFWJS MobileNetV2 weights are bundled (`vite.config.js` replaces the package entry point with a single-model one). The build is about 46 MB, mostly the two MediaPipe wasm builds, of which a visitor downloads one.
- The camera needs a secure context: GitHub Pages is HTTPS, so it works there.

### Render (Node web service, with the scoring API)

`server.mjs` serves the built `dist/` and `POST /api/score` from one process, so a single Render Web Service gives the full online mode. A `render.yaml` blueprint for it:

```yaml
services:
  - type: web
    name: datepe
    runtime: node
    buildCommand: npm ci && npm run build
    startCommand: node server.mjs
    healthCheckPath: /api/health
    envVars:
      - key: HOST
        value: 0.0.0.0
      - key: TRUST_PROXY
        value: '1'
```

The same settings can be entered by hand in the Render dashboard (Render supplies `PORT`). Build with the default base (`/`), not the Pages one. Render terminates HTTPS, which the camera needs. `HOST=0.0.0.0` makes the server reachable from Render's router, and `TRUST_PROXY=1` tells the rate limiter to use the client address from `X-Forwarded-For` (one proxy in front). Never set `TRUST_PROXY` when the server is reachable directly.

## Testing

`npm test` runs `score.test.js` and `server.test.js`. The folders under `tests/` hold the deeper suites. `npm run test:suites` runs every `*.test.js` file in them with `node --test`. The `*.mjs` files are standalone scripts that print PASS or FAIL lines and exit non-zero on a failure. Most of them drive Chrome through Playwright against a dev server and read its address from an environment variable (default `http://127.0.0.1:5173/`; start your own with `npx vite --port 9300 --bypass-lock` if another dev server already holds the lock). Generated files go to the OS temp folder, never into the project.

| Folder | What it covers | Run |
|---|---|---|
| `tests/unit-fuzz` | thresholds, monotonicity, fairness, ranking, identity fuzzing | `node --test tests/unit-fuzz` |
| `tests/api-security` | scoring API: malformed requests, DoS, rate limit, static files, crashes | `node --test tests/api-security` |
| `tests/parser-fuzz` | JPEG, PNG and WebP metadata readers, collage detector, hostile files | `node --test tests/parser-fuzz`, scripts `node tests/parser-fuzz/<name>.mjs` |
| `tests/regression` | pipeline parity (browser vs API), review follow-ups, selfie flow | `node --test tests/regression`, `DATEPE_URL=... node tests/regression/review.mjs` |
| `tests/identity` | face matcher accuracy and thresholds | `node --test tests/identity`, `node tests/identity/checks.mjs`, `node tests/identity/eval.mjs` |
| `tests/enroll` | live selfie card: errors, gate, liveness, replay, lifecycle | `node tests/enroll/run-all.mjs`, `node --test tests/enroll` |
| `tests/ui` | end-to-end UI: flows, flags, API modes, history, dialog, keyboard, layout, persistence | `DATEPE_URL=... node tests/ui/<name>.mjs` |
| `tests/a11y` | axe-core states, contrast, structure and focus, layout and touch targets, copy claims | `DEV_URL=... node tests/a11y/<name>.mjs` |
| `tests/cross-browser` | Chrome, Edge, Firefox and WebKit: core flow, camera, fallbacks, mobile, no-JS | `BASE_URL=... ENGINES=chrome,firefox node tests/cross-browser/<name>.mjs` |
| `tests/deploy` | the GitHub Pages build: sizes, base path, missing assets, slow network | `node --test tests/deploy`, `node tests/deploy/site.mjs` |
| `tests/perf` | bundle size, memory leaks, decode bombs, timing | `node --test tests/perf`, `node tests/perf/<name>.mjs` |
| `tests/vision` | adversarial and unusual-but-legitimate photos through analysis and scoring | `node tests/vision/run.mjs`, `node --test tests/vision` |

Also: `npm run smoke` (production build in Chrome), `node selfie.mjs` (fake-webcam selfie flow) and `node calibrate.mjs` (robustness edits).
