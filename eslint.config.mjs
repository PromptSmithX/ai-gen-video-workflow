import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['out/**', 'output/**', 'dist/**', 'release/**', 'node_modules/**', 'coverage/**', 'vendor/muse4ai/.work/**', 'vendor/muse4ai/dist/**', 'vendor/muse4ai/.tmp/**', 'vendor/calendar-compositor/**', 'tools/calendar-compositor/.venv/**', 'tools/calendar-compositor/.pytest_cache/**', 'tools/calendar-compositor/.tmp-*/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'no-console': ['error', { allow: ['warn', 'error'] }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
);
