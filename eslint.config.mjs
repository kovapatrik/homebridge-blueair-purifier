import js from '@eslint/js';
import eslintConfigPrettier from 'eslint-config-prettier/flat';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(globalIgnores(['dist', '.github', 'homebridge-ui', 'test']), {
  files: ['**/*.ts'],
  extends: [js.configs.recommended, tseslint.configs.recommended, eslintConfigPrettier],
  languageOptions: {
    parserOptions: { projectService: true },
  },
  rules: {
    'dot-notation': 'off',
    eqeqeq: 'warn',
    curly: ['warn', 'all'],
    'max-len': ['warn', { code: 140 }],
    'no-console': 'warn',
    'lines-between-class-members': ['warn', 'always', { exceptAfterSingleLine: true }],
    '@typescript-eslint/no-non-null-assertion': 'off',
    '@typescript-eslint/no-floating-promises': 'error',
  },
});
