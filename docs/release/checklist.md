# Release & Deployment Security Checklist

This checklist defines the mandatory gates before any release of **POD Video Studio** can be certified and deployed to employee workstations.

Reference: Product Brief §0, §9, §10, §12.

---

## Status for 0.2.6 (2026-12-04, internal employee build)

**Artifact:** `POD Video Studio Setup 0.2.6.exe`, 359,606,970 bytes (342.9 MB), built to `D:\pod-release-0.2.6\`
(outside the repo — see the `.asar` gotcha below).
**SHA-256:** `29FFF449573D7254BC752F9C5B805B5D5060C9F56B54883A962618A5097FAFF7`

Three changes on top of 0.2.5:

- **Shorter recovery when Muse returns no video.** `OUTPUT_MISSING_MAX_RETRIES` 4 → 2: each montage clip gets one
  generation plus two fresh-chat retries (3 attempts, was 5), then it is skipped and the saved clips are exported
  (`Completed · n/3 shots`). Employees complained about the wait; on a licensed-photo shirt the old budget meant up
  to ~15 wasted generations per video.
- **Lean concept layout, company concept library v14.** Libraries may declare `blocks.craft`; composed clips then
  carry product and print requirements first and hands/fabric/look after the script (~9k characters instead of
  ~20k). `mirror-ootd` is no longer in any montage recipe: mirror footage reverses printed text. held-review still
  sends the company Master verbatim.
- Montage diversity checkpoint and partial export (commit `c8f1239` and `07ac844`).

Proven live before packaging (dev build, normal Create path, 3 SKUs, 2026-12-04): two shirts completed 3/3 clips at
first attempt (3.9 and 7.6 min); the licensed-photo shirt kept 1/3 (held-review and flat-lay refused 3 times each,
`integrity_check_failed`) and exported an 8 s video in 12.8 min.

Verified in `win-unpacked/resources/`: concept library **v14** with `craft.md`, no `rightsDetail`, no `mirror-ootd` in
any recipe; only `prompts/company/concepts/tshirt` shipped (draft and backup libraries moved out of `prompts/` before
the final build, after the first build was found to carry them); no `samples/`, no `.env`. `ffmpeg.exe` and
`ffprobe.exe` executed from inside the package with PATH stripped to the system directories, both exit 0. The
bundled main inlines the budget as `current.attempt >= 3`. The shipped prompts rendered through the app's own
`loadConceptLibrary` / `createPromptService`: **1,050 prompts**, all 7 recipe modes and all 6 recipes, no errors, all
quality checks passing, longest 31,830 of 32,000 (margin **170**). Launching the unpacked build logged none of
`concept_library_warning`, `video_stitcher_unavailable` or `calendar_compositor_unavailable`.

Gates: typecheck green on both projects; `npm run lint` 0 errors (1 pre-existing `react-hooks/exhaustive-deps`
warning); `npm test` 54 files / **567 passed**.

**Deviations, recorded rather than waved through:**

- **`npm audit --audit-level=high` exits 1** on a new `tar <= 8.0.1` advisory. `tar` is pulled only by
  `electron-builder` / `node-gyp` (build tools) and is not in the package; `npm audit --omit=dev --audit-level=high`
  exits 0. Upgrade electron-builder when a release with a fixed `tar` is available.
- **Gitleaks still not installed.** Replaced by a scan of every tracked file for 45-character fragments of the
  company prompts: no new hits; the only fragments found are public placeholder or category text already in `HEAD`.
- **An admin can no longer force `mirror-ootd`** in the Create screen: no recipe opens with it, so planning returns
  *"A three-shot montage could not be planned"*. `lifestyle` already behaved this way. Employees cannot force modes.

_Superseded — 0.2.5: 359,596,465 bytes, SHA-256 `50245FA30D1D41B88032349B796A189DA6B19A27963C8FE9DFD422F1333F0D08`._

---

## Status for 0.2.5 (2026-12-01, internal employee build)

**Artifact:** `POD Video Studio Setup 0.2.5.exe`, 359,596,465 bytes (342.9 MB), built to `D:\pod-release-0.2.5\`
(outside the repo — see the `.asar` gotcha below).
**SHA-256:** `50245FA30D1D41B88032349B796A189DA6B19A27963C8FE9DFD422F1333F0D08`

Adds the queue fix on top of everything in 0.2.4, which was never distributed. An employee coming from 0.2.3
gets all three fixes at once, and the install guide's upgrade notes list all three.

**The queue was never broken.** `JobOrchestrator.create()` does not look at provider state, a new job goes
straight to `QUEUED`, and the single-flight loop (`maxConcurrent = 1`) picks up the oldest queued job when it
is free. The Create screen was refusing to place the order: it required `state === 'ready'`, while one
employee account reports `busy` for the whole 5-7 minutes a multi-scene video takes, so Generate stayed dead
and a yellow *"Provider is not ready"* card sat on the page — reading like a fault while the app was working.

`isProviderAcceptingJobs()` (`src/renderer/src/screens/create-video-logic.ts`) now treats `busy` as usable and
the screen shows a neutral queue notice instead. `quota_limited` deliberately keeps blocking: queuing after
the weekly quota is gone would only pile up `FAILED_QUOTA` jobs.

Verified in the package: all four Muse4AI patches recorded in `muse4ai/POD-BUILD.txt` at pinned commit
`c661f83`; the queue notice string found inside `resources/app.asar`, so the fix is in the artifact and not
only in the source; no `.env` and no `samples/` anywhere.

Gates run on the build machine: typecheck green on both projects; `npm run lint` 0 errors (1 pre-existing
`react-hooks/exhaustive-deps` warning in `CreateVideo.tsx`); `npm test` 53 files / **513 passed**, up from 507
on 0.2.4 — four unit tests for the new helper and two screen tests, the second of which clicks Generate while
busy and asserts the job is actually created. `npm audit --audit-level=high` exit 0 (6 moderate, 0 high or
critical). The bundled Muse4AI was not rebuilt: no patch changed, and `vendor/muse4ai/dist` still carries the
build whose upstream suite passed 69 files / 860 tests for 0.2.4.

**Deviations, recorded rather than waved through:**

- **The queue fix is not yet proven on a live machine.** What needs a person: start a video, go back to
  Create video while it runs, stage another image, confirm Generate is clickable, and confirm the second job
  waits in Queue and then starts by itself when the first finishes. Also confirm Generate is still refused
  when Muse is signed out.
- **The sign-out flow from 0.2.4 is still unproven**, for the same reason as before: it needs a second
  muse.ai account. The vault fix was proven live on this machine during 0.2.4 and is unchanged here.
- **Gitleaks is still not installed on this build machine.** This change touches no prompt text.
- **§5 isolated-PC pilot and §4 Authenticode signing remain open**, as in 0.2.3.

---

## Status for 0.2.4 (2026-12-01, internal employee build)

**Artifact:** `POD Video Studio Setup 0.2.4.exe`, 359,596,319 bytes (342.9 MB), built to `D:\pod-release-0.2.4\`
(outside the repo — see the `.asar` gotcha below).
**SHA-256:** `7109F870FED7E82806DB0AE423FB694AAFEFFD71846AAD1CFB69B7EA446BC17F`

Fixes the two things that stopped employees working. One machine could no longer start at all: Muse4AI exited with
*"Muse4AI could not start — Error while decrypting the ciphertext provided to safeStorage.decryptString"* because
`Vault.get()` threw on a secret written by another machine's DPAPI key, and boot decrypts every stored secret. And
5-6 people were sharing one muse.ai account, which muse.ai suspended; there was no way to move a machine to its own
account, because `--pod-login` only ever routed to the account already there.

Two new Muse4AI patches, both verified present in the shipped `app.asar`:

- `0003-vault-decrypt-fail-soft.diff` — `Vault.get()` returns `null` instead of throwing. Non-destructive: the
  unreadable entry stays on disk and the next `set()` overwrites it. All three callers already handled `null`.
- `0004-pod-signout.diff` — `--pod-signout` removes the signed-in account (wiping its Chromium partition) and
  re-provisions an empty one on the loopback proxy; `ensurePodAccount` extracted from `podProvision`.

POD gains a **Switch Muse account** button at the top right of every screen. `signOut()` waits for the provider to
report `needs_login` before answering, so the Setup screen appears at once rather than up to 15 seconds later.

Verified in the package:

- `muse4ai/POD-BUILD.txt` records all four patches at pinned commit `c661f83`; `0003` and `0004` both found inside
  `muse4ai/resources/app.asar`.
- `calendar-compositor/` with its ffmpeg DLLs present; no `.env` and no `samples/` anywhere in the package.

Gates run on the build machine: typecheck green on both projects; `npm run lint` 0 errors (1 pre-existing
`react-hooks/exhaustive-deps` warning in `CreateVideo.tsx`); `npm test` 53 files / **507 passed**; the bundled
Muse4AI build ran the upstream suite with all four patches applied — **69 files / 860 passed**, 4 skipped (python3).
`npm audit --audit-level=high` exit 0 (6 moderate, **0 high or critical**).

**Deviations, recorded rather than waved through:**

- **A critical advisory appeared during this release and was fixed, after the installer was built.**
  `cross-spawn` 7.0.6 (GHSA-ghv9-86vm-4v8m, command injection on Windows when spawning batch files) reached the tree
  through `eslint`, `electron-builder` and `cross-env` — all devDependencies. It is **not in the installer**
  (`find win-unpacked -iname '*cross-spawn*'` returns nothing; the only production dependencies are dotenv, react,
  react-dom and zod), so the artifact above is unaffected. The lockfile and `node_modules` were moved to 7.1.2 and
  lint and the full suite re-run green afterwards. The next build picks it up.
- **Gitleaks is still not installed on this build machine.** This change touches no prompt text, so the targeted
  company-wording scan that replaced it last time was not repeated. Install gitleaks before the next release.
- **The vault fix is proven on this machine; the sign-out flow is not yet.** `api:signing` in
  `%APPDATA%\MuseStudio\vault.json` was replaced with ciphertext no DPAPI key here can read — the exact condition
  that killed the employee's machine — and the patched Muse4AI booted all the way: 9 processes alive and
  `GET /v1/health` returning `200 {"ok":true,...,"pod":true}`, where the old build showed the dialog and exited.
  The vault was restored from backup afterwards and matches byte for byte.
  What still needs a person, because it needs a second muse.ai account: press **Switch Muse account**, confirm the
  Setup screen appears at once rather than after a poll, sign in with another account, generate one video on it, and
  confirm POD's API key survives so Setup only lights step 3.
- **§5 isolated-PC pilot and §4 Authenticode signing remain open**, as in 0.2.3.

---

## Status for 0.2.3 (2026-12-01, internal employee build)

**Artifact:** `POD Video Studio Setup 0.2.3.exe`, 359,595,286 bytes (342.9 MB), built to `C:\pod-release-0.2.3\`
(not `release/` - see the `.asar` gotcha below; and not `D:`, which had 0.6 GB free before `release/` was cleared).
**SHA-256:** `672A0590F0F7B4CC76FB1BA0779B3AF831070058B48EAF6C4D0E93BA4EBABF3A`

Carries company concept library **v8** and company Master **v5**: the product is a garment rather than a T-shirt
throughout, the garment-type rule reaches the preset path through the apparel category notes, and the skin sections
no longer ban the features that make a face look human. This is the first release whose prompt change was proven on
live generations first - seven jobs on 2026-12-01, the last five on v8.

Verified in `win-unpacked/resources/`:

- concept library `v8`; company Master `version: v5` with **zero** "T-shirt" left in its body;
  `prompts/categories/apparel.md` carries the garment-type rule; no `prompts/company/concepts/samples/`; no `.env`
  anywhere in the package.
- `muse4ai/Muse4AI.exe`, `calendar-compositor/{calendar-compositor,ffmpeg,ffprobe}.exe` and its 7 ffmpeg DLLs.
- **`ffmpeg.exe` and `ffprobe.exe` were executed from inside the package with PATH stripped to the system
  directories; both returned 0**, and `calendar-compositor.exe` printed its usage. Note for whoever runs this check
  next: capture the full output. Piping through `Select-Object -First 1` terminates the pipeline early and reports a
  bogus exit `-1`, which looks like a failure and is not one. The real failure signature is exit `-1073741515`
  (`0xC0000135`) **with no output at all**.
- The shipped prompts were loaded through the app's own `loadConceptLibrary` and `createPromptService` pointed at
  `win-unpacked/resources/prompts`, and **96 prompts across all 8 modes rendered** with no errors, all quality
  checks passing, every one carrying the garment-type rule and `held-review` carrying no "t-shirt" at all. Longest
  31,833 of 32,000: a margin of **167**.

Gates run on the build machine: typecheck green on both projects; `npm run lint` 0 errors (1 pre-existing
`react-hooks/exhaustive-deps` warning in `CreateVideo.tsx`); `npm test` 52 files / **498 passed**;
`npm audit --audit-level=high` exit 0 (6 moderate, **0 high or critical**); CycloneDX SBOM at `release/sbom.json`.

**Two deviations, both recorded rather than waved through:**

- **Gitleaks is not installed on this build machine**, so §2 secret scanning was replaced by a targeted scan of the
  tracked tree for company Master wording - which is the leak that actually happened on 2026-11-29. It found three
  fragments introduced by this change itself (a renamed guard phrase in the public placeholder library and two
  verbatim quotes in `docs/prompts/tshirt-concepts.md`); all three were removed before the commit. Install gitleaks
  before the next release.
- **The unpacked build was not launched.** The developer session held the single-instance lock on the shared
  `%APPDATA%\POD Video Studio`. The three warnings that check would look for are covered individually above: the
  video stitcher and compositor binaries were executed, and the concept library was loaded and rendered through the
  app's own code. Run it when no other instance is up.

_Superseded - 0.2.2: 359,595,225 bytes,
SHA-256 `5C3B5FC0A9EC8DCCF3E73C7B524F0FCC530BF9333A9D654847F6C5DD042F9DE5`, company concept library v6. Its garment
fix was an override sentence that only half worked: scenes with a worn garment came out right, scenes with the
garment held in the hands still produced a short-sleeve tee._

---

## Status for 0.2.2 (2026-11-30, superseded)

**Artifact:** `POD Video Studio Setup 0.2.2.exe`, 359,595,225 bytes (342.9 MB), built to `C:\pod-release-0.2.2\`
(not `release/` — see the `.asar` gotcha below; and not `D:` either, which was down to 912 MB free).
**SHA-256:** `5C3B5FC0A9EC8DCCF3E73C7B524F0FCC530BF9333A9D654847F6C5DD042F9DE5`

Carries company concept library **v6**: the `rights` block (every mode) and `rightsDetail` (composed modes), which
state that the product is sold under licence and that the garment must match the reference image including its
sleeve length. Neither has been proven on a live Muse generation yet.

Verified in the package: library v6 with both blocks, the company Master, `calendar-compositor` with its 7 ffmpeg
DLLs, `muse4ai/Muse4AI.exe`; no `samples/`, no `.env`. **`ffmpeg.exe` and `ffprobe.exe` were executed from inside the
package with PATH stripped to the system directories and both returned 0.** Launching the unpacked build logged none
of `video_stitcher_unavailable`, `calendar_compositor_unavailable` or `concept_library_warning`.

_Superseded — 0.2.1: 359,593,170 bytes,
SHA-256 `7D10F81C2B84B35301E74CB9EF1394E2FD4584A56DF58B92675BC7C051207EC3`._

0.2.1 fixes the shipped-but-unrunnable ffmpeg of 0.2.0 (see "Every bundled binary must be *run*" below). It carries
the seven ffmpeg DLLs, which is the whole 54 MB size increase. Both `ffmpeg.exe` and `ffprobe.exe` were executed from
inside the package with PATH stripped to the system directories and returned 0.

**0.2.0 is withdrawn: do not distribute it.** Montage generates its three Muse clips and then always fails to join
them on any machine without ffmpeg installed.

_Superseded entry — 0.2.0: 302,803,808 bytes,
SHA-256 `BB0225B3AD920179B95F39E21BF3F02D60B7A583D4393DBF27668FD3D624DC81`._

Package contents verified in `win-unpacked/resources/`: concept library `v3` with its montage block, the company
Prompt Master, `calendar-compositor/{calendar-compositor,ffmpeg,ffprobe}.exe`, `muse4ai/Muse4AI.exe`; no
`prompts/company/concepts/samples/`, and no `.env` anywhere in the package. Launching the unpacked build provisioned
the bundled Muse4AI (`muse4ai.key_received`) and logged none of `video_stitcher_unavailable`,
`calendar_compositor_unavailable` or `concept_library_warning`.

Verified on the build machine for this release:

- §1 Code quality — typecheck green on both projects, `npm run lint` 0 errors (1 pre-existing
  `react-hooks/exhaustive-deps` warning in `CreateVideo.tsx`), `npm test` 52 files / 490 passed.
- §2 Supply chain — `npm audit --audit-level=high` and the CycloneDX SBOM (`release/sbom.json`) run as part of the
  release steps below.
- §4 Packaging — per-user NSIS, `asar: true`, `deleteAppDataOnUninstall: false`. `npm run dist` now refuses to package
  without the compositor sidecar (`vendor/calendar-compositor/ensure.mjs`); 0.1.0 shipped without it, so calendar
  compositing and T-shirt montage stitching were both dead in that build.
- Packaging hygiene — `prompts/company/concepts/samples/**` is excluded from `extraResources`; it is 588 KB of
  rendered prompt dumps the app never reads.

### Every bundled binary must be *run* on the build machine, not merely found

`fs.existsSync` proves nothing. 0.2.0 shipped `ffmpeg.exe` and `ffprobe.exe` from a **shared** ffmpeg build without
the seven `av*`/`sw*` DLLs they load. The files were there, so `createStitcher()` logged no warning and the packaged
app looked healthy — **on the build machine, which has `C:\ffmpeg\bin` on the machine PATH**. On an employee's clean
machine every montage generated its clips and then failed to join them.

The signature to recognise: exit status `-1073741515` / `3221225781` = `0xC0000135` = `STATUS_DLL_NOT_FOUND`, with no
output at all.

Guards now in place:

- `vendor/calendar-compositor/ensure.mjs` runs `ffmpeg -version` and `ffprobe -version` with PATH stripped to the
  system directories before `npm run dist` is allowed to proceed. That is as close to a clean machine as the build
  host can get.
- `tools/calendar-compositor/build.ps1` copies every DLL from the ffmpeg bin directory and throws when it finds none.
- `AppContainer.probeVideoTools()` executes the bundled ffmpeg once at startup and logs
  `video_stitcher_unavailable` with the real reason, so the log stops being silent about it.

**Rule for any future bundled binary:** verify it the same way — execute it with a sanitised PATH on the build
machine, and have the build refuse when it cannot start.

### Build machine gotcha: `.asar` files under the repo get locked

`npm run dist` fails at the Electron unpack step with:

```
EPERM: rename 'release\win-unpacked.tmp' -> 'release\win-unpacked'
EBUSY: unlink '...\win-unpacked.tmp\resources\default_app.asar'
```

Cause: any Electron app that has this repo open — VS Code, Orca — runs a file watcher over it, and Electron's asar
layer opens **any** path ending in `.asar` as an archive and keeps the handle in a process-wide cache for the rest of
that process's life. electron-builder extracts `default_app.asar` into the output folder, the watcher touches it, the
handle is taken, and the folder can no longer be renamed or deleted. It is reproducible in isolation: copy any file to
`<repo>\release\x.asar` and it is locked within half a second, while the same bytes as `x.txt` delete fine.

It is **not** antivirus, not a stale `win-unpacked`, not a hard link, and not the app's own dev session — all four were
ruled out by test on 2026-11-30.

Fix: build to an output directory **outside** the repo, which no editor is watching:

```powershell
npx electron-builder --win --config electron-builder.yml -c.directories.output=D:/pod-release-0.2.0
```

Closing the editors instead also works. Note that `release/` may keep locked leftovers from a failed attempt; they
clear when the editor that holds them exits.

**Still open, accepted for this internal build:**

| Gate | State |
|---|---|
| §4 Authenticode signing | **Open.** No certificate yet, so the installer is unsigned and SmartScreen warns on every install. Recipients verify the SHA-256 instead — see `employee-install-guide.md`. |
| FFmpeg licence | **Open.** The bundled build is GPL v3 (`--enable-gpl --enable-version3`); an LGPL build is required before any commercial release. See `docs/sbom/calendar-compositor.md`. |
| §5 Isolated PC pilot | **Open.** Not yet installed on a clean standard-user machine. |
| Muse4AI company-wide rollout | **Open.** Pending product-owner approval — `docs/integration/platform-compatibility.md:51`. |
| Montage on real Muse | **Open.** Never run against a live generation; each failed montage video costs 3 generations of the recipient's weekly quota. |
| App icon | **Open.** `build/icon.ico` absent, so the default Electron icon ships. |

---

## 1. Code Quality & Test Verification

- [ ] **Typecheck:** `npm run typecheck` passes with zero errors on both Node (`tsconfig.node.json`) and Web (`tsconfig.web.json`).
- [ ] **Linting:** `npm run lint` passes cleanly with zero ESLint errors or warnings.
- [ ] **Test Suite:** `npm test` runs all unit and integration tests successfully.
- [ ] **No Native Modules:** Confirm `node:sqlite` (`DatabaseSync`) is used; verify no `better-sqlite3` or native C++ modules are bundled.
- [ ] **No Provider Leaks in Tests:** Vitest runs with offline mocks only; no tests make live network calls or consume generation quota.

---

## 2. Security Audits & Supply Chain Integrity

- [ ] **Dependency Audit:** Run `npm audit --audit-level=high` and confirm zero High or Critical vulnerabilities.
- [ ] **Software Bill of Materials (SBOM):** Generate and attach CycloneDX SBOM artifact:
  ```powershell
  npx --yes @cyclonedx/cyclonedx-npm@1.19.0 --output-file release/sbom.json
  ```
- [ ] **Secret Scanning:** Run Gitleaks scan against git history and working tree using `.gitleaks.toml`:
  ```powershell
  gitleaks detect --source . -v --config .gitleaks.toml
  ```
- [ ] **Action Pinning:** Verify all GitHub Actions in `.github/workflows/` are pinned by full 40-character commit SHAs.

---

## 3. Configuration & Cryptographic Storage Checks

- [ ] **DPAPI Encryption Verification:** Verify `createSecretStore` fails closed when DPAPI is unavailable. Confirm no plaintext or base64 plaintext fallback exists in any secret store path.
- [ ] **Loopback Boundary:** Confirm `assertLoopbackUrl` enforces `127.0.0.1`, `localhost`, or `[::1]`, and rejects `0.0.0.0`, LAN IPs, and external domains.
- [ ] **Redaction Verification:** Verify that log files in `pod-YYYY-MM-DD.log` contain no prompt text, tokens, cookies, signed URLs, or user paths.
- [ ] **No Committed Secrets:** Verify `.env` is absent from git and `.env.example` contains only `PLACEHOLDER` values.

---

## 4. Packaging & Code Signing

- [ ] **Windows Authenticode Signing:** Ensure release build is signed using the company certificate:
  - `CSC_LINK` set to approved `.pfx` certificate path / base64 string.
  - `CSC_KEY_PASSWORD` supplied securely via environment variable.
- [ ] **Verify Signature:** Verify digital signature on generated installer:
  ```powershell
  Get-AuthenticodeSignature "release\POD Video Studio Setup *.exe"
  ```
- [ ] **Verify Installer Properties:**
  - Standard user install (no UAC elevation required).
  - Data directory preserved across updates (`deleteAppDataOnUninstall: false`).
  - ASAR archive enabled (`asar: true`).

---

## 5. Isolated PC Pilot Test

Before broad rollout to employees:
- [ ] **Install on Clean Windows 11 PC:** Execute installer on a non-developer, standard-user test machine.
- [ ] **First Launch:** Confirm app launches without Windows SmartScreen warnings (valid company certificate).
- [ ] **Offline Mock Verification:** Verify mockup upload, SKU input, template selection, and mock generation succeed.
- [ ] **Log & Data Inspection:** Confirm database is created in local `AppData\Roaming\pod-video-studio` and library in `Documents\POD_VIDEO_LIBRARY`. Verify no logs contain sensitive user data.
- [ ] **Uninstall / Upgrade Test:** Perform test update and verify existing library folders and SQLite database are fully intact.
