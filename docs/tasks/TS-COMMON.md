# T-shirt concept feature — rules for every TS worker (read first, after `docs/tasks/COMMON.md`)

**What is being built.** Every T-shirt video used one fixed prompt: the company "Held Review" Master, where a person
holds the product tee in front of their own plain tee. The new **concept template** `tshirt-concepts` composes each
T-shirt prompt from a **concept library**:
- it picks ONE presentation mode from 8 (held-review, flat-lay, hanger, try-on, detail-tour, mirror-ootd, unboxing,
  lifestyle), weighted, with anti-repeat over recent jobs;
- it then picks only the scene, cast, lighting, mood and script that this mode allows;
- it assembles the text in a fixed block order and checks it before anything is sent.

The chosen **creative plan** travels from preview to createJob unchanged, so the text that was previewed is the text
that is sent. The plan is stored on the job, written to metadata and shown in Queue and Library.

Read `docs/prompts/tshirt-concepts.md` completely: library format, composition order, planner, checks and flow. The
original product spec is a local, untracked file. Everything you need from it is in that doc and in your task file.

**All `COMMON.md` hard rules still apply**, with these overrides:

- **Base branch is `dev`**, not `main`. The lead merges your branch into `dev`; do not merge, rebase or push
  yourself. Check your scope with `git diff --stat dev...HEAD`.
- **The shared contracts are already locked on `dev`.** Implement against them; do not edit them:
  - `src/shared/concepts.ts`:
    - template and category: `CONCEPT_TEMPLATE_ID`, `CONCEPT_CATEGORY_IDS`, `isConceptTemplateId`, `isConceptCategory`;
    - plan, labels and views: `CreativePlanSchema` / `CreativePlan`, `CreativePlanLabels`, `ConceptDescription`,
      `ConceptView`, `ConceptCheckId` / `ConceptCheck` / `ConceptCheckReport`, `ConceptModeSummary`;
    - weights and seed: `ConceptWeightsSchema`, `ConceptSeedSchema`;
    - the `library.json` schemas: `ConceptLibraryManifestSchema`, `ConceptModeSchema`, `ConceptOptionSchema`,
      `ConceptScriptSchema`, `ConceptCompatibilityRuleSchema`, `ConceptAntiRepeatSchema`.
  - `src/shared/prompt.ts`: `PromptTemplateSummary.conceptModes?` and `RenderedPrompt.concept?`.
  - `src/shared/services.ts`:
    - `RenderArgs.concept?: ConceptRenderOptions` (`seed?`, `plan?`, `forceModeId?`);
    - `PromptService.setConceptWeights` and `describeConcept`;
    - `JobRepository.listRecentCreativePlans`;
    - the `createPromptService` options comment (`conceptLibraryDir?`, `conceptHistory?`).
  - `src/shared/ipc.ts`:
    - `PromptPreviewInput` (inherited by `CreateJobInput`) gains `conceptSeed?`, `conceptModeId?` and `conceptPlan?`;
    - `JobView.concept?: ConceptDescription | null`;
    - `UpdateSettingsInput.conceptWeights`.
  - `src/shared/domain.ts`: `Job.creativePlan?: CreativePlan | null`.
  - `src/shared/config.ts`: `AdminSettings.conceptWeights?`.
- **Contract stubs** were added by the lead and must be replaced by the owning task:
  - `TODO(TS-1)` in `src/main/prompts/service.ts`: `setConceptWeights` and `describeConcept`;
  - `TODO(TS-2)` in `src/main/infra/db/repositories/job-repository.ts`: `listRecentCreativePlans`.
- **Concept libraries.**
  - `prompts/concepts/tshirt/` is the tracked placeholder library; use it in tests. Do not rewrite its text. If a
    check of yours cannot pass with it, `ask`.
  - The real company library (`prompts/company/concepts/tshirt/`) and the company Master
    (`prompts/company/tshirt-review-v2.md`) are proprietary and gitignored. They are **not** in your worktree; never
    create or commit files under `prompts/company/`. Tests that need them use
    `it.skipIf(!fs.existsSync(<path>))`, the same pattern as `test/e2e/orchestrator.test.ts:205`.
- **Non-negotiable product rules:**
  - The Muse provider contract and payload are untouched: one prompt plus one image per generation, and no new
    request fields.
  - The calendar flows are unchanged.
  - The `tshirt-review` template stays selectable, and its text is sent byte-for-byte as before.
  - Categories other than `t-shirt` keep today's default template.
  - Prompt text never goes into logs, metadata JSON or the DB; only plan ids and labels do.
  - Everything that worked before keeps working. Existing tests stay green and unchanged unless your task says
    otherwise.
- Add new tests for everything under "Required tests".
- If you need a shared-contract change, a new dependency, or an edit outside "You own", run
  `orca orchestration ask ...` and wait.
- Finish with `worker_done`: summary, files changed, test counts (tail of the typecheck, lint and test output), and
  open issues.
