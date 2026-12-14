import js from '@eslint/js';
import globals from 'globals';

export default [
	{ ignores: ['dist/', 'dist-firefox/', 'node_modules/'] },
	js.configs.recommended,
	{
		files: ['extension/**/*.js'],
		languageOptions: {
			ecmaVersion: 2023,
			sourceType: 'module',
			globals: { ...globals.browser, ...globals.serviceworker, ...globals.webextensions },
		},
		rules: {
			// Unused code is cleaned up in 1.2.0; then this becomes an error
			'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none', varsIgnorePattern: '^_' }],
			// Best-effort calls (window placement, badge reset) deliberately swallow errors
			'no-empty': ['error', { allowEmptyCatch: true }],
		},
	},
	{
		files: ['extension/popup.js'],
		languageOptions: { sourceType: 'script' },
	},
	{
		files: ['scripts/**/*.mjs', 'test/**/*.js', 'eslint.config.js'],
		languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: { ...globals.node } },
		rules: { 'no-unused-vars': ['error', { varsIgnorePattern: '^_' }] },
	},
];
