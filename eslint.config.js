// @ts-check

import payloadEsLintConfig from '@payloadcms/eslint-config'

export const defaultESLintIgnores = [
  '**/.*', // ignore all dotfiles
  '**/.git/**',
  '**/.hg/**',
  '**/.pnp.*',
  '**/.svn/**',
  '**/node_modules/**',
  '**/dist/**',
  '**/build/**',
  '**/out/**',
  '**/.next/**',
  '**/coverage/**',
  '**/test-results/**',
  '**/playwright-report/**',
  '**/blob-report/**',
  '**/.yarn/**',
  '**/temp/**',
  '**/.temp/**',
  '**/scratch/**',
  '**/*.log',
  '**/*.tsbuildinfo',
  '**/next-env.d.ts',
  '**/payload-types.ts',
  '**/playwright.config.*',
  '**/vitest.config.*',
  '**/README.md',
  '**/eslint.config.*',
  'dev/**',
  'templates/**',
  'skills/**',
  'functions/**',
]

export default [
  {
    ignores: defaultESLintIgnores,
  },
  ...payloadEsLintConfig,
  {
    rules: {
      'no-restricted-exports': 'off',
    },
  },
  {
    languageOptions: {
      parserOptions: {
        sourceType: 'module',
        ecmaVersion: 'latest',
        projectService: {
          maximumDefaultProjectFileMatchCount_THIS_WILL_SLOW_DOWN_LINTING: 40,
          allowDefaultProject: ['*.js', '*.mjs', '*.spec.ts', '*.d.ts'],
        },
        // projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
]
