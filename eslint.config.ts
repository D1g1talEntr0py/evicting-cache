import './scripts/eslint-typescript6.ts';
import eslint from '@eslint/js';
import stylistic from '@stylistic/eslint-plugin';
import { defineConfig } from 'eslint/config';
import compat from 'eslint-plugin-compat';
import jsdoc from 'eslint-plugin-jsdoc';
import tslint from 'typescript-eslint';

export default defineConfig({ ignores: [ 'node_modules/**', 'dist/**', 'tests/coverage/**' ] }, {
	files: [ '**/*.ts' ],
	extends: [
		eslint.configs.recommended,
		jsdoc.configs['flat/recommended-typescript'],
		...tslint.configs.recommended,
		...tslint.configs.recommendedTypeChecked
	],
	plugins: { '@typescript-eslint': tslint.plugin, '@stylistic': stylistic, compat, jsdoc },
	languageOptions: {
		parser: tslint.parser,
		parserOptions: {
			project: './tsconfig.test.json',
			ecmaFeatures: { impliedStrict: true },
			tsconfigRootDir: import.meta.dirname,
			allowAutomaticSingleRunInference: true,
			warnOnUnsupportedTypeScriptVersion: false
		}
	},
	settings: {
		jsdoc: {
			mode: 'typescript',
			structuredTags: {
				template: { name: 'namepath-defining', type: true }
			}
		}
	},
	rules: {
		'compat/compat': 'error',
		'jsdoc/check-param-names': [ 'error', { checkDestructured: false } ],
		'jsdoc/require-param': [ 'error', { checkDestructured: false } ],
		'jsdoc/require-returns': 'error',
		'jsdoc/tag-lines': 0,
		'jsdoc/no-defaults': 0,
		'jsdoc/require-jsdoc': [ 'error', {
			exemptEmptyConstructors: true,
			checkConstructors: false,
			require: {
				ClassDeclaration: true,
				FunctionExpression: true,
				MethodDefinition: true
			}
		} ],
		'@stylistic/comma-dangle': [ 'error', 'never' ],
		'@stylistic/indent': [ 'error', 'tab', { SwitchCase: 1 } ],
		'@stylistic/linebreak-style': [ 'error', 'unix' ],
		'@stylistic/quotes': [ 'error', 'single' ],
		'@stylistic/semi': [ 'error', 'always', {
			omitLastInOneLineBlock: true,
			omitLastInOneLineClassBody: true
		} ],
		'@typescript-eslint/unbound-method': 'off',
		'@typescript-eslint/restrict-template-expressions': 'off',
		'@typescript-eslint/no-unsafe-enum-comparison': 'off',
		'@typescript-eslint/method-signature-style': [ 'error', 'property' ],
		'@typescript-eslint/no-unused-vars': [ 'error', {
			args: 'all',
			argsIgnorePattern: '^_',
			caughtErrors: 'all',
			caughtErrorsIgnorePattern: '^_',
			destructuredArrayIgnorePattern: '^_',
			varsIgnorePattern: '^_',
			ignoreRestSiblings: true
		} ]
	}
}, {
	// Tests, tooling scripts and config files only run on Node.js, never in the browsers targeted by `browserslist`.
	files: [ 'tests/**/*.ts', 'scripts/**/*.ts', '*.config.ts' ],
	rules: { 'compat/compat': 'off' }
});
