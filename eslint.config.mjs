import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
    {
        ignores: ['dist/**', 'coverage/**', 'node_modules/**', 'uploads/**', '.stryker-tmp/**'],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        files: ['**/*.{js,cjs,mjs,ts}'],
        languageOptions: {
            globals: globals.node,
        },
        rules: {
            '@typescript-eslint/no-explicit-any': 'off',
            '@typescript-eslint/no-require-imports': 'off',
            '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
            '@typescript-eslint/no-empty-object-type': 'off',
            'no-empty': ['error', { allowEmptyCatch: true }],
            'no-control-regex': 'off',
            'no-useless-assignment': 'off',
            'no-useless-escape': 'warn',
            'prefer-const': 'warn',
        },
    },
    prettier,
);
