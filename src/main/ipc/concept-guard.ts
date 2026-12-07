import { getConceptTemplateDef, isConceptPairValid, isConceptTemplateId } from '@shared/concepts';
import { PodError } from '@shared/errors';
import type { CreateJobInput, PromptPreviewInput } from '@shared/ipc';
import type { ConceptRenderOptions } from '@shared/services';

/**
 * Asserts that the template and category are compatible for concept templates.
 */
export function assertConceptCategory(templateId: string, categoryId: string): void {
  if (isConceptTemplateId(templateId) && !isConceptPairValid(templateId, categoryId)) {
    const label = getConceptTemplateDef(templateId)?.label ?? 'Concept';
    throw new PodError(
      'INVALID_PROMPT',
      `The ${label} concept template is only available for its own category`,
    );
  }
}

/**
 * Validates and sanitizes concept options for prompts:preview.
 */
export function guardPreviewConceptInput(
  input: PromptPreviewInput,
  isAdmin: boolean,
): { concept?: ConceptRenderOptions } {
  assertConceptCategory(input.templateId, input.categoryId);

  if (!isConceptTemplateId(input.templateId)) {
    return {};
  }

  const forceModeId = isAdmin ? input.conceptModeId : undefined;
  return {
    concept: {
      seed: input.conceptSeed,
      plan: input.conceptPlan,
      forceModeId,
    },
  };
}

/**
 * Validates and sanitizes concept options for jobs:create.
 */
export function guardCreateJobConceptInput(
  input: CreateJobInput,
  isAdmin: boolean,
): CreateJobInput {
  assertConceptCategory(input.templateId, input.categoryId);

  if (!isAdmin && input.conceptPlan?.forcedMode === true) {
    throw new PodError('FORBIDDEN', 'Forced concept modes require admin privileges');
  }

  return {
    ...input,
    conceptModeId: isAdmin ? input.conceptModeId : undefined,
  };
}
