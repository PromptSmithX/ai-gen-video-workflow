import { describe, expect, it } from 'vitest';
import {
  CONCEPT_TEMPLATE_ID,
  GIFTWRAP_CONCEPT_TEMPLATE_ID,
  conceptTemplateIdForCategory,
  isConceptPairValid,
} from './concepts';

describe('concept template registry', () => {
  it('registry maps t-shirt and wrapping-paper to their own concept templates', () => {
    expect(conceptTemplateIdForCategory('t-shirt')).toBe(CONCEPT_TEMPLATE_ID);
    expect(conceptTemplateIdForCategory('wrapping-paper')).toBe(GIFTWRAP_CONCEPT_TEMPLATE_ID);
  });

  it("isConceptPairValid rejects a concept template paired with another template's category", () => {
    expect(isConceptPairValid(CONCEPT_TEMPLATE_ID, 'wrapping-paper')).toBe(false);
    expect(isConceptPairValid(GIFTWRAP_CONCEPT_TEMPLATE_ID, 't-shirt')).toBe(false);
  });
});
