# Prompt Master Versioning & Lifecycle Management

## 1. Important Notice: Shipped Templates are Placeholders

> [!WARNING]
> **The built-in prompt templates shipped with POD Video Studio (`prompts/master/product-review-v1.md` and `prompts/master/product-review-v2.md`) are PLACEHOLDERS.**
> They provide a working structure for developer testing and early verification, but they do NOT contain the company's approved Prompt Master text. Production video generation requires importing or configuring the company-approved Prompt Master via `PROMPT_MASTER_PATH` or the Admin template manager.

---

## 2. Architecture & Template Sources

POD Video Studio loads prompt templates from three distinct sources, categorized by their provenance:

```
┌─────────────────────────────────────────────────────────────┐
│                       Template Sources                       │
├───────────────────┬─────────────────────┬───────────────────┤
│     'builtin'     │      'company'      │      'admin'      │
│  prompts/master/  │ PROMPT_MASTER_PATH  │  <adminDir>/<id>/ │
│   (Placeholder)   │ (Company Canonical) │ (Admin Revisions) │
└───────────────────┴─────────────────────┴───────────────────┘
```

1. **`builtin`**:
   - Location: `prompts/master/*.md` (e.g. `product-review-v1.md`, `product-review-v2.md`).
   - Flag: `isPlaceholder: true`.
   - Purpose: Shipped with the application bundle to guarantee the system can function in offline or staging environments without external setup.

2. **`company`**:
   - Location: Configured path in `PROMPT_MASTER_PATH` (or config file).
   - Flag: `isPlaceholder: false`.
   - Versioning: Extracted from frontmatter `version: ...` or derived as `company-<sha256 first 8>` if no version header is present.
   - Behavior: When present and readable, it automatically overrides the built-in placeholder and becomes the active default. If the file is missing or unreadable, the application logs a non-fatal warning and safely falls back to the built-in placeholder without crashing.

3. **`admin`**:
   - Location: Private application data directory: `<adminDir>/<id>/<version>.md` (e.g. `userData/prompts/admin/product-review/v3.md`).
   - Flag: `isPlaceholder: false`.
   - Behavior: Saved through the Admin interface.

---

## 3. Template Structure & Frontmatter Schema

Each template is stored as a Markdown file with a YAML-like frontmatter header delimited by `---`:

```markdown
---
id: product-review
version: v2
title: Product review (PLACEHOLDER)
placeholder: true
created_at: 2026-11-23
note: Replace with the company-approved Prompt Master V2 text.
default: true
---
[PLACEHOLDER PROMPT MASTER — replace with the company-approved text via PROMPT_MASTER_PATH or Admin]

Create a realistic human product review video showcasing the product.
Product SKU: {{sku}}
Category: {{product_category}}
Product Name: {{product_name}}
Review Style: {{review_style}}
Duration: {{duration_seconds}} seconds
Aspect Ratio: {{aspect_ratio}}
...
{{category_rules}}
```

### Allowed Template Variables

Templates support strictly validated variables. Unknown variable names (`{{foo}}`) or unclosed braces (`{{bar`) immediately trigger validation errors:

- `{{sku}}`: Product SKU (required).
- `{{product_category}}`: Category name (required).
- `{{product_name}}`: Optional product title. If omitted by the user, the entire line containing `{{product_name}}` is pruned.
- `{{review_style}}`: Optional tone/style directive. If omitted, the entire line is pruned.
- `{{duration_seconds}}`: Video duration. Pruned if missing or if provider has `supportsDuration: false`.
- `{{aspect_ratio}}`: Frame ratio (e.g., `16:9`, `9:16`). Pruned if missing or if provider has `supportsAspectRatio: false`.
- `{{source_image_filename}}`: File name metadata only. Directory paths are stripped to prevent path leakage.
- `{{category_rules}}`: Internal injection slot for group-specific handling notes (`prompts/categories/*.md`).

### Value Sanitization & Injection Defense

To prevent template injection:
1. Control characters are stripped.
2. Newlines in single-line variables are collapsed into single spaces.
3. Any `{{` or `}}` characters within user-supplied values are neutralized to `{ {` and `} }`.
4. Template rendering is strictly single-pass (no recursive evaluation).

---

## 4. Immutability & Version Creation

All template files are strictly immutable:

1. **No Overwrites**: The service saves new versions using the filesystem `wx` flag (`O_CREAT | O_EXCL`). If a file already exists at the target path, the write fails immediately.
2. **Monotonic Version Numbering**: When an admin saves a new version (`saveTemplateVersion`), the service inspects all existing versions of that template ID (e.g., `v1`, `v2`), finds the maximum integer $N$, and writes the new file as `v<N+1>.md` (e.g., `v3.md`).
3. **Audit Trail**: Every admin-saved template records the creation date, author notes, and version title in its frontmatter.

---

## 5. Review & Quality Validation Workflow

Before a new template version can be promoted to default, it must undergo automated quality verification:

```mermaid
flowchart TD
    A["Draft Template (Admin/Import)"] --> B["Quality Checker (8 Rules)"]
    B --> C{"Quality Checks Pass?"}
    C -- "No" --> D["Display Failing Checks in Admin UI (Reported, not auto-fixed)"]
    C -- "Yes" --> E["Diff View vs Current Active Default"]
    E --> F["Admin Promotes: setDefault(id, version)"]
    F --> G["Persisted to adminDir/default.json"]
```

### Quality Rules Checked

1. **`preserve_artwork`**: The prompt must explicitly require preserving the exact uploaded artwork, print, and typography.
2. **`no_design_changes`**: Prohibits altering, recoloring, distorting, mirroring, or redesigning the artwork.
3. **`consistent_product`**: Requires maintaining garment/product construction and appearance consistency.
4. **`natural_texture`**: Mandates natural textures for materials, hands, and skin, prohibiting a plastic look.
5. **`physical_continuity`**: Mandates physically continuous movement, realistic gravity, folds, and object permanence.
6. **`no_impossible_transitions`**: Forbids impossible morphing, sudden disappearance, teleporting, or hands passing through objects.
7. **`human_review_action`**: Enforces an authentic human reviewer interaction demonstrating the product, rejecting mere static pans or slow zooms.
8. **`no_fake_claims`**: Prohibits unauthorized discounts, fake ratings, badges, or fabricated claims.

---

## 6. Setting Default & Safe Instant Rollback

### Default Selection Storage

The active default template version is recorded in `<adminDir>/default.json`:

```json
{
  "product-review": "v3"
}
```

When the service boots:
1. If `<adminDir>/default.json` specifies a version for `product-review` and that version exists, it is marked as `isDefault = true`.
2. Otherwise, if a company master was successfully loaded, the company template is default.
3. Otherwise, built-in template `v2` is default.

### Rolling Back

Because previous version files (`v1.md`, `v2.md`, etc.) are immutable and permanently preserved on disk:
- Rolling back requires only a call to `setDefault(id, previousVersion)` (e.g., `setDefault('product-review', 'v2')`).
- The operation immediately updates `<adminDir>/default.json`.
- The rollback takes effect across the entire application with zero downtime and without modifying or deleting any template files.

---

## 7. Calendar Category Prompt Templates

In addition to apparel (`product-review`), POD Video Studio supports dedicated prompt handling for spiral-bound desk calendars (`calendar-review`):

### Template Isolation & Defaults

- **Template Identifier**: `calendar-review`, with initial built-in version `v1` located at `prompts/master/calendar-review-v1.md`.
- **Placeholder Guarantee**: The built-in calendar template is flagged with `isPlaceholder: true`. The placeholder flag is never stripped until an official company-approved prompt is reviewed and imported.
- **Independent Default Scoping**: The built-in `calendar-review-v1` has `default: false` and does **not** displace the global default template (`product-review` or company master). In `listTemplates()`, `calendar-review-v1` is not the global default.
- **Company Master Loading**: `PROMPT_MASTER_PATH` imports the company-approved template under its specified frontmatter id (defaulting to `product-review` if omitted, such as `tshirt-review`). It does not register as `calendar-review` unless explicitly crafted as such. Custom calendar prompts are versioned and managed through Admin or dedicated files.
- **Resolution Semantics**: Calling `getTemplate('calendar-review')` resolves to an admin-saved version if one exists (or the version selected via `setDefault('calendar-review', ...)`); otherwise it safely falls back to built-in `v1`.

### Category Snippet (`prompts/categories/calendar.md`)

When a job specifies `categoryGroup: 'calendar'`, the PromptService automatically appends the calendar category snippet into the `{{category_rules}}` slot. This snippet enforces physical desk calendar constraints:
1. Physical spiral binding along the top edge throughout.
2. A single, natural page turn revealing a blank, warm-cream, matte interior paper page.
3. Strict prohibition of AI-generated text, calendar dates, numbers, illustrations, patterns, or artwork on the interior page (since original customer artwork is composited locally post-download).
4. Hands positioned on outer edges away from printable areas.
5. Holding the opened page flat, front-facing, and unobstructed for at least 2–3 seconds with all four page edges clearly visible against the background.


---

## 8. T-shirt Concept Template (`tshirt-concepts`)

The `t-shirt` category defaults to a **virtual** template, `tshirt-concepts`. It is not a single file. Each prompt is
composed per job from a concept library:

- the company library is `prompts/company/concepts/tshirt/` (gitignored);
- the tracked placeholder is `prompts/concepts/tshirt/`.

How it relates to the other templates:

- It is listed by `listTemplates()` only when a library loads, and it never takes part in default resolution.
- `findDefaultNonCalendarTemplate` ignores it, so other categories keep their current default.
- The company T-shirt Master (`tshirt-review`) is unchanged and stays selectable. The concept library uses it verbatim
  as the `held-review` preset mode.
- Admin cannot "Save as New Version" for `tshirt-concepts`. Its text is changed by editing the library files and
  bumping `library.json` `version`.

Mode weights can be overridden in Admin (`AdminSettings.conceptWeights`, 0 = disabled). Every job stores the creative
plan it was composed from (`jobs.creative_plan_json`). Library format, composition order, planner and checks:
[`docs/prompts/tshirt-concepts.md`](./tshirt-concepts.md).
