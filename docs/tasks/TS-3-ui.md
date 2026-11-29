# TS-3 — UI: concept card on Create, labels in Queue / Library, weights in Admin

Read `docs/tasks/COMMON.md`, then `docs/tasks/TS-COMMON.md`, then `docs/prompts/tshirt-concepts.md` §2 and §7. Also
read `docs/tasks/W4-ui.md` and `docs/tasks/CAL-4-ui.md` for UI conventions. The main-process side (TS-1 engine, TS-2
pipeline) lands in parallel or later: code only against the locked contracts and handle missing optional fields
(`RenderedPrompt.concept`, `JobView.concept`, `Job.creativePlan`, `PromptTemplateSummary.conceptModes`).

## You own
- `src/renderer/**`

## Build
1. **Template selection** (`src/renderer/src/screens/create-video-logic.ts`)
   - `findDefaultNonCalendarTemplate` must **ignore** concept templates (`isConceptTemplateId`), the same way it
     ignores calendar templates. Otherwise `tshirt-concepts` (default, non-placeholder, sorted before
     `tshirt-review`) would become the default for hoodie, mug, … .
   - Add `findConceptTemplate(templates)`. It returns the listed `tshirt-concepts` entry, or `null`.
   - In `pickTemplateForCategory`, `isConceptCategory(newCategory.id)` with a listed concept template selects it when
     the category changes into it.
   - Switching from a concept category to another non-calendar category restores the previous non-calendar default
     (`defaultNonCalendarKey`), mirroring the calendar logic.
   - A manual template choice is still never overridden without a category change. On a T-shirt, picking
     `tshirt-review` by hand must stick.
   - If no concept template is listed, T-shirt behaves exactly as today.
   - The initial load in `CreateVideo.tsx` (`:96-121`) must apply the same rule when the first category is `t-shirt`.
2. **Seed and plan** (`CreateVideo.tsx`, extract helpers into the logic file where it keeps them testable)
   - **State.**
     - `conceptSeed`, a uint32 from `crypto.getRandomValues(new Uint32Array(1))[0]`;
     - `conceptModeId`, `'auto'` by default;
     - `lastConceptPlan`, the `concept.plan` of the last non-edited preview.
   - **When the seed changes.**
     - A new seed is drawn when a new source image is staged and when the employee clicks **New concept**.
     - After a successful create the seed changes and the plan resets.
     - A failed create keeps both, like `clientRequestIdRef` (`:442-458`).
   - **Preview** (`:147-202`).
     - For the concept template, send `conceptSeed`.
     - Admins also send `conceptModeId` when it is not `'auto'`.
     - Add them to the effect deps. Typing SKU or product name keeps the same seed, so the concept does not jump.
   - **Create payload** (`buildCreateJobPayload`). For the concept template, add `conceptSeed` and
     `conceptPlan: lastConceptPlan`. This also applies when the employee edited the prompt text: the plan stays for
     traceability. Never send concept fields for other templates.
   - **Generate.** It stays disabled while a concept preview has errors. This already follows from `isGenerateEnabled`.
3. **Concept card** (Create screen, only when the selected template is the concept template)
   - **Contents.**
     - a title "Concept";
     - the summary line;
     - a compact list of labels: Mode, Script, Scene, Cast, Lighting, Mood. Hide `null` labels;
     - the checks, collapsed by default, showing failed ones in red.
   - **New concept** button: draws a new seed, so the preview re-renders.
   - **Admin only** (`isAdmin` prop, passed from `App.tsx`; `CreateVideo` has no such prop today): a select
     `Mode: Auto (recommended) | <label> (weight N)` for each entry of `conceptModes`. Unavailable modes are
     disabled.
   - When the prompt is being edited, show the note "Edited text — the concept is kept for tracking".
   - Staff never have to touch the card: upload, then Generate, still works unchanged.
4. **Queue** (`Queue.tsx`, next to the two-clip sub-line at `:287-291`): for jobs with `view.concept`, add one muted
   line with `view.concept.summary`, truncated with a `title` tooltip.
5. **Library** (`Library.tsx`)
   - Card line (`:365-369`): append ` • Concept: {summary}` when it is present.
   - Preview modal (`:471-474`): list the labels.
   - A **Mode** filter select, built from `conceptModes` of the listed concept template. It filters client-side on
     `view.job.creativePlan?.modeId`. "All" means no filter.
6. **Admin** (`Admin.tsx`)
   - Prompt Master tab, when the selected template is the concept template: disable **Save as New Version**, with the
     note "This template is composed from library files (prompts/company/concepts/tshirt). Edit those files."
     **Set as Default** stays as it is.
   - A **Concept modes** card in the Prompt Master tab:
     - one row per mode: label, risk, default weight, a weight input (0–1000), available, and approved / rejected /
       total;
     - the counts come from `api.jobs.list({ limit: 500 })`, grouped by `job.creativePlan?.modeId`, then by
       `job.reviewStatus`;
     - **Save weights** sends `admin.updateSettings({ conceptWeights })`;
     - **Reset to library weights** sends `conceptWeights: null`;
     - initial values come from `admin.getSettings()`.
7. **i18n.** All new strings go in `src/renderer/src/i18n/en.ts`; none are hard-coded in components.
8. **Fake API** (`src/renderer/src/api/fake-api.ts`), so the dev fallback shows the feature:
   - `listTemplates` includes a placeholder `tshirt-concepts` template with 8 `conceptModes` (ids and weights from
     `docs/prompts/tshirt-concepts.md` §2);
   - `preview` for it returns a deterministic `concept`, with mode = `modes[conceptSeed % 8]` or the forced mode;
   - `jobs.create` stores `creativePlan` from `conceptPlan`, and views carry `concept`;
   - `settings` has `conceptWeights`.

## Required tests (renderer: vitest + testing-library, as the existing screen tests do; pure logic in `create-video-logic.test.ts`)
**Template selection**
- `findDefaultNonCalendarTemplate` skips `tshirt-concepts`.
- Selecting T-shirt picks `tshirt-concepts` when it is listed; when it is not, today's behaviour is unchanged.
- Switching T-shirt → hoodie restores the non-calendar default.
- A manual `tshirt-review` choice on a T-shirt is kept.

**Create screen**
- The concept card shows the summary and labels from a mocked preview.
- New concept → preview is called again with a different `conceptSeed`.
- Typing in SKU → the same `conceptSeed`.
- The create payload carries `conceptPlan` equal to the preview's plan, also after editing the prompt.
- A failed create keeps the seed; a successful one changes it.
- The Mode select appears only for admins, and its value is sent as `conceptModeId`.
- Non-concept templates send no concept fields (calendar and apparel payload tests stay green).

**Queue, Library, Admin**
- Queue shows the summary line for a concept job and nothing for other jobs.
- Library shows the summary, the modal lists the labels, and the Mode filter hides other modes.
- Admin:
  - Save as New Version is disabled for the concept template;
  - saving weights calls `updateSettings` with `{ conceptWeights: {…} }`, and reset sends `null`;
  - the approval counts per mode are computed correctly.

`npm run build` succeeds.

## Definition of done
`npm run typecheck`, `npm run lint`, `npm test`, `npm run build` pass; only owned paths changed vs `dev`;
`worker_done` report with a short description of the concept card and the Admin card.
