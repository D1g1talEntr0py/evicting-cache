import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		environment: 'node',
		typecheck: { enabled: false },
		coverage: {
			reporter: [ 'lcov', 'text' ],
			reportsDirectory: 'tests/coverage',
			include: [ 'src' ],
			exclude: [ 'src/index.ts' ],
			thresholds: { statements: 100, branches: 100, functions: 100, lines: 100 }
		}
	},
	resolve: {
		extensions: [ '.js', '.json', '.ts' ]
	}
});
