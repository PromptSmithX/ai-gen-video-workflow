# TS-2 — Concept pipeline: DB, settings, IPC, createJob / regenerate / metadata / JobView

Read `docs/tasks/COMMON.md`, then `docs/tasks/TS-COMMON.md`, then `docs/prompts/tshirt-concepts.md` §7. Also read
`docs/tasks/W6-orchestrator-ipc.md` and `docs/tasks/CAL-5-orchestrator.md`. This branch starts from `dev` **after**
TS-1, the concept engine, was merged. `PromptService.render` already composes the concept template, and
`describeConcept` / `setConceptWeights` work. Use only the `PromptService` interface and do not import TS-1 internals.

## You own
- `src/main/app/**` (job-orchestrator, container)
- `src/main/infra/db/**` (migrations, repositories, `db.test.ts`)
- `src/main/ipc/**`
- `test/e2e/**`, `test/integration/**`

## Build
1. **Migration v4 `jobs_creative_plan`** (`migrations.ts`, the same pattern as v3)
   - Run `ALTER TABLE jobs ADD COLUMN creative_mode TEXT; ALTER TABLE jobs ADD COLUMN creative_plan_json TEXT;
     CREATE INDEX IF NOT EXISTS idx_jobs_creative_mode ON jobs(creative_mode);`.
   - Update the migration assertions in `db.test.ts`.
2. **Repository** (`job-repository.ts`)
   - `JobRow` / `mapRow`:
     - `creativePlan` = `CreativePlanSchema.safeParse(JSON.parse(creative_plan_json))`;
     - `null` when the column is empty or invalid, and never throw on a bad row.
   - `insert` writes `creative_mode = plan.modeId` and the JSON, or NULLs.
   - `listRecentCreativePlans(templateId, limit)` replaces the `TODO(TS-2)` stub. Use parameterized SQL:
     `WHERE prompt_template_id = ? AND creative_plan_json IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT ?`.
     Parse each row and skip invalid ones.
3. **Container** (`container.ts`)
   - `createPromptService({ …, conceptHistory: () => this.db.jobs.listRecentCreativePlans(CONCEPT_TEMPLATE_ID, 200) })`.
   - After creation, call `prompts.setConceptWeights(adminSettings.conceptWeights ?? null)`. `adminSettings` is read
     at `:100`.
   - Log `concept_library_warning` with its fixed message when the service reports one; never log a path.
   - Add `conceptWeights` to `getEffectiveAdminSettings` (`:258`) and `updateSettings` (`:272`). Both list every
     field. After each update call `prompts.setConceptWeights(updated.conceptWeights ?? null)`.
4. **IPC** (`register.ts`). Put the rules in a small pure helper, e.g. `src/main/ipc/concept-guard.ts`, so they can
   be unit-tested.
   - **Category guard** for preview and create: `isConceptTemplateId(templateId) && !isConceptCategory(categoryId)`
     → `PodError('INVALID_PROMPT', 'The T-shirt concept template is only available for the T-shirt category')`.
   - **`prompts:preview`**
     - Pass `concept: { seed: input.conceptSeed, plan: input.conceptPlan, forceModeId }` to `render`.
     - `forceModeId` is `input.conceptModeId` only when `container.isAdmin()`; drop it for anyone else.
   - **`jobs:create`**
     - A non-admin sending `conceptPlan.forcedMode === true` gets `PodError('FORBIDDEN')`.
     - Drop `conceptModeId` for non-admins.
   - Do not rely on the UI hiding the select.
5. **`createJob`** (`job-orchestrator.ts:195-403`)
   - The category guard runs before any file is written.
   - For the concept template, always call `prompts.render` with
     `concept: { plan: input.conceptPlan, seed: input.conceptSeed, forceModeId: input.conceptModeId }`. The IPC
     layer has already sanitized these.
     - If the render has errors, throw `INVALID_PROMPT` (or `PROMPT_TOO_LONG`) as today. Nothing is created.
     - Without `promptOverride`, the text is `rendered.text`.
     - With `promptOverride`, validate it as today and use it. The plan is still `rendered.concept.plan`, and
       `promptOverridden` is `true`.
   - Snapshot label: `${templateVersion}-${plan.modeId}`.
   - `jobs.insert({ …, creativePlan: plan })`.
   - `job_created` log gets `conceptMode: plan.modeId`. That is an id; it is safe.
   - Non-concept templates behave exactly as before: `creativePlan: null`.
6. **`regenerate`** (`:454-557`): copy `creativePlan` from the original. It is the same snapshot, the same text and
   the same concept.
7. **Metadata JSON** (`:1503-1544`): add `concept: { ...plan, summary, labels }` when the job has a plan. This is ids
   and labels only, never prompt text.
8. **`toJobView` and `toJobViewSync`** (`:1618`, `:1652`): `concept: job.creativePlan ?
   this.prompts.describeConcept(job.creativePlan) : null`.

## Required tests
Use a new `test/e2e/concepts-orchestrator.test.ts` built on the same mock-bridge stack as `test/e2e/orchestrator.test.ts`.
Call `createTestStack({ promptMaxChars: PROMPT_TEXT_MAX_CHARS })`; the default in those tests is 4000. The prompt
service is created with `conceptLibraryDir: path.resolve('prompts/concepts/tshirt')` and the `conceptHistory` wired
to the test DB.

**Create and regenerate**
- Render with seed S gives plan P and text T. `createJob({ templateId: 'tshirt-concepts', templateVersion,
  categoryId: 't-shirt', conceptPlan: P, … })` must give:
  - the job reaches SUCCEEDED;
  - `job.creativePlan` deep-equals P;
  - the bridge `prompt` === T, with exactly one POST and one attachment;
  - the metadata JSON has `concept.modeId` and no prompt text.
- Regenerate gives a new job with the same `creativePlan` and the same sent prompt.

**Rejections and overrides**
- A plan with an unknown mode, a wrong `libraryVersion`, or a disallowed option → `INVALID_PROMPT`. No job row and no
  files are created.
- The concept template with `categoryId: 'hoodie'` → `INVALID_PROMPT`.
- `promptOverride` + plan → `promptOverridden: true`, the plan is stored, and the sent text === the override.

**History and DB**
- `listRecentCreativePlans` returns plans newest first and skips jobs without a plan or with another template.
- The planner receives that history: spy on `conceptHistory`, or assert the repository output.
- Migration v4 on a v3 database keeps the old rows (`creativePlan: null`) and the old tests pass unchanged.

**IPC guard** (unit)
- A non-admin's `conceptModeId` is dropped.
- A non-admin's forced plan is rejected; an admin's forced plan is accepted.
- The category guard works.

**Settings and regressions**
- `conceptWeights` round-trips through `updateSettings` / `getEffectiveAdminSettings` and reaches `setConceptWeights`.
- Existing apparel, calendar and two-clip e2e tests pass unchanged. The log-security test still finds no prompt text
  in logs.

**Company** (`it.skipIf` when `prompts/company/concepts/tshirt/library.json` or `prompts/company/tshirt-review-v2.md`
is missing)
- With `companyMasterPath`, a forced `held-review` plan sends a text that starts with the company Master body.
- A forced `flat-lay` plan sends ≤ 32,000 chars.

## Definition of done
`npm run typecheck`, `npm run lint`, `npm test` pass; only owned paths changed vs `dev`; `worker_done` report.
