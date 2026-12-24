# Copilot Instructions for evicting-cache

## Overview
- This repo is a small TypeScript LRU cache library.
- The main implementation is the `EvictingCache` class in `src/evicting-cache.ts`.
- LRU order is an index-linked list: a `Map<K, number>` maps each key to a slot; keys and values live in arrays indexed by slot, and `next`/`prev` links live in `Int32Array`s. `head` is the least recently used slot and `tail` the most recently used.
- Slots freed by `delete`/`evict` go on a free-slot stack for reuse; a full cache reuses the head slot for the new entry. Storage grows lazily (doubling, capped at capacity) and `clear()` releases it.

## Behavior Rules
- `get(key)` returns the cached value and relinks its slot to the tail. The `Map` is never mutated on a hit.
- `peek(key)` returns the cached value without changing recency.
- Missing values are represented as `undefined` (`V | undefined`), like `Map`. `has()` distinguishes a stored `undefined`.
- `keys()`, `values()`, `entries()`, `[Symbol.iterator]()` and `forEach()` iterate a snapshot taken at call time, in LRU → MRU order. Mutating the cache during iteration must not affect it and must always terminate. Iteration does not change recency or stats.
- `clear()` keeps hit/miss stats; `resetStats()` clears them. A throwing `getOrPut` producer leaves the cache unchanged but its miss is counted.
- Generic key and value support matters. Preserve reference-equality behavior for objects, arrays, Maps, Sets, Dates, Symbols, and bigints.

## Implementation Constraints
- Constructor validation must keep these exact messages, checked in this order:
	- `TypeError`: `capacity must be a number`
	- `RangeError`: `capacity must be an integer`
	- `RangeError`: `capacity must be greater than 0`
- Null out key/value slots on delete/evict/clear so references can be garbage collected. Keep hot paths (`get`/`put`) allocation-free and field shapes monomorphic.
- `isolatedDeclarations` is enabled: exported and public members need explicit parameter and return types.
- Public methods require JSDoc with description, `@param`, and `@returns`.
- ESM only (never CommonJS, `.cjs` or `.mjs`); Node.js >= 22.
- Keep changes small and consistent with the single-class design unless the task explicitly requires larger refactoring.

## Style
- Use tabs for indentation.
- Use single quotes.
- Keep semicolons, matching existing style.
- The project uses strict TypeScript settings, including `noUncheckedIndexedAccess` and `noImplicitReturns`.

## Validation
- `pnpm build` compiles with `tsc` and minifies with Terser to build `dist/`.
- `pnpm type-check` type-checks `src/` and, via `tsconfig.test.json`, the tests, scripts and config files.
- `pnpm lint` lints `src/`, `tests/`, `scripts/` and the config files.
- `pnpm test` runs Vitest.
- `pnpm test:coverage` must stay at 100% coverage for `src/` except `src/index.ts`.
- The release workflow runs linting, type-checking, coverage, and the build; do not break it.

## Test Expectations
- Tests live in `tests/evicting-cache.test.ts`, are grouped by behavior, and are type-checked and linted like the source.
- When changing LRU logic, verify both `get affects LRU order` and `peek does not affect LRU order` behavior, and keep the seeded differential test against the Map-based reference LRU passing.
- When adding methods or changing public behavior, add focused tests and keep coverage at 100%.
- Iterator order is observable through `keys()`, `values()`, and `entries()`; treat it as part of the contract.
