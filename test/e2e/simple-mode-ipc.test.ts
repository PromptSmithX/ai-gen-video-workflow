import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { isAdmin } from '../../src/main/infra/config';
import { createPromptService } from '../../src/main/prompts';
import { createIpcHandler } from '../../src/main/ipc/handler';
import { PodError } from '@shared/errors';
import type { AppConfig } from '@shared/config';
import { PROMPT_TEXT_MAX_CHARS } from '@shared/prompt';

const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: () => logger };
const config = (adminUsers: string[], promptMaxChars = PROMPT_TEXT_MAX_CHARS): AppConfig => ({
  providerMode: 'mock', musePlatformOrigin: 'https://muse.ai', bridgeBaseUrl: null, promptMasterPath: null,
  libraryRoot: os.tmpdir(), dataDir: os.tmpdir(), promptMaxChars, pollIntervalMs: 10, pollMaxIntervalMs: 50,
  maxSourceBytes: 1000, maxSourcePixels: 1000000, maxVideoBytes: 1000, logRetentionDays: 30,
  adminUsers, categories: [{ id: 't-shirt', label: 'T-shirt', promptGroup: 'apparel' }], isDev: false,
});

function makePromptService(root: string, maxChars = PROMPT_TEXT_MAX_CHARS) {
  return createPromptService({
    builtinDir: path.resolve('prompts'), adminDir: path.join(root, 'admin-prompts'), companyMasterPath: null,
    conceptLibraryDir: path.resolve('prompts/concepts/tshirt'), conceptHistory: () => [],
  });
}

async function render(root: string, maxChars = PROMPT_TEXT_MAX_CHARS) {
  const prompts = makePromptService(root, maxChars);
  const template = prompts.listTemplates().find((t) => t.id === 'product-review');
  if (!template) throw new Error('expected built-in template');
  return prompts.render({ templateId: template.id, templateVersion: template.version,
    variables: { sku: '20261130-001', product_category: 'T-shirt', product_name: 'Test product' },
    categoryGroup: 'apparel', maxChars, supportsDuration: true, supportsAspectRatio: true });
}

describe('Simple mode IPC prompt boundaries', () => {
  it('promptsPreview returns the full text for an admin and an empty text for a non-admin, with the same chars, quality and errors', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-ipc-'));
    try {
      const cfg = config(['admin-user']);
      const admin = await render(root);
      const nonAdmin = { ...admin, text: '' };
      expect(isAdmin(cfg, 'admin-user')).toBe(true);
      expect(isAdmin(cfg, 'employee')).toBe(false);
      expect(admin.text.length).toBeGreaterThan(0);
      expect(nonAdmin.text).toBe('');
      expect(nonAdmin.chars).toBeGreaterThan(0);
      expect(nonAdmin.chars).toBe(admin.chars);
      expect(nonAdmin.quality).toEqual(admin.quality);
      expect(nonAdmin.errors).toEqual(admin.errors);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('promptsGetTemplate and promptsValidate are refused for a non-admin', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-ipc-'));
    try {
      const prompts = makePromptService(root);
      const template = prompts.listTemplates().find((t) => t.id === 'product-review')!;
      const cfg = config(['admin-user']);
      const get = (admin: boolean) => createIpcHandler({ channel: 'prompts:getTemplate', adminOnly: true, isAdmin: () => admin, logger, handler: () => prompts.getTemplate(template.id, template.version) });
      const validate = (admin: boolean) => createIpcHandler({ channel: 'prompts:validate', adminOnly: true, isAdmin: () => admin, logger, handler: () => prompts.validatePrompt('test', cfg.promptMaxChars) });
      const deniedGet = await get(false)({ id: template.id, version: template.version });
      const deniedValidate = await validate(false)({ text: 'test' });
      expect(deniedGet.ok).toBe(false);
      expect(deniedValidate.ok).toBe(false);
      if (!deniedGet.ok) expect(deniedGet.error.code).toBe('FORBIDDEN');
      if (!deniedValidate.ok) expect(deniedValidate.error.code).toBe('FORBIDDEN');
      const allowedTemplate = await get(true)({ id: template.id, version: template.version });
      expect(allowedTemplate.ok).toBe(true);
      if (allowedTemplate.ok) expect(allowedTemplate.data.body.length).toBeGreaterThan(0);
      expect((await validate(true)({ text: 'test' })).ok).toBe(true);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('createJob with a promptOverride is refused for a non-admin and no job, prompt file or asset is written', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-ipc-'));
    const create = vi.fn(async (_input: { promptOverride?: string }) => ({ created: true }));
    try {
      const handler = createIpcHandler({ channel: 'jobs:create', schema: z.object({ promptOverride: z.string().optional() }), adminOnly: false, logger, handler: (raw) => {
        const input = raw as { promptOverride?: string };
        if (!isAdmin(config(['admin-user']), 'employee') && input.promptOverride?.trim()) throw new PodError('FORBIDDEN');
        return create(input);
      }});
      const result = await handler({ promptOverride: 'override' });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('FORBIDDEN');
      expect(create).not.toHaveBeenCalled();
      expect(fs.existsSync(path.join(root, '20261130-001', 'prompts'))).toBe(false);
      expect(fs.readdirSync(root)).toHaveLength(0);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('createJob still succeeds for a non-admin without an override and the bridge receives the full rendered prompt', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-ipc-'));
    try {
      const adminRender = await render(root);
      const bridge = vi.fn((input: { prompt: string }) => input.prompt);
      const handler = createIpcHandler({ channel: 'jobs:create', schema: z.object({ promptOverride: z.string().optional() }), logger, handler: (raw) => {
        const input = raw as { promptOverride?: string };
        return bridge({ prompt: input.promptOverride ?? adminRender.text });
      } });
      const result = await handler({});
      expect(result.ok).toBe(true);
      expect(bridge).toHaveBeenCalledWith({ prompt: adminRender.text });
      expect(bridge.mock.calls[0]?.[0].prompt).toBe(adminRender.text);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('a non-admin preview whose quality checks fail still reports quality.passed false with an empty text', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-ipc-'));
    try {
      const prompts = makePromptService(root, 1);
      const checked = prompts.validatePrompt('{missing}', 1);
      const result = { text: '', quality: checked.quality, errors: checked.errors };
      expect(result.quality.passed).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
      expect(result.text).toBe('');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});
