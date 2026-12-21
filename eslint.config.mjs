import js from '@eslint/js'
import ts from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores([
    '**/dist/**', '**/out/**', '**/.resources/**', '**/.turbo/**', 'docs/**',
    '.github/modernize/.runtime/agent-hooks/**',
  ]),
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx', '**/*.mjs', '**/*.cjs'],
    extends: [js.configs.recommended, ...ts.configs.recommended],
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    // React 与 hooks 规则只针对渲染进程里的组件代码。
    files: ['packages/react-app/src/**/*.{ts,tsx,jsx}', 'apps/desktop/src/renderer/**/*.{ts,tsx,jsx}', 'apps/web/src/renderer/**/*.{ts,tsx,jsx}'],
    ...reactHooks.configs.flat.recommended,
  },
])
