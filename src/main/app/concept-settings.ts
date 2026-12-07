import { CONCEPT_TEMPLATE_ID, CONCEPT_TEMPLATES } from '@shared/concepts';
import type { AdminSettings } from '@shared/config';
import type { PromptService } from '@shared/services';

export function applyConceptSettings(prompts: Pick<PromptService, 'setConceptWeights' | 'setConceptMultiShotShare'>, settings: Partial<AdminSettings>): void {
  prompts.setConceptWeights(settings.conceptWeights ?? null, CONCEPT_TEMPLATE_ID);
  prompts.setConceptMultiShotShare(settings.conceptMultiShotShare ?? null, CONCEPT_TEMPLATE_ID);
  for (const template of CONCEPT_TEMPLATES) {
    if (template.id === CONCEPT_TEMPLATE_ID) continue;
    prompts.setConceptWeights(settings.conceptWeightsByTemplate?.[template.id] ?? null, template.id);
    prompts.setConceptMultiShotShare(settings.conceptMultiShotShareByTemplate?.[template.id] ?? null, template.id);
  }
}
