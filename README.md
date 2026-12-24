# Evicting Cache

[![npm version](https://img.shields.io/npm/v/evicting-cache?color=blue)](https://www.npmjs.com/package/evicting-cache)
[![npm downloads](https://img.shields.io/npm/dm/evicting-cache)](https://www.npmjs.com/package/evicting-cache)
[![CI](https://github.com/D1g1talEntr0py/evicting-cache/actions/workflows/ci.yml/badge.svg)](https://github.com/D1g1talEntr0py/evicting-cache/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/D1g1talEntr0py/evicting-cache/graph/badge.svg)](https://codecov.io/gh/D1g1talEntr0py/evicting-cache)
[![License: ISC](https://img.shields.io/github/license/D1g1talEntr0py/evicting-cache)](https://github.com/D1g1talEntr0py/evicting-cache/blob/main/LICENSE)
[![Node.js](https://img.shields.io/node/v/evicting-cache)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-7.x-blue?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

A lightweight, high-performance TypeScript implementation of an LRU (Least Recently Used) cache with automatic eviction.

Entries are kept in a doubly linked list, ordered from least to most recently used, whose links are stored in typed arrays. A `Map` from each key to its slot in the list gives O(1) lookups. A cache hit is one `Map` lookup plus relinking the entry to the most recently used end, so hits never allocate or modify the `Map`. When the cache is full, the least recently used slot is reused for the new entry.

## Installation

```bash
# pnpm 🎉
pnpm add evicting-cache

# npm 🤷🏽‍♂️
npm install evicting-cache
```

## Features

- 🚀 **High Performance** - O(1) `get`, `put`, `peek`, `has`, `delete` and `evict`; cache hits don't allocate
- 📦 **Lightweight** - Zero dependencies, small bundle size
- 🔄 **LRU Eviction** - Automatic removal of least recently used items
- 💾 **Lazy Storage** - Memory grows with the number of entries, never pre-allocated for the full capacity
- 📊 **Statistics Tracking** - Built-in hit/miss ratio monitoring
- 🔢 **Batch Operations** - Efficient multi-key operations
- 🧊 **Snapshot Iteration** - Safe to modify the cache while iterating over it
- 🎯 **Type Safe** - Full TypeScript support with generics
- ✅ **100% Test Coverage** - Thoroughly tested and reliable
- 🌐 **Modern ES Modules** - Native ESM support
- 🔍 **Map-like API** - Familiar interface with additional features

## Usage

### Basic Example

```typescript
import { EvictingCache } from 'evicting-cache';

// Create a cache with capacity of 3 items (default is 100)
const cache = new EvictingCache<string, string>(3);

cache.put('key1', 'value1');
cache.put('key2', 'value2');
cache.put('key3', 'value3');
cache.put('key4', 'value4'); // 'key1' is evicted (LRU)

console.log(cache.get('key1')); // undefined (evicted)
console.log(cache.get('key2')); // 'value2'
console.log(cache.get('key3')); // 'value3'
console.log(cache.get('key4')); // 'value4'

cache.put('key5', 'value5'); // 'key2' is evicted

console.log(cache.get('key2')); // undefined (evicted)
console.log(cache.size); // 3
```

### Initial Entries and Chaining

```typescript
// Key and value types are inferred from the entries: EvictingCache<string, number>
const cache = new EvictingCache(3, [['a', 1], ['b', 2]]);

// put() returns the cache, so calls can be chained
cache.put('c', 3).put('d', 4); // 'a' is evicted

console.log([...cache.keys()]); // ['b', 'c', 'd']
```

Initial entries are added in order with the same semantics as `put()`, so if there are more entries than the capacity, the earliest ones are evicted.

### LRU Behavior

```typescript
const cache = new EvictingCache<string, number>(3);

cache.put('a', 1);
cache.put('b', 2);
cache.put('c', 3);
// Order: a, b, c (a is LRU)

cache.get('a'); // Access 'a', moves it to most recent
// Order: b, c, a (b is now LRU)

cache.put('d', 4); // Evicts 'b' (LRU)
// Order: c, a, d

console.log(cache.has('b')); // false (evicted)
```

### Peek Without Affecting LRU

```typescript
const cache = new EvictingCache<string, string>(2);

cache.put('x', 'hello');
cache.put('y', 'world');

// peek() reads without updating LRU order
console.log(cache.peek('x')); // 'hello'
// 'x' remains LRU

cache.put('z', 'new'); // 'x' is evicted
console.log(cache.has('x')); // false
```

### Missing Keys and Stored `undefined`

`get()` and `peek()` return `undefined` for a missing key, just like `Map.prototype.get`. If you store `undefined` as a value, use `has()` to tell the two apart. Stored `null` values are returned as `null`.

```typescript
const cache = new EvictingCache<string, string | undefined>(10);

cache.put('a', undefined);

console.log(cache.get('a')); // undefined (stored)
console.log(cache.get('b')); // undefined (missing)
console.log(cache.has('a')); // true
console.log(cache.has('b')); // false
```

### Get or Compute

```typescript
const formatters = new EvictingCache<string, Intl.NumberFormat>(10);

/** Returns a cached currency formatter, creating it only on the first request for a locale/currency pair. */
function getCurrencyFormatter(locale: string, currency: string): Intl.NumberFormat {
  return formatters.getOrPut(`${locale}:${currency}`, () => new Intl.NumberFormat(locale, { style: 'currency', currency }));
}

console.log(getCurrencyFormatter('en-US', 'USD').format(42)); // '$42.00' (miss: creates and caches the formatter)
console.log(getCurrencyFormatter('en-US', 'USD').format(7)); // '$7.00' (hit: reuses the cached formatter)
```

- On a hit, the cached value is returned and the key becomes the most recently used. This counts as a hit.
- On a miss, the miss is counted, then the producer runs and its result is stored as the most recently used entry (evicting the least recently used entry if the cache is full).
- If the producer throws, the error propagates and `getOrPut()` leaves the cache contents and order unchanged, but **the miss is still counted**. Changes the producer itself made to the cache are not rolled back.
- If the producer itself puts the same key, the value the producer returns wins and is stored once, as the most recently used entry.

> **Avoid caching Promises that may reject.** `getOrPut()` stores whatever the producer returns, so a rejected Promise would stay cached and every later caller would receive the same rejection. Prefer awaiting the work and caching the resolved value with `put()`.

### Batch Operations

```typescript
const cache = new EvictingCache<string, number>(100);

// Add multiple entries at once
cache.putAll([
  ['a', 1],
  ['b', 2],
  ['c', 3]
]);

// Can also use a Map, or readonly tuples
cache.putAll(new Map([['d', 4], ['e', 5]]));
cache.putAll([['f', 6], ['g', 7]] as const);

// Get multiple values (returns Map, excludes missing keys)
const values = cache.getAll(['a', 'b', 'missing']);
console.log(values.size); // 2
console.log(values.get('a')); // 1
console.log(values.has('missing')); // false

// Delete multiple keys (returns count removed)
const removed = cache.deleteAll(['a', 'c', 'missing']);
console.log(removed); // 2
```

### Cache Statistics

```typescript
import { EvictingCache, type CacheStats } from 'evicting-cache';

const cache = new EvictingCache<string, string>(10);

cache.put('a', 'value1');
cache.get('a'); // hit
cache.get('b'); // miss
cache.get('a'); // hit

const stats: CacheStats = cache.getStats();
console.log(stats.hits); // 2
console.log(stats.misses); // 1
console.log(stats.hitRate); // 0.667 (66.7%)

// clear() removes the entries but keeps the statistics
cache.clear();
console.log(cache.getStats().hits); // 2

// Reset statistics
cache.resetStats();
console.log(cache.getStats().hits); // 0
```

`get()`, `getOrPut()` and `getAll()` count hits and misses. `peek()`, `has()` and iteration do not.

### Iteration

```typescript
const cache = new EvictingCache<string, number>(3);
cache.put('a', 1);
cache.put('b', 2);
cache.put('c', 3);

// Iterate over entries (LRU to MRU order)
for (const [key, value] of cache) {
  console.log(key, value);
}

// Or use forEach
cache.forEach((value, key, cache) => {
  console.log(key, value);
});

// Get keys, values, or entries
console.log([...cache.keys()]); // ['a', 'b', 'c']
console.log([...cache.values()]); // [1, 2, 3]
console.log([...cache.entries()]); // [['a', 1], ['b', 2], ['c', 3]]
```

`keys()`, `values()`, `entries()`, `[Symbol.iterator]()` and `forEach()` iterate over a **snapshot** taken when they are called, ordered from least to most recently used. Iterating does not change the LRU order or the statistics. You may modify the cache during iteration: the changes do not affect the iteration in progress, which always terminates.

```typescript
// Refresh every entry: visits 'a', 'b' and 'c' exactly once
for (const key of cache.keys()) {
  cache.get(key);
}

// Entries added during iteration are not visited; removed or changed entries are still visited with their snapshot values
cache.forEach((value, key, cache) => cache.put(`${key}!`, value));
```

The iterators are built-in iterator objects, so the ES2025 iterator helpers are available in runtimes that support them (including Node.js 22+):

```typescript
const evens = cache.values().filter((value) => value % 2 === 0).toArray();
```

## API Reference

### Constructor

- `new EvictingCache<K, V>(capacity?: number, entries?: Iterable<readonly [K, V]>)` - Creates a new cache with the specified capacity (default: 100), optionally filled with `entries` using `put()` semantics
  - Throws `TypeError('capacity must be a number')` if `capacity` is not a number
  - Throws `RangeError('capacity must be an integer')` if `capacity` is not an integer (including `NaN` and `±Infinity`)
  - Throws `RangeError('capacity must be greater than 0')` if `capacity` is less than 1

### Core Methods

- `get(key: K): V | undefined` - Returns the value (or `undefined` if missing) and updates LRU order
- `peek(key: K): V | undefined` - Returns the value (or `undefined` if missing) without updating LRU order
- `put(key: K, value: V): this` - Adds or updates a key-value pair, evicting the LRU item if full; returns the cache for chaining
- `delete(key: K): boolean` - Removes a key from the cache
- `has(key: K): boolean` - Checks if a key exists
- `getOrPut(key: K, producer: () => V): V` - Gets the existing value, or stores and returns the value produced by `producer`
- `evict(): boolean` - Manually removes the LRU item
- `clear(): void` - Removes all items and releases the backing storage; statistics are kept

### Batch Operations

- `putAll(entries: Iterable<readonly [K, V]>): void` - Adds multiple entries
- `getAll(keys: Iterable<K>): Map<K, V>` - Gets multiple values
- `deleteAll(keys: Iterable<K>): number` - Removes multiple keys

### Statistics

- `getStats(): CacheStats` - Returns cache statistics, where the exported type is `type CacheStats = { hits: number, misses: number, hitRate: number }`
- `resetStats(): void` - Resets statistics counters

### Iteration

All iteration methods work on a snapshot taken when they are called, in LRU to MRU order.

- `keys(): IteratorObject<K, BuiltinIteratorReturn, unknown>` - Returns an iterator over keys
- `values(): IteratorObject<V, BuiltinIteratorReturn, unknown>` - Returns an iterator over values
- `entries(): IteratorObject<[K, V], BuiltinIteratorReturn, unknown>` - Returns an iterator over entries
- `forEach(callback: (value: V, key: K, cache: EvictingCache<K, V>) => void, thisArg?: unknown): void` - Executes callback for each entry
- `[Symbol.iterator](): IteratorObject<[K, V], BuiltinIteratorReturn, unknown>` - Makes the cache iterable (same as `entries()`)

### Properties

- `capacity: number` - Maximum number of items (read-only)
- `size: number` - Current number of items (read-only)

## Performance

| Operation | Complexity | Updates LRU |
|-----------|------------|-------------|
| `get(key)` | O(1) | ✅ Yes |
| `peek(key)` | O(1) | ❌ No |
| `put(key, value)` | O(1) | ✅ Yes |
| `getOrPut(key, producer)` | O(1) + producer | ✅ Yes |
| `delete(key)` | O(1) | ❌ N/A |
| `evict()` | O(1) | ❌ N/A |
| `has(key)` | O(1) | ❌ No |
| `clear()` | O(n) | ❌ N/A |
| `keys()` / `values()` / `entries()` / `forEach()` / `for...of` | O(n) to take the snapshot | ❌ No |
| `putAll()` / `getAll()` / `deleteAll()` | O(k) for k items | ✅ `putAll` / `getAll` |

**Memory:** O(n) where n is the number of entries. Storage is allocated lazily and doubles as needed up to the capacity, so a large capacity costs nothing until it is used. Slots freed by `delete()` and `evict()` are reused (storage does not shrink), and `clear()` releases the storage. Removed keys and values are dereferenced immediately, so they can be garbage collected.

## TypeScript Support

Full TypeScript support with generic types:

```typescript
// Strongly typed cache
const userCache = new EvictingCache<number, User>(100);
const configCache = new EvictingCache<string, Config>(50);

// Works with any key/value types (keys are compared by reference, like Map keys)
const complexCache = new EvictingCache<{ id: number; tenant: string }, Data>(25);

// Types can be inferred from initial entries
const inferred = new EvictingCache(10, [['a', 1]]); // EvictingCache<string, number>
```

The type declarations use `IteratorObject` and `BuiltinIteratorReturn`, which require TypeScript 5.6 or later.

## Compatibility

Compatible with all modern browsers and Node.js environments that support ES2022+ features (such as `#private` class fields):
- Chrome/Edge: ✅ Latest
- Firefox: ✅ Latest
- Safari: ✅ 15+
- Node.js: ✅ 22+

## Migrating from v3 to v4

### Breaking changes

- **`get()` and `peek()` return `undefined` for a missing key instead of `null`.** Their return type is now `V | undefined`, matching `Map.prototype.get`. Replace `=== null` checks with `=== undefined`, or use `has()` when you store `undefined` values. Stored `null` values are still returned as `null`, so they are no longer confused with a miss.
- **Iteration uses a snapshot.** `keys()`, `values()`, `entries()`, `[Symbol.iterator]()` and `forEach()` now iterate over a snapshot taken when they are called instead of a live `Map` iterator. Changes made during iteration no longer affect it: entries added during iteration are not visited, and entries changed or removed during iteration are still visited with their snapshot values. Loops that modify the cache while iterating (for example `for (const key of cache.keys()) cache.get(key)`, `cache.getAll(cache.keys())` or `cache.putAll(cache.entries())`) used to never terminate and now do. Taking a snapshot is O(n).
- **Stricter capacity validation.** A non-number capacity (for example `'5'` or `null`) now throws `TypeError('capacity must be a number')` instead of a `RangeError`. The integer check now runs before the range check, so non-integer values below 1 (such as `0.5`, `-1.5` or `-Infinity`) throw `RangeError('capacity must be an integer')` instead of `RangeError('capacity must be greater than 0')`.
- **Node.js 22 or later is required** (previously 20.16).
- **TypeScript 5.6 or later is required for the type declarations**, which use `IteratorObject` and `BuiltinIteratorReturn`.

### New features

- The constructor accepts initial entries: `new EvictingCache(10, [['a', 1]])` infers `EvictingCache<string, number>`.
- `put()` returns the cache, so calls can be chained: `cache.put('a', 1).put('b', 2)`.
- `putAll()` (and the constructor) accept readonly tuples, such as arrays declared `as const`.
- The `CacheStats` type is exported: `import type { CacheStats } from 'evicting-cache'`.
- `keys()`, `values()`, `entries()` and `[Symbol.iterator]()` return built-in iterator objects (`IteratorObject<T, BuiltinIteratorReturn, unknown>` instead of `IterableIterator<T>`), so iterator helpers such as `.map()`, `.filter()` and `.toArray()` are typed when your `lib` includes ES2025.
- New internals: an index-linked list replaces `Map` re-insertion, making hits allocation-free and eviction O(1) without iterating the `Map`. Storage grows lazily up to the capacity.

## License

ISC License - See [LICENSE](LICENSE) file for details

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

Use Conventional Commits. Features trigger minor releases; fixes, performance improvements, and reverts trigger patch releases; breaking conventional commits trigger major releases. Other commits, including refactors, are included in the changelog but do not independently trigger a release. See the [release process](docs/release-process.md) for validation and automated git-cliff publishing details.

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for release history.
