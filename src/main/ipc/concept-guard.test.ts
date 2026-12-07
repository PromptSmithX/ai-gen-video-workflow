import { describe, expect, it } from 'vitest';
import type { CreativePlan } from '@shared/concepts';
import { PodError } from '@shared/errors';
import type { CreateJobInput, PromptPreviewInput } from '@shared/ipc';
import {
  assertConceptCategory,
  guardCreateJobConceptInput,
  guardPreviewConceptInput,
} from './concept-guard';

describe('concept-guard', () => {
  it('rejects giftwrap-concepts with the t-shirt category and tshirt-concepts with wrapping-paper', () => {
    expect(() => assertConceptCategory('giftwrap-concepts', 't-shirt')).toThrow(/Wrapping paper/);
    expect(() => assertConceptCategory('tshirt-concepts', 'wrapping-paper')).toThrow('The T-shirt concept template is only available for the T-shirt category');
  });
  it('rejects blanket-concepts with another category and other concept templates with blanket', () => {
    expect(() => assertConceptCategory('blanket-concepts', 'blanket')).not.toThrow();
    expect(() => assertConceptCategory('blanket-concepts', 'woven-blanket')).not.toThrow();
    expect(() => assertConceptCategory('tshirt-concepts', 'woven-blanket')).toThrow(PodError);
    expect(() => assertConceptCategory('blanket-concepts', 't-shirt')).toThrow('The Blanket concept template is only available for the Blanket category');
    expect(() => assertConceptCategory('blanket-concepts', 'wrapping-paper')).toThrow(PodError);
    expect(() => assertConceptCategory('giftwrap-concepts', 'blanket')).toThrow('The Wrapping paper concept template is only available for the Wrapping Paper category');
    expect(() => assertConceptCategory('tshirt-concepts', 'blanket')).toThrow(PodError);
  });
  const dummyPlan: CreativePlan = {
    libraryId: 'tshirt-concepts',
    libraryVersion: '1.0.0',
    seed: 42,
    modeId: 'flat-lay',
    scriptId: 'smooth-and-point',
    sceneId: null,
    castId: null,
    lightingId: null,
    moodId: null,
    shotStructure: 'single',
    forcedMode: false,
  };

  const forcedPlan: CreativePlan = {
    ...dummyPlan,
    forcedMode: true,
  };

  describe('category guard', () => {
    it('accepts concept template with t-shirt category', () => {
      expect(() => assertConceptCategory('tshirt-concepts', 't-shirt')).not.toThrow();
    });

    it('rejects concept template with non-tshirt category (e.g. hoodie or mug)', () => {
      expect(() => assertConceptCategory('tshirt-concepts', 'hoodie')).toThrowError(
        /The T-shirt concept template is only available for the T-shirt category/,
      );
      try {
        assertConceptCategory('tshirt-concepts', 'hoodie');
      } catch (err) {
        expect(err).toBeInstanceOf(PodError);
        expect((err as PodError).code).toBe('INVALID_PROMPT');
      }

      expect(() => assertConceptCategory('tshirt-concepts', 'mug')).toThrow(PodError);
    });

    it('allows non-concept templates with any category', () => {
      expect(() => assertConceptCategory('tshirt-review', 'hoodie')).not.toThrow();
      expect(() => assertConceptCategory('mug-showcase', 'mug')).not.toThrow();
    });
  });

  describe('prompts:preview guard', () => {
    const basePreviewInput: PromptPreviewInput = {
      sku: 'TEE-001',
      templateId: 'tshirt-concepts',
      categoryId: 't-shirt',
      conceptSeed: 12345,
      conceptModeId: 'try-on',
      conceptPlan: dummyPlan,
    };

    it('retains conceptModeId as forceModeId when admin', () => {
      const res = guardPreviewConceptInput(basePreviewInput, true);
      expect(res.concept).toEqual({
        seed: 12345,
        plan: dummyPlan,
        forceModeId: 'try-on',
      });
    });

    it('drops conceptModeId when not admin', () => {
      const res = guardPreviewConceptInput(basePreviewInput, false);
      expect(res.concept).toEqual({
        seed: 12345,
        plan: dummyPlan,
        forceModeId: undefined,
      });
    });

    it('returns empty concept options for non-concept templates', () => {
      const res = guardPreviewConceptInput(
        { ...basePreviewInput, templateId: 'tshirt-review' },
        true,
      );
      expect(res).toEqual({});
    });

    it('enforces category guard on preview', () => {
      expect(() =>
        guardPreviewConceptInput(
          { ...basePreviewInput, categoryId: 'hoodie' },
          true,
        ),
      ).toThrow(PodError);
    });
  });

  describe('jobs:create guard', () => {
    const baseCreateInput: CreateJobInput = {
      sku: 'TEE-001',
      templateId: 'tshirt-concepts',
      templateVersion: '1.0.0',
      categoryId: 't-shirt',
      clientRequestId: '11111111-1111-1111-1111-111111111111',
      sourceToken: 'token-source',
      conceptSeed: 12345,
      conceptModeId: 'try-on',
      conceptPlan: dummyPlan,
    };

    it('drops conceptModeId for non-admins', () => {
      const sanitized = guardCreateJobConceptInput(baseCreateInput, false);
      expect(sanitized.conceptModeId).toBeUndefined();
      expect(sanitized.conceptPlan).toEqual(dummyPlan);
    });

    it('preserves conceptModeId for admins', () => {
      const sanitized = guardCreateJobConceptInput(baseCreateInput, true);
      expect(sanitized.conceptModeId).toBe('try-on');
    });

    it('rejects non-admin sending forcedMode plan with FORBIDDEN', () => {
      const inputWithForced: CreateJobInput = {
        ...baseCreateInput,
        conceptPlan: forcedPlan,
      };

      expect(() => guardCreateJobConceptInput(inputWithForced, false)).toThrowError(
        /Forced concept modes require admin privileges/,
      );
      try {
        guardCreateJobConceptInput(inputWithForced, false);
      } catch (err) {
        expect(err).toBeInstanceOf(PodError);
        expect((err as PodError).code).toBe('FORBIDDEN');
      }
    });

    it('accepts admin sending forcedMode plan', () => {
      const inputWithForced: CreateJobInput = {
        ...baseCreateInput,
        conceptPlan: forcedPlan,
      };

      const res = guardCreateJobConceptInput(inputWithForced, true);
      expect(res.conceptPlan?.forcedMode).toBe(true);
    });

    it('enforces category guard on create', () => {
      expect(() =>
        guardCreateJobConceptInput(
          { ...baseCreateInput, categoryId: 'hoodie' },
          true,
        ),
      ).toThrow(PodError);
    });
  });
});
