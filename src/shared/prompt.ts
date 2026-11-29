/** Prompt Master / template contracts (brief §6). */
import type { ConceptModeSummary, ConceptView } from './concepts';

/**
 * Longest prompt text the app handles: the Muse4AI chat message limit (`CHAT_PROMPT_MAX`, also muse.ai's own).
 * Default for PROMPT_MAX_CHARS and the size cap of every IPC field that carries prompt text.
 */
export const PROMPT_TEXT_MAX_CHARS = 32000;
export const MONTAGE_PROMPT_MAX_CHARS = 4 * PROMPT_TEXT_MAX_CHARS + 1000;
export function montageClipMarker(n: number, total: number): string { return `===== CLIP ${n}/${total} =====`; }
export function joinMontagePrompt(parts: string[]): string { return parts.map((p, i) => `${montageClipMarker(i + 1, parts.length)}\n\n${p.trim()}`).join('\n\n'); }
export function splitMontagePrompt(text: string, expected: number): string[] | null {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const re = /^===== CLIP (\d+)\/(\d+) =====$/;
  const markers = lines.map((l, i) => ({ m: l.trim().match(re), i })).filter((x) => x.m);
  if (markers.length !== expected || markers[0]!.i > 0 && lines.slice(0, markers[0]!.i).some((l) => l.trim())) return null;
  const out: string[] = [];
  for (let i = 0; i < markers.length; i++) { const m = markers[i]!.m!; if (Number(m[1]) !== i + 1 || Number(m[2]) !== expected) return null; const end = markers[i + 1]?.i ?? lines.length; const part = lines.slice(markers[i]!.i + 1, end).join('\n').trim(); if (!part) return null; out.push(part); }
  return out;
}

/** Allowed template variables. Unknown `{{x}}` placeholders are a validation error. */
export const PROMPT_VARIABLES = [
  'sku',
  'product_category',
  'product_name',
  'source_image_filename',
  'duration_seconds',
  'aspect_ratio',
  'review_style',
] as const;

export type PromptVariableName = (typeof PROMPT_VARIABLES)[number];

export interface PromptVariables {
  sku: string;
  product_category: string;
  product_name?: string;
  /** Metadata only; never a local path. */
  source_image_filename?: string;
  /** Only rendered when the provider supports it. */
  duration_seconds?: number;
  /** Only rendered when the provider supports it. */
  aspect_ratio?: string;
  review_style?: string;
}

export interface PromptTemplateSummary {
  /** e.g. "product-review" */
  id: string;
  /** e.g. "v2" */
  version: string;
  title: string;
  /** True when this is the built-in placeholder, not the company-approved text. */
  isPlaceholder: boolean;
  /** 'builtin' = prompts/ folder in the app, 'company' = imported from PROMPT_MASTER_PATH, 'admin' = saved via Admin. */
  source: 'builtin' | 'company' | 'admin';
  isDefault: boolean;
  createdAt: string | null;
  note: string | null;
  /** Concept template (`tshirt-concepts`) only: its presentation modes with effective weights. */
  conceptModes?: ConceptModeSummary[];
  conceptShotMix?: import('./concepts').ConceptShotMixSummary;
}

export interface PromptTemplate extends PromptTemplateSummary {
  body: string;
}

export type QualityRuleId =
  | 'preserve_artwork'
  | 'no_design_changes'
  | 'consistent_product'
  | 'natural_texture'
  | 'physical_continuity'
  | 'no_impossible_transitions'
  | 'human_review_action'
  | 'no_fake_claims';

export interface QualityCheck {
  rule: QualityRuleId;
  label: string;
  passed: boolean;
}

export interface QualityReport {
  passed: boolean;
  checks: QualityCheck[];
}

export interface RenderedPrompt {
  text: string;
  chars: number;
  maxChars: number;
  templateId: string;
  templateVersion: string;
  isPlaceholder: boolean;
  quality: QualityReport;
  /** Validation errors (unknown placeholder, too long, missing variable...). Empty = valid. */
  errors: string[];
  /**
   * Concept template only: the creative plan this text was composed from, its labels and the pre-send checks.
   * Send `concept.plan` back as `conceptPlan` in CreateJobInput so the job gets exactly this text.
   */
  concept?: ConceptView;
}

/** Calendar template where the interior artwork is composited locally onto a blank page (compositor sidecar). */
export const CALENDAR_COMPOSITE_TEMPLATE_ID = 'calendar-review';
/**
 * Calendar template where Muse draws the interior page itself from a two-panel reference board (cover left, interior
 * right). Jobs made with it skip the compositor.
 */
export const CALENDAR_AI_TEMPLATE_ID = 'calendar-review-ai';

/**
 * Calendar template that generates TWO clips, each with ONE artwork: clip A (front cover only) and clip B (inside
 * page only), joined after download. The template holds both prompts, split by TWO_CLIP_MARKER.
 */
export const CALENDAR_TWO_CLIP_TEMPLATE_ID = 'calendar-review-2clip';

/** Line separating the clip A prompt from the clip B prompt (an optional CLIP A marker may open the text). */
export const TWO_CLIP_MARKER = '===== CLIP B =====';
const CLIP_A_MARKER = '===== CLIP A =====';

export function isCalendarTemplateId(id: string): boolean {
  return (
    id === CALENDAR_COMPOSITE_TEMPLATE_ID || id === CALENDAR_AI_TEMPLATE_ID || id === CALENDAR_TWO_CLIP_TEMPLATE_ID
  );
}

/** Splits a two-clip prompt into its clip A and clip B parts; null when the marker is missing or a part is empty. */
export function splitTwoClipPrompt(text: string): { a: string; b: string } | null {
  const lines = text.split(/\r?\n/);
  const idx = lines.findIndex((l) => l.trim() === TWO_CLIP_MARKER);
  if (idx < 0 || lines.slice(idx + 1).some((l) => l.trim() === TWO_CLIP_MARKER)) return null;
  const a = lines
    .slice(0, idx)
    .filter((l) => l.trim() !== CLIP_A_MARKER)
    .join('\n')
    .trim();
  const b = lines.slice(idx + 1).join('\n').trim();
  return a && b ? { a, b } : null;
}
