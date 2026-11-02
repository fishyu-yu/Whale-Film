import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**', '**/node_modules/**', 'refactor/**', 'backend/**', 'frontend/**', 'src/**',
      'apps/web/dist/**',
      /* Legacy provider adapters kept as .mjs (Venera/Legado runtimes + vendored sandbox
         shims). They are exercised by contract tests, not linted as first-party TS. */
      'apps/api/src/features/reading/**/*.mjs',
      'apps/api/src/features/reading/vendor/**',
    ],
  },
  ...tseslint.configs.recommended,
  {
    files: ['apps/**/*.{ts,tsx}', 'packages/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-empty-object-type': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
);
