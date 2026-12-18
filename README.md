# DatePe · Profile Photo Analyzer

Frontend assignment prototype. Everything runs in the browser: no backend is needed because both vision models run locally (WASM), so photos never leave the device. This file is for the interview call. The assignment write-up is the applicant's own.

## Run on Windows

Node 22.12+ and Chrome. `npm.cmd ci`, then `npm.cmd run dev`, open the printed address.

- `npm.cmd test` runs 16 policy tests (weights, caps, roles, fairness, ordering).
- `npm.cmd run smoke` builds and checks the production bundle in Chrome (broken file, one photo, three photos, flags, mobile width, zero external requests).
- `node record.mjs` (dev server on 5173) re-records `submission/Demo.mp4`, `Single.pdf` and `Comparison.pdf`.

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

Each factor earns a smooth 0 to 1 credit. Hard problems cap the total: no face 2, group photo or hidden eyes 5, unreadable blur or exposure 5.5, closed eyes or tiny face 6.

**Verdict**: 7.5+ with face size at least 20% and eye contact: lead photo. 6+: supporting photo. Otherwise skip. Safety or recency flags force skip.

### Why these weights

Judgement, informed by public dating-app photo guidance (for example Bumble's photo feedback and general lead-photo advice), not by a trained model. Trust and Technical get the most because a viewer decides in a glance whether they can see a real, clear person. Eye contact and expression are weighted below technical clarity because they are culture and context dependent, and a candid look-away is still a good second photo. The 7.5 lead threshold and the 0.9 "reachable" cap in the plan are judgement calls and are stated in score.js. There is no calibration against real like or match data.

## Integrity layer ("only real, interested profiles")

Runs on every photo and shows a Trust check panel. Signals are for review, never proof and never an accusation. Nothing here identifies anyone.

| Signal | Result |
|---|---|
| Explicit content screen (NSFWJS MobileNetV2, local, lazy loaded). 60%+ explicit | blocked |
| File metadata says it was made by an AI image tool | blocked |
| Borderline "revealing" score (beach, swimwear can trigger it) | review, cannot lead |
| Screenshot or saved-from-an-app (device screen size, PNG, no camera data) | review |
| Retouch or editing software in metadata | review |
| Photo older than 3 years (EXIF date) | review |
| Very smooth skin with no camera data (possible beauty filter) | review |
| Same image uploaded twice (perceptual hash, not face matching) | review |

Rules: any block signal forces "skip". Any review signal keeps the photo from being a lead photo until a person has looked.

### What this cannot catch, and what a live service must add (server side)

A client-side check can be bypassed, so a live app must repeat all of this on the server. These need a backend and cannot be done honestly in the browser:

1. **Stolen photos** need reverse-image search (a service such as TinEye or Google Vision web detection) and a hash of known stock or flagged images.
2. **AI-generated faces with no metadata** cannot be reliably detected by pixels. Do not claim it. Use C2PA content credentials where present, plus a human review queue.
3. **"Is this really you?"** needs a live-selfie liveness challenge (random head turn or smile, which FaceLandmarker can verify) and a face match against the profile photo. The assignment forbids face recognition, so this prototype deliberately does not do the match. In production it is opt-in verification with consent, a "Verified" badge, and retention limits.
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
- No face recognition, no identity or emotion claims. Photos are never uploaded.
- Known gaps: detectors can behave differently across people, lighting and camera quality. There is no demographic validation. A Low confidence badge tells the user to double-check by eye. Consent and identity cannot be checked from a photo. The explicit-content screen is automatic, but its sensitivity to body types and skin tones is not audited here. Only high confidence blocks.

## Calibration

Thresholds were tuned on the three fictional AI-generated samples plus synthetic edits of one (sunglasses, blur, dark, tiny face, side light, flash, blank, group). That is a small set: thresholds are reasonable defaults, not tested at scale.

## Local asset inventory

- `public/sample0-2.jpg`: fictional AI-generated test images. Never present them as real profiles.
- `public/face_landmarker.task`: MediaPipe FaceLandmarker float16 v1, SHA-256 64184E229B263107BC2B804C6625DB1341FF2BB731874B0BCC2FE6544E0BC9FF.
- `public/face.tflite`: BlazeFace short range float16 v1, SHA-256 B4578F35940BF5A1A655214A1CCE5CAB13EBA73C1297CD78E1A04C2380B0152F.
- WASM runtime is copied from `@mediapipe/tasks-vision` by `vite.config.js`. Recheck model, font and brand licences before public distribution.
- Reports contain the chosen photos. This workspace sits under OneDrive and may sync. The app itself never uploads or stores photos.


