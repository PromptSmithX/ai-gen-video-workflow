# Current state and proposed architecture

_Last updated: 2026-11-29 — TS-5 montage merged (477 tests on the main checkout with the company library v3)._

## Repository at start
The repository contained only `POD_VIDEO_STUDIO_AGENT_BRIEF.md` — no existing framework, build pipeline, tests,
data layer or security controls to reuse. Per brief §3.2 the stack chosen for an empty repo is
**Electron + TypeScript + React**.

## Stack
| Concern | Choice | Notes |
|---|---|---|
| Shell | Electron 45 (Node 24.22 runtime) | `sandbox`, `contextIsolation`, no `nodeIntegration` |
| Build | electron-vite 6 / Vite 8 | `out/main`, `out/preload`, `out/renderer` |
| UI | React 19, plain CSS | renderer only talks to `window.api` |
| Validation | zod 4 | every IPC payload validated in main |
| Database | built-in `node:sqlite` (`DatabaseSync`) | no native module to rebuild for Electron; WAL; local disk only |
| Tests | vitest 5 (node + jsdom) | provider always mocked; no live Muse calls in CI |
| Installer | electron-builder NSIS, per-user | signing via `CSC_LINK` (empty = unsigned dev build) |

`better-sqlite3` was evaluated and dropped: it has no prebuilt binary for Electron 45 on this machine and would
need a native toolchain on every build host. `node:sqlite` is available in both Node 24 (tests) and Electron 45.

## Module layout (maps to brief §3.2)
| Brief module | Path |
|---|---|
| PODStudio.Domain | `src/shared/*` (contracts, pure) + `src/main/domain` |
| PODStudio.App | `src/main/app` (job orchestrator, use cases), `src/main/ipc` |
| PODStudio.Infrastructure | `src/main/infra/{db,media,config,secrets,logging,diagnostics}` |
| PODStudio.Providers.Muse | `src/main/providers/muse` (only module that knows the bridge contract) |
| PODStudio.UI | `src/renderer`, `src/preload` |
| PODStudio.Installer | `electron-builder.yml`, `build/`, `.github/workflows` |
| Prompt Master | `prompts/` (built-in, placeholder) + `src/main/prompts`; T-shirt concept engine in `src/main/prompts/concepts` |

## Data flow
Renderer → `window.api` (preload, contextBridge) → `ipcMain.handle` (zod-validated) → `JobOrchestrator`
→ `PromptService` / `MediaLibrary` / `PodDatabase` / `MuseProvider` → approved local Muse bridge
(`127.0.0.1` only) → MP4 downloaded to `.part`, validated, hashed, atomically moved under
`POD_VIDEO_LIBRARY/<SKU>/videos/`.

## Configuration
Everything the company must supply (Muse origin, bridge URL, API key, Prompt Master path, library root,
signing cert) is a blank key in `.env` (see `.env.example`). In the installed app, admin settings are stored in the
SQLite `settings` table and the bridge API key in DPAPI-encrypted storage (`safeStorage`), never in `.env`.

## Gates still open (owner: company)
- Exact Muse origin and terms/automation approval — `docs/integration/platform-compatibility.md`.
- Company-approved Prompt Master V2 text — currently a marked placeholder.
- Code-signing certificate.
- Calendar prompt `calendar-review` v1 is a marked placeholder — approve via Admin/Prompt Master.
- Calendar compositor validated on synthetic fixtures only; must be validated on real Muse calendar videos
  before production (brief §14). Bundled `ffmpeg.exe` must be an **LGPL** build for commercial release
  (the dev machine's build is GPL v3) — see `docs/sbom/calendar-compositor.md`.

## Desk Calendar (2026-11-25, `calendar-category-integration.md`)
- Category `desk-calendar` (`promptGroup: 'calendar'`): two uploads — front cover (only image sent to Muse) and
  interior artwork (local-only, byte-identical `interior_artwork` asset, SHA-256, DB migration v2).
- After download, `JobOrchestrator.handleDownloading` runs the bundled sidecar compositor
  (`src/main/infra/compositor`, `tools/calendar-compositor`, ADR-004) before `storeVideo`; failure ⇒
  `DOWNLOAD_FAILED` + `CALENDAR_COMPOSITING_FAILED`, `retry_download` re-processes without a new submit.
- Build the sidecar with `npm run build:compositor` (Python + PyInstaller venv in `tools/calendar-compositor/.venv`)
  before `dist`; without it calendar jobs fail safely, apparel is unaffected.

## T-shirt concept template (2026-11-27, `docs/prompts/tshirt-concepts.md`)
The `t-shirt` category composes each prompt from a concept library. It picks one of 8 presentation modes with spec weights and anti-repeat. Held-review uses the company Master V3.2 verbatim; flat lay, hanger, try-on, detail tour, mirror OOTD, unboxing and lifestyle are composed in block order A–I and checked before they are sent. The plan travels preview → createJob unchanged and is stored per job (migration v4: `creative_mode`, `creative_plan_json`), written to metadata, and shown in Queue and Library. Admin can tune mode weights and force a mode for testing. One Muse generation per video.

**Multi-shot (2026-11-29, TS-4, `docs/tasks/TS-4-multishot.md`).**
- Per draw the planner picks a shot class: multi-shot with the admin share (`conceptMultiShotShare`, default
  `shotMix.multiShotShare` in `library.json`), otherwise a single take.
- A multi-shot script is 3 or 4 shots joined by hard cuts inside one generation; `blocks.outputMultiShot` replaces
  the single-take output block.
- Two-location scripts add `plan.extraLocations` and render LOCATION A / B.
- Held-review multi-shot scripts apply `presetPatches` to the company Master. A mismatch disables the script and
  sets a warning, so the patched text is never sent broken.
- Admin share 0 turns multi-shot off. The company library v2 defaulted to 70 %.
- **Live result:** Muse ignores HARD CUT inside one generation. SKU 45232 sent a 3-shot prompt and came back as one
  continuous 10 s take with 0 cuts, so one-generation multi-shot is not used with Muse.

**Montage (2026-11-29, TS-5, `docs/tasks/TS-5-montage.md`).** A multi-shot T-shirt video is built from 2–4
single-take clips, one Muse generation each, stitched with hard cuts.
- **Planning.** A library with a `montage` block turns the share into a montage share; the TS-4 class draw is
  skipped. A recipe is picked by weight, then one distinct mode per slot. Each clip is a normal single-take plan, and
  later clips reuse the cast of the nearest earlier clip that their mode allows (`preferredCastIds`).
- **Prompt and checks.** Each clip prompt is exactly the single-take prompt of its plan; held-review is the Master
  verbatim. The clips are joined with `===== CLIP n/N =====`. Length (≤ 32,000) and quality are checked per clip, and
  `montage_valid` checks the plan against its recipe.
- **Job.**
  - `segment` runs from 0 to N-1, and every clip sends the same mockup.
  - Request ids are `k`, `k.b`, `k.c`, `k.d`.
  - Clips are saved as `<sku>/segments/<jobId>-<n>.mp4`, recorded in `segment_clips_json` (migration v5).
  - The last clip triggers `stitchClips`: each clip is trimmed to its window, with 30 ms audio fades and libx264
    (the same LGPL gate as the calendar stitcher).
- **Recovery.** Retry resends only the failed clip, Retry Download stitches again, and a restart resumes at the stored
  clip.
- **Company library v3.**
  - Recipes:
    - `review-story` (weight 3): held-review or unboxing, then detail-tour or flat-lay, then try-on, mirror-ootd,
      hanger or lifestyle;
    - `flat-to-worn` (weight 1): flat-lay or hanger, then detail-tour, then try-on or mirror-ootd.
  - 10 s output = 3 × 3.333 s windows: the default is the last 3.333 s, with per-script windows such as held-review
    0–3.333 s.
  - Share 70 %.
  - The one-generation multi-shot scripts were removed.
