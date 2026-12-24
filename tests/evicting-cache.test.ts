import { EvictingCache } from '../src/evicting-cache';
import type { CacheStats } from '../src/evicting-cache';
import { describe, test, expect, expectTypeOf, beforeEach, vi } from 'vitest';

/**
 * Creates a deterministic pseudo-random number generator (mulberry32).
 * @param seed The seed.
 * @returns A function that returns numbers in the range [0, 1).
 */
function createRandom(seed: number): () => number {
	let state = seed >>> 0;

	return () => {
		state = (state + 0x6D2B79F5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);

		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/**
 * Yields the items of an iterable, but throws instead of hanging when it yields more items than allowed.
 * @template T The type of the items.
 * @param iterable The iterable to guard.
 * @param limit The maximum number of items allowed.
 * @yields {T} The items of the iterable.
 */
function* guard<T>(iterable: Iterable<T>, limit: number = 100): Generator<T, void, undefined> {
	let count = 0;

	for (const item of iterable) {
		if (++count > limit) { throw new Error(`iteration did not terminate after ${limit} items`) }

		yield item;
	}
}

/**
 * A straightforward Map-based LRU cache used as the oracle for the differential test.
 * Map insertion order is the LRU order: the first key is the least recently used.
 * @template K The type of the keys.
 * @template V The type of the values.
 */
class ReferenceLru<K, V> {
	readonly entries = new Map<K, V>();
	readonly capacity: number;
	hits = 0;
	misses = 0;

	/**
	 * Creates a reference cache.
	 * @param capacity The maximum number of entries.
	 */
	constructor(capacity: number) {
		this.capacity = capacity;
	}

	/**
	 * Reads a value, marks it as the most recently used and counts a hit or a miss.
	 * @param key The key to read.
	 * @returns The value, or undefined when the key is missing.
	 */
	get(key: K): V | undefined {
		if (!this.entries.has(key)) {
			this.misses++;

			return undefined;
		}

		const value = this.entries.get(key) as V;
		this.entries.delete(key);
		this.entries.set(key, value);
		this.hits++;

		return value;
	}

	/**
	 * Adds or updates a value as the most recently used, evicting the least recently used when full.
	 * @param key The key to write.
	 * @param value The value to write.
	 */
	put(key: K, value: V): void {
		if (!this.entries.delete(key) && this.entries.size === this.capacity) { this.evict() }

		this.entries.set(key, value);
	}

	/**
	 * Removes the least recently used entry.
	 * @returns True if an entry was removed.
	 */
	evict(): boolean {
		const oldest = this.entries.keys().next();

		return oldest.done ? false : this.entries.delete(oldest.value);
	}

	/**
	 * Returns the cached value, or stores and returns the produced value.
	 * @param key The key to read.
	 * @param producer Produces the value on a miss.
	 * @returns The cached or produced value.
	 */
	getOrPut(key: K, producer: () => V): V {
		if (this.entries.has(key)) { return this.get(key) as V }

		this.misses++;
		const value = producer();
		this.put(key, value);

		return value;
	}
}

describe('EvictingCache', () => {
	test('constructor', () => {
		const cache = new EvictingCache<string, number>();
		expect(cache.capacity).toBe(100);
		expect(cache.size).toBe(0);
		expect(Object.prototype.toString.call(cache)).toBe('[object EvictingCache]');
	});

	test('constructor with capacity', () => {
		const cache = new EvictingCache<string, number>(3);
		expect(cache.capacity).toBe(3);
		expect(cache.size).toBe(0);
		expect(Object.prototype.toString.call(cache)).toBe('[object EvictingCache]');
	});

	test.each<[unknown, ErrorConstructor, string]>([
		[ -1, RangeError, 'capacity must be greater than 0' ],
		[ 0, RangeError, 'capacity must be greater than 0' ],
		[ -Infinity, RangeError, 'capacity must be an integer' ],
		[ -1.5, RangeError, 'capacity must be an integer' ],
		[ 0.5, RangeError, 'capacity must be an integer' ],
		[ 1.5, RangeError, 'capacity must be an integer' ],
		[ NaN, RangeError, 'capacity must be an integer' ],
		[ Infinity, RangeError, 'capacity must be an integer' ],
		[ '5', TypeError, 'capacity must be a number' ],
		[ null, TypeError, 'capacity must be a number' ],
		[ 5n, TypeError, 'capacity must be a number' ]
	])('constructor with invalid capacity %s', (capacity, ErrorType, message) => {
		const create = (): EvictingCache<string, number> => new EvictingCache<string, number>(capacity as number);

		expect(create).toThrow(ErrorType);
		expect(create).toThrow(message);
	});

	test('constructor uses the default capacity for undefined', () => {
		expect(new EvictingCache<string, number>(undefined).capacity).toBe(100);
	});

	test('put', () => {
		const cache = new EvictingCache<number, boolean>(3);
		cache.put(1, true);
		cache.put(2, false);
		cache.put(3, true);
		cache.put(4, false);
		expect(cache.size).toBe(3);
		expect(cache.has(1)).toBe(false);
		expect(cache.get(2)).toBe(false);
	});

	test('put returns the cache for chaining', () => {
		const cache = new EvictingCache<string, number>(2);

		expect(cache.put('a', 1).put('b', 2).put('c', 3)).toBe(cache);
		expect(cache.put('b', 20)).toBe(cache);
		expectTypeOf(cache.put).returns.toEqualTypeOf<EvictingCache<string, number>>();
		expect([...cache]).toEqual([['c', 3], ['b', 20]]);
	});

	test('get', () => {
		const cache = new EvictingCache<boolean, string>(3);
		cache.put(true, 'hello');
		cache.put(false, 'world');
		expect(cache.get(true)).toBe('hello');
		expect(cache.get(false)).toBe('world');
		expect(cache.get(true)).toBe('hello');
		expect(cache.size).toBe(2);
	});

	test('getOrPut', () => {
		const cache = new EvictingCache<{ id: number }, { name: string }>(3);
		const key1 = { id: 1 };
		const value1 = { name: 'one' };
		const key2 = { id: 2 };
		const value2 = { name: 'two' };
		const key3 = { id: 3 };
		const value3 = { name: 'three' };

		expect(cache.getOrPut(key1, () => value1)).toBe(value1);
		expect(cache.getOrPut(key2, () => value2)).toBe(value2);
		expect(cache.getOrPut(key3, () => value3)).toBe(value3);
		expect(cache.getOrPut(key1, () => ({ name: 'another one' }))).toBe(value1);
		expect(cache.size).toBe(3);
	});

	test('getOrPut marks the key as most recently used', () => {
		const cache = new EvictingCache<string, number>(3, [['a', 1], ['b', 2], ['c', 3]]);

		expect(cache.getOrPut('a', () => 100)).toBe(1);
		expect([...cache.keys()]).toEqual(['b', 'c', 'a']);

		expect(cache.getOrPut('d', () => 4)).toBe(4);
		expect([...cache.keys()]).toEqual(['c', 'a', 'd']);
	});

	test('evict', () => {
		const cache = new EvictingCache<Date, string>(3);
		const day1 = new Date('2025-01-01');
		const day2 = new Date('2025-01-02');
		const day3 = new Date('2025-01-03');
		cache.put(day1, 'a');
		cache.put(day2, 'b');
		cache.put(day3, 'c');
		expect(cache.evict()).toBe(true);
		expect(cache.has(day1)).toBe(false);
		expect(cache.evict()).toBe(true);
		expect(cache.has(day2)).toBe(false);
		expect(cache.evict()).toBe(true);
		expect(cache.size).toBe(0);
		expect(cache.evict()).toBe(false);
		expect(cache.size).toBe(0);
	});

	test('clear', () => {
		const cache = new EvictingCache<number[], number>(3);
		cache.put([1], 10);
		cache.put([2], 20);
		cache.put([3], 30);
		cache.clear();
		expect(cache.size).toBe(0);
		expect(cache.has([1])).toBe(false);
		expect([...cache]).toEqual([]);
	});

	test('capacity', () => {
		const cache = new EvictingCache<string, number>(3);
		expect(cache.capacity).toBe(3);
	});

	test('capacity 1', () => {
		const cache = new EvictingCache<string, number>(1);

		cache.put('a', 1);
		cache.put('b', 2);
		expect([...cache]).toEqual([['b', 2]]);
		expect(cache.get('a')).toBeUndefined();
		expect(cache.get('b')).toBe(2);

		cache.put('b', 3);
		expect([...cache]).toEqual([['b', 3]]);

		expect(cache.getOrPut('c', () => 4)).toBe(4);
		expect([...cache]).toEqual([['c', 4]]);

		expect(cache.delete('c')).toBe(true);
		expect(cache.size).toBe(0);
		expect(cache.evict()).toBe(false);

		cache.put('d', 5);
		expect(cache.peek('d')).toBe(5);
		expect(cache.evict()).toBe(true);
		expect(cache.size).toBe(0);

		cache.put('e', 6).put('f', 7);
		expect([...cache]).toEqual([['f', 7]]);
	});

	test('size', () => {
		const cache = new EvictingCache<Set<string>, { active: boolean }>(3);
		const set1 = new Set(['a']);
		const set2 = new Set(['b']);
		const set3 = new Set(['c']);
		const set4 = new Set(['d']);

		expect(cache.size).toBe(0);
		cache.put(set1, { active: true });
		expect(cache.size).toBe(1);
		cache.put(set2, { active: true });
		expect(cache.size).toBe(2);
		cache.put(set3, { active: false });
		expect(cache.size).toBe(3);
		cache.put(set4, { active: true });
		expect(cache.size).toBe(3);
		expect(cache.evict()).toBe(true);
		expect(cache.size).toBe(2);
		expect(cache.evict()).toBe(true);
		expect(cache.size).toBe(1);
		expect(cache.evict()).toBe(true);
		expect(cache.size).toBe(0);
		expect(cache.evict()).toBe(false);
		expect(cache.size).toBe(0);
	});

	test('Symbol.toStringTag', () => {
		const cache = new EvictingCache<string, number>(3);
		expect(cache[Symbol.toStringTag]).toBe('EvictingCache');
	});

	test('put with existing key', () => {
		const cache = new EvictingCache<Map<string, number>, string[]>(3);
		const map1 = new Map([['a', 1]]);
		const map2 = new Map([['b', 2]]);
		cache.put(map1, ['a']);
		cache.put(map1, ['b']);
		cache.put(map2, ['c']);
		expect(cache.get(map1)).toEqual(['b']);
		expect(cache.get(map2)).toEqual(['c']);
	});

	test('get with non-existent key', () => {
		const cache = new EvictingCache<unknown, unknown>(3);
		expect(cache.get('a')).toBeUndefined();
		expect(cache.get(null)).toBeUndefined();
		expect(cache.get(undefined)).toBeUndefined();
		expect(cache.peek('a')).toBeUndefined();
	});

	test('get supports undefined values and updates LRU order', () => {
		const cache = new EvictingCache<string, number | undefined>(2);
		cache.put('a', undefined);
		cache.put('b', 2);

		expect(cache.get('a')).toBeUndefined();
		expect(cache.getStats()).toEqual({ hits: 1, misses: 0, hitRate: 1 });

		cache.put('c', 3);
		expect([...cache.keys()]).toEqual(['a', 'c']);
	});

	test('evict with empty cache', () => {
		const cache = new EvictingCache<string, number>(3);
		expect(cache.evict()).toBe(false);
	});

	test('clear with empty cache', () => {
		const cache = new EvictingCache<string, number>(3);
		expect(cache.clear()).toBeUndefined();
	});

	test('peek does not affect LRU order', () => {
		const cache = new EvictingCache<bigint, string>(3);
		cache.put(1n, 'one');
		cache.put(2n, 'two');
		cache.put(3n, 'three'); // LRU order: 1n, 2n, 3n

		// Peek at the least recently used item. This should not change its position.
		expect(cache.peek(1n)).toBe('one');

		// Peek at an item that is not in the cache.
		expect(cache.peek(99n)).toBeUndefined();

		// Add a new item to trigger eviction.
		cache.put(4n, 'four');

		// 1n should have been evicted.
		expect(cache.has(1n)).toBe(false);
		expect(cache.has(2n)).toBe(true);
		expect(cache.has(3n)).toBe(true);
		expect(cache.has(4n)).toBe(true);
	});

	test('get affects LRU order', () => {
		const cache = new EvictingCache<string, { status: string }>(3);
		const val1 = { status: 'active' };
		const val2 = { status: 'inactive' };
		const val3 = { status: 'pending' };
		const val4 = { status: 'archived' };

		cache.put('a', val1);
		cache.put('b', val2);
		cache.put('c', val3); // LRU order: a, b, c

		// Get the least recently used item, which moves it to the end.
		expect(cache.get('a')).toBe(val1); // LRU order: b, c, a

		// Add a new item to trigger eviction.
		cache.put('d', val4);

		// 'b' should have been evicted.
		expect(cache.has('b')).toBe(false);
		expect(cache.has('a')).toBe(true);
		expect(cache.has('c')).toBe(true);
		expect(cache.has('d')).toBe(true);
	});

	test('get moves middle and tail entries to the most recently used position', () => {
		const cache = new EvictingCache<string, number>(4, [['a', 1], ['b', 2], ['c', 3], ['d', 4]]);

		cache.get('b');
		expect([...cache.keys()]).toEqual(['a', 'c', 'd', 'b']);
		cache.get('b');
		expect([...cache.keys()]).toEqual(['a', 'c', 'd', 'b']);
		cache.get('a');
		expect([...cache.keys()]).toEqual(['c', 'd', 'b', 'a']);
		cache.put('e', 5);
		expect([...cache.keys()]).toEqual(['d', 'b', 'a', 'e']);
	});

	test('object keys', () => {
		const cache = new EvictingCache<object, { value: string; timestamp: Date }>(3);
		const key1 = { id: 1 };
		const key2 = { id: 2 };
		const key3 = { id: 3 };
		const key4 = { id: 4 };

		const value1 = { value: 'one', timestamp: new Date() };
		const value2 = { value: 'two', timestamp: new Date() };
		const value3 = { value: 'three', timestamp: new Date() };
		const value4 = { value: 'four', timestamp: new Date() };

		cache.put(key1, value1);
		cache.put(key2, value2);
		cache.put(key3, value3);

		expect(cache.get(key1)).toBe(value1);
		expect(cache.get(key2)).toBe(value2);
		expect(cache.get(key3)).toBe(value3);
		expect(cache.size).toBe(3);

		cache.put(key4, value4);
		expect(cache.size).toBe(3);
		expect(cache.has(key1)).toBe(false); // key1 should be evicted
		expect(cache.get(key2)).toBe(value2);
		expect(cache.get(key3)).toBe(value3);
		expect(cache.get(key4)).toBe(value4);
	});

	test('array keys', () => {
		const cache = new EvictingCache<number[], { data: string }>(3);
		const key1 = [1];
		const key2 = [2];
		const key3 = [3];
		const key4 = [4];

		const value1 = { data: 'one' };
		const value2 = { data: 'two' };
		const value3 = { data: 'three' };
		const value4 = { data: 'four' };

		cache.put(key1, value1);
		cache.put(key2, value2);
		cache.put(key3, value3);

		expect(cache.get(key1)).toBe(value1);
		expect(cache.get(key2)).toBe(value2);
		expect(cache.get(key3)).toBe(value3);
		expect(cache.size).toBe(3);

		cache.put(key4, value4);
		expect(cache.size).toBe(3);
		expect(cache.has(key1)).toBe(false); // key1 should be evicted
		expect(cache.get(key2)).toBe(value2);
		expect(cache.get(key3)).toBe(value3);
		expect(cache.get(key4)).toBe(value4);
	});

	test('Map keys', () => {
		const cache = new EvictingCache<Map<string, number>, { valid: boolean }>(3);
		const key1 = new Map([['a', 1]]);
		const key2 = new Map([['b', 2]]);
		const key3 = new Map([['c', 3]]);
		const key4 = new Map([['d', 4]]);

		const value1 = { valid: true };
		const value2 = { valid: true };
		const value3 = { valid: false };
		const value4 = { valid: true };

		cache.put(key1, value1);
		cache.put(key2, value2);
		cache.put(key3, value3);

		expect(cache.get(key1)).toBe(value1);
		expect(cache.get(key2)).toBe(value2);
		expect(cache.get(key3)).toBe(value3);
		expect(cache.size).toBe(3);

		cache.put(key4, value4);
		expect(cache.size).toBe(3);
		expect(cache.has(key1)).toBe(false); // key1 should be evicted
		expect(cache.get(key2)).toBe(value2);
		expect(cache.get(key3)).toBe(value3);
		expect(cache.get(key4)).toBe(value4);
	});

	test('Set keys', () => {
		const cache = new EvictingCache<Set<number>, string>(3);
		const key1 = new Set([1]);
		const key2 = new Set([2]);
		const key3 = new Set([3]);
		const key4 = new Set([4]);

		cache.put(key1, 'one');
		cache.put(key2, 'two');
		cache.put(key3, 'three');

		expect(cache.get(key1)).toBe('one');
		expect(cache.get(key2)).toBe('two');
		expect(cache.get(key3)).toBe('three');
		expect(cache.size).toBe(3);

		cache.put(key4, 'four');
		expect(cache.size).toBe(3);
		expect(cache.has(key1)).toBe(false); // key1 should be evicted
		expect(cache.get(key2)).toBe('two');
		expect(cache.get(key3)).toBe('three');
		expect(cache.get(key4)).toBe('four');
	});

	test('Symbol keys', () => {
		const cache = new EvictingCache<symbol, string[]>(3);
		const key1 = Symbol('key1');
		const key2 = Symbol('key2');
		const key3 = Symbol('key3');
		const key4 = Symbol('key4');
		const value1 = ['v1'];
		const value2 = ['v2'];
		const value3 = ['v3'];
		const value4 = ['v4'];

		cache.put(key1, value1);
		cache.put(key2, value2);
		cache.put(key3, value3);

		expect(cache.get(key1)).toBe(value1);
		expect(cache.get(key2)).toBe(value2);
		expect(cache.get(key3)).toBe(value3);
		expect(cache.size).toBe(3);

		cache.put(key4, value4);
		expect(cache.size).toBe(3);
		expect(cache.has(key1)).toBe(false); // key1 should be evicted
		expect(cache.get(key2)).toBe(value2);
		expect(cache.get(key3)).toBe(value3);
		expect(cache.get(key4)).toBe(value4);
	});

	test('Date keys', () => {
		const cache = new EvictingCache<Date, { event: string; year: number }>(3);
		const key1 = new Date('2025-07-27T00:00:00.000Z');
		const key2 = new Date('2025-07-28T00:00:00.000Z');
		const key3 = new Date('2025-07-29T00:00:00.000Z');
		const key4 = new Date('2025-07-30T00:00:00.000Z');

		const value1 = { event: 'Conference Day 1', year: 2025 };
		const value2 = { event: 'Conference Day 2', year: 2025 };
		const value3 = { event: 'Workshop Day 1', year: 2025 };
		const value4 = { event: 'Workshop Day 2', year: 2025 };

		cache.put(key1, value1);
		cache.put(key2, value2);
		cache.put(key3, value3);

		expect(cache.get(key1)).toBe(value1);
		expect(cache.get(key2)).toBe(value2);
		expect(cache.get(key3)).toBe(value3);
		expect(cache.size).toBe(3);

		cache.put(key4, value4);
		expect(cache.size).toBe(3);
		expect(cache.has(key1)).toBe(false); // key1 should be evicted
		expect(cache.get(key2)).toBe(value2);
		expect(cache.get(key3)).toBe(value3);
		expect(cache.get(key4)).toBe(value4);
	});

	describe('constructor entries', () => {
		test('infers key and value types from the entries', () => {
			const cache = new EvictingCache(10, [['a', 1], ['b', 2]]);

			expectTypeOf(cache).toEqualTypeOf<EvictingCache<string, number>>();
			expect(cache.capacity).toBe(10);
			expect([...cache]).toEqual([['a', 1], ['b', 2]]);
		});

		test('evicts entries beyond the capacity', () => {
			const cache = new EvictingCache(2, [['a', 1], ['b', 2], ['c', 3]]);

			expect(cache.size).toBe(2);
			expect([...cache]).toEqual([['b', 2], ['c', 3]]);
		});

		test('applies duplicate keys with put semantics', () => {
			const cache = new EvictingCache(3, [['a', 1], ['b', 2], ['a', 3]]);

			expect([...cache]).toEqual([['b', 2], ['a', 3]]);
		});

		test('accepts a Map and readonly tuples', () => {
			const fromMap = new EvictingCache(5, new Map([['x', 1], ['y', 2]]));
			const fromTuples = new EvictingCache<string, number>(5, [['x', 1], ['y', 2]] as const);

			expect([...fromMap]).toEqual([['x', 1], ['y', 2]]);
			expect([...fromTuples]).toEqual([['x', 1], ['y', 2]]);
		});

		test('does not count hits or misses', () => {
			const cache = new EvictingCache(3, [['a', 1], ['a', 2]]);

			expect(cache.getStats()).toEqual({ hits: 0, misses: 0, hitRate: 0 });
		});
	});

	describe('slot reuse', () => {
		test('after delete', () => {
			const cache = new EvictingCache<string, number>(3, [['a', 1], ['b', 2], ['c', 3]]);

			cache.delete('b');
			cache.put('d', 4);
			expect([...cache]).toEqual([['a', 1], ['c', 3], ['d', 4]]);
			expect(cache.peek('b')).toBeUndefined();

			cache.put('b', 5);
			expect([...cache]).toEqual([['c', 3], ['d', 4], ['b', 5]]);
			expect(cache.has('a')).toBe(false);
		});

		test('after deleting the head, a middle entry and the tail', () => {
			const cache = new EvictingCache<string, number>(5, [['a', 1], ['b', 2], ['c', 3], ['d', 4], ['e', 5]]);

			cache.deleteAll(['c', 'a', 'e']);
			expect([...cache]).toEqual([['b', 2], ['d', 4]]);

			cache.get('b');
			cache.put('f', 6).put('g', 7).put('h', 8);
			expect([...cache.keys()]).toEqual(['d', 'b', 'f', 'g', 'h']);

			cache.put('i', 9);
			expect([...cache]).toEqual([['b', 2], ['f', 6], ['g', 7], ['h', 8], ['i', 9]]);
			expect(cache.get('a')).toBeUndefined();
			expect(cache.get('c')).toBeUndefined();
			expect(cache.get('e')).toBeUndefined();
		});

		test('after evict', () => {
			const cache = new EvictingCache<string, number>(3, [['a', 1], ['b', 2], ['c', 3]]);

			cache.evict();
			cache.put('d', 4);
			expect([...cache]).toEqual([['b', 2], ['c', 3], ['d', 4]]);

			cache.evict();
			cache.evict();
			cache.put('e', 5);
			expect([...cache]).toEqual([['d', 4], ['e', 5]]);
			expect(cache.peek('a')).toBeUndefined();
			expect(cache.peek('b')).toBeUndefined();
			expect(cache.peek('c')).toBeUndefined();
		});

		test('after clear', () => {
			const cache = new EvictingCache<string, number>(3, [['a', 1], ['b', 2], ['c', 3]]);

			cache.clear();
			cache.put('x', 10).put('y', 20);
			expect([...cache]).toEqual([['x', 10], ['y', 20]]);
			expect(cache.get('a')).toBeUndefined();

			cache.put('z', 30).put('w', 40);
			expect([...cache]).toEqual([['y', 20], ['z', 30], ['w', 40]]);
		});

		test('after emptying the cache by delete and evict', () => {
			const cache = new EvictingCache<string, number>(3, [['a', 1], ['b', 2]]);

			cache.delete('b');
			cache.evict();
			expect(cache.size).toBe(0);

			cache.put('c', 3).put('d', 4);
			expect([...cache]).toEqual([['c', 3], ['d', 4]]);
		});

		test('while storage grows beyond its initial size', () => {
			const capacity = 1000;
			const cache = new EvictingCache<number, string>(capacity);

			for (let i = 0; i < capacity; i++) { cache.put(i, `v${i}`) }

			for (let i = 0; i < capacity; i += 2) { cache.get(i) }

			const odd = Array.from({ length: capacity / 2 }, (_, i) => i * 2 + 1);
			const even = Array.from({ length: capacity / 2 }, (_, i) => i * 2);
			expect([...cache.keys()]).toEqual([...odd, ...even]);

			cache.put(capacity, 'new');
			expect(cache.has(1)).toBe(false);
			expect(cache.size).toBe(capacity);
			expect(cache.peek(capacity)).toBe('new');

			expect(cache.deleteAll(cache.keys())).toBe(capacity);
			expect(cache.size).toBe(0);

			cache.put(-1, 'again');
			expect([...cache]).toEqual([[-1, 'again']]);
		});
	});

	describe('stored undefined and null values', () => {
		test('get, peek and has distinguish a stored undefined from a missing key', () => {
			const cache = new EvictingCache<string, number | undefined>(3);
			cache.put('a', undefined);

			expect(cache.get('a')).toBeUndefined();
			expect(cache.peek('a')).toBeUndefined();
			expect(cache.has('a')).toBe(true);
			expect(cache.has('b')).toBe(false);
			expect(cache.getStats()).toEqual({ hits: 1, misses: 0, hitRate: 1 });

			cache.get('b');
			expect(cache.getStats()).toEqual({ hits: 1, misses: 1, hitRate: 0.5 });
		});

		test('null values are returned as null', () => {
			const cache = new EvictingCache<string, number | null>(3);
			cache.put('a', null);

			expect(cache.get('a')).toBeNull();
			expect(cache.peek('a')).toBeNull();
			expect(cache.get('b')).toBeUndefined();
		});

		test('getOrPut does not call the producer for a stored undefined', () => {
			const cache = new EvictingCache<string, number | undefined>(3);
			const producer = vi.fn(() => 1);
			cache.put('a', undefined);

			expect(cache.getOrPut('a', producer)).toBeUndefined();
			expect(producer).not.toHaveBeenCalled();
		});

		test('iteration includes undefined and null values', () => {
			const cache = new EvictingCache<string, number | null | undefined>(3, [['a', undefined], ['b', null], ['c', 0]]);

			expect([...cache.values()]).toEqual([undefined, null, 0]);
			expect([...cache.entries()]).toStrictEqual([['a', undefined], ['b', null], ['c', 0]]);
		});

		test('undefined values survive eviction of their neighbours', () => {
			const cache = new EvictingCache<string, number | undefined>(2, [['a', undefined], ['b', undefined]]);

			cache.get('a');
			cache.put('c', 3);
			expect([...cache.entries()]).toStrictEqual([['a', undefined], ['c', 3]]);
		});
	});

	describe('iterators', () => {
		let cache: EvictingCache<number, { text: string }>;
		beforeEach(() => {
			cache = new EvictingCache<number, { text: string }>(3);
			cache.put(1, { text: 'a' });
			cache.put(2, { text: 'b' });
			cache.put(3, { text: 'c' });
		});

		test('keys', () => {
			const keys = [...cache.keys()];
			expect(keys).toEqual([1, 2, 3]);
		});

		test('values', () => {
			const values = [...cache.values()];
			expect(values).toEqual([{ text: 'a' }, { text: 'b' }, { text: 'c' }]);
		});

		test('entries', () => {
			const entries = [...cache.entries()];
			expect(entries).toEqual([[1, { text: 'a' }], [2, { text: 'b' }], [3, { text: 'c' }]]);
		});

		test('[Symbol.iterator]', () => {
			const entries = [...cache];
			expect(entries).toEqual([[1, { text: 'a' }], [2, { text: 'b' }], [3, { text: 'c' }]]);
		});

		test('iterators with get calls to change order', () => {
			cache.get(1);
			const keys = [...cache.keys()];
			expect(keys).toEqual([2, 3, 1]);
			const values = [...cache.values()];
			expect(values).toEqual([{ text: 'b' }, { text: 'c' }, { text: 'a' }]);
			const entries = [...cache.entries()];
			expect(entries).toEqual([[2, { text: 'b' }], [3, { text: 'c' }], [1, { text: 'a' }]]);
		});

		test('empty cache', () => {
			const empty = new EvictingCache<string, number>(3);

			expect([...empty.keys()]).toEqual([]);
			expect([...empty.values()]).toEqual([]);
			expect([...empty]).toEqual([]);
		});

		test('return built-in iterator objects', () => {
			const keys = cache.keys();

			expectTypeOf(keys).toEqualTypeOf<IteratorObject<number, BuiltinIteratorReturn, unknown>>();
			expectTypeOf(cache.values()).toEqualTypeOf<IteratorObject<{ text: string }, BuiltinIteratorReturn, unknown>>();
			expectTypeOf(cache.entries()).toEqualTypeOf<IteratorObject<[number, { text: string }], BuiltinIteratorReturn, unknown>>();
			expectTypeOf(cache[Symbol.iterator]()).toEqualTypeOf<IteratorObject<[number, { text: string }], BuiltinIteratorReturn, unknown>>();
			expect(keys[Symbol.iterator]()).toBe(keys);
			// Iterator helpers are inherited from Iterator.prototype at runtime.
			expect('map' in keys).toBe(true);
			expect('toArray' in keys).toBe(true);
		});

		test('do not affect LRU order or stats', () => {
			[...cache.keys()].forEach(() => undefined);
			[...cache.values()].forEach(() => undefined);
			[...cache].forEach(() => undefined);
			cache.forEach(() => undefined);

			cache.put(4, { text: 'd' });
			expect([...cache.keys()]).toEqual([2, 3, 4]);
			expect(cache.getStats()).toEqual({ hits: 0, misses: 0, hitRate: 0 });
		});
	});

	describe('snapshot iteration', () => {
		let cache: EvictingCache<string, number>;
		beforeEach(() => {
			cache = new EvictingCache<string, number>(3, [['a', 1], ['b', 2], ['c', 3]]);
		});

		test('keys() reflects the cache when it was called', () => {
			const keys = cache.keys();

			cache.put('d', 4);
			cache.delete('b');
			expect([...keys]).toEqual(['a', 'b', 'c']);
			expect([...cache.keys()]).toEqual(['c', 'd']);
		});

		test('values() reflects the cache when it was called', () => {
			const values = cache.values();

			cache.put('a', 100);
			cache.clear();
			expect([...values]).toEqual([1, 2, 3]);
		});

		test('entries() and [Symbol.iterator]() reflect the cache when they were called', () => {
			const entries = cache.entries();
			const iterator = cache[Symbol.iterator]();

			cache.get('a');
			cache.put('b', 20);
			cache.evict();
			expect([...entries]).toEqual([['a', 1], ['b', 2], ['c', 3]]);
			expect([...iterator]).toEqual([['a', 1], ['b', 2], ['c', 3]]);
			expect([...cache]).toEqual([['a', 1], ['b', 20]]);
		});

		test('a partially consumed iterator is unaffected by mutations', () => {
			const keys = cache.keys();

			expect(keys.next()).toEqual({ value: 'a', done: false });
			cache.clear();
			cache.put('x', 0);
			expect([...keys]).toEqual(['b', 'c']);
		});
	});

	describe('mutation during iteration', () => {
		let cache: EvictingCache<string, number>;
		beforeEach(() => {
			cache = new EvictingCache<string, number>(3, [['a', 1], ['b', 2], ['c', 3]]);
		});

		test('get inside for...of keys() terminates and keeps the order', () => {
			const visited: string[] = [];

			for (const key of guard(cache.keys())) {
				visited.push(key);
				cache.get(key);
			}

			expect(visited).toEqual(['a', 'b', 'c']);
			expect([...cache.keys()]).toEqual(['a', 'b', 'c']);
			expect(cache.getStats().hits).toBe(3);
		});

		test('getAll(keys()) terminates', () => {
			const result = cache.getAll(guard(cache.keys()));

			expect([...result]).toEqual([['a', 1], ['b', 2], ['c', 3]]);
			expect([...cache.keys()]).toEqual(['a', 'b', 'c']);
		});

		test('putAll(entries()) terminates', () => {
			cache.putAll(guard(cache.entries()));

			expect([...cache]).toEqual([['a', 1], ['b', 2], ['c', 3]]);
		});

		test('put inside for...of the cache terminates and visits snapshot values', () => {
			const visited: [string, number][] = [];

			for (const [ key, value ] of guard(cache)) {
				visited.push([key, value]);
				cache.put(key, value * 10);
			}

			expect(visited).toEqual([['a', 1], ['b', 2], ['c', 3]]);
			expect([...cache]).toEqual([['a', 10], ['b', 20], ['c', 30]]);
		});

		test('adding keys inside for...of values() visits only the snapshot', () => {
			const visited: number[] = [];

			for (const value of guard(cache.values())) {
				visited.push(value);
				cache.put(`new${value}`, value);
			}

			expect(visited).toEqual([1, 2, 3]);
			expect([...cache.keys()]).toEqual(['new1', 'new2', 'new3']);
		});

		test('delete inside for...of keys() visits every key', () => {
			const visited: string[] = [];

			for (const key of guard(cache.keys())) {
				visited.push(key);
				cache.delete(key);
			}

			expect(visited).toEqual(['a', 'b', 'c']);
			expect(cache.size).toBe(0);
		});

		test('forEach with get terminates', () => {
			const visited: string[] = [];

			cache.forEach((_value, key, c) => {
				if (visited.push(key) > 100) { throw new Error('forEach did not terminate') }

				c.get(key);
			});

			expect(visited).toEqual(['a', 'b', 'c']);
			expect([...cache.keys()]).toEqual(['a', 'b', 'c']);
		});

		test('forEach with put terminates', () => {
			const visited: string[] = [];

			cache.forEach((value, key, c) => {
				if (visited.push(key) > 100) { throw new Error('forEach did not terminate') }

				c.put(key, value + 1);
			});

			expect(visited).toEqual(['a', 'b', 'c']);
			expect([...cache]).toEqual([['a', 2], ['b', 3], ['c', 4]]);
		});

		test('forEach visits removed entries with their snapshot values', () => {
			const visited: [string, number][] = [];

			cache.forEach((value, key, c) => {
				visited.push([key, value]);
				c.clear();
			});

			expect(visited).toEqual([['a', 1], ['b', 2], ['c', 3]]);
			expect(cache.size).toBe(0);
		});
	});

	describe('delete', () => {
		test('removes existing key', () => {
			const cache = new EvictingCache<string, number>(3);
			cache.put('a', 1);
			expect(cache.delete('a')).toBe(true);
			expect(cache.has('a')).toBe(false);
			expect(cache.size).toBe(0);
		});

		test('returns false for non-existent key', () => {
			const cache = new EvictingCache<string, number>(3);
			expect(cache.delete('a')).toBe(false);
		});

		test('works with object keys', () => {
			const cache = new EvictingCache<{ id: number }, string>(3);
			const key1 = { id: 1 };
			const key2 = { id: 2 };
			cache.put(key1, 'one');
			cache.put(key2, 'two');
			expect(cache.delete(key1)).toBe(true);
			expect(cache.has(key1)).toBe(false);
			expect(cache.has(key2)).toBe(true);
			expect(cache.size).toBe(1);
		});
	});

	describe('forEach', () => {
		test('iterates over all entries', () => {
			const cache = new EvictingCache<string, number>(3);
			cache.put('a', 1);
			cache.put('b', 2);
			cache.put('c', 3);

			const entries: [string, number][] = [];
			cache.forEach((value, key) => {
				entries.push([key, value]);
			});

			expect(entries).toEqual([['a', 1], ['b', 2], ['c', 3]]);
		});

		test('passes cache instance as third argument', () => {
			const cache = new EvictingCache<string, string>(2);
			cache.put('x', 'hello');

			let passedCache: EvictingCache<string, string> | undefined;
			cache.forEach((_value, _key, c) => {
				passedCache = c;
			});

			expect(passedCache).toBe(cache);
		});

		test('respects thisArg', () => {
			const cache = new EvictingCache<number, string>(2);
			cache.put(1, 'one');
			cache.put(2, 'two');

			const context = { count: 0 };
			cache.forEach(function(this: { count: number }) {
				this.count++;
			}, context);

			expect(context.count).toBe(2);
		});

		test('works with empty cache', () => {
			const cache = new EvictingCache<string, number>(3);
			const entries: [string, number][] = [];
			cache.forEach((value, key) => {
				entries.push([key, value]);
			});
			expect(entries).toEqual([]);
		});
	});

	describe('batch operations', () => {
		describe('putAll', () => {
			test('adds multiple entries', () => {
				const cache = new EvictingCache<string, number>(3);
				cache.putAll([['a', 1], ['b', 2], ['c', 3]]);
				expect(cache.size).toBe(3);
				expect(cache.get('a')).toBe(1);
				expect(cache.get('b')).toBe(2);
				expect(cache.get('c')).toBe(3);
			});

			test('triggers eviction when capacity exceeded', () => {
				const cache = new EvictingCache<string, number>(2);
				cache.putAll([['a', 1], ['b', 2], ['c', 3]]);
				expect(cache.size).toBe(2);
				expect(cache.has('a')).toBe(false);
				expect(cache.get('b')).toBe(2);
				expect(cache.get('c')).toBe(3);
			});

			test('works with empty iterable', () => {
				const cache = new EvictingCache<string, number>(3);
				cache.putAll([]);
				expect(cache.size).toBe(0);
			});

			test('updates existing keys', () => {
				const cache = new EvictingCache<string, number>(3);
				cache.put('a', 1);
				cache.putAll([['a', 10], ['b', 2]]);
				expect(cache.get('a')).toBe(10);
				expect(cache.size).toBe(2);
			});

			test('works with Map as input', () => {
				const cache = new EvictingCache<string, number>(3);
				const map = new Map([['x', 100], ['y', 200]]);
				cache.putAll(map);
				expect(cache.get('x')).toBe(100);
				expect(cache.get('y')).toBe(200);
			});

			test('accepts readonly (as const) tuples', () => {
				const cache = new EvictingCache<string, number>(3);
				const entries = [['a', 1], ['b', 2]] as const;

				cache.putAll(entries);
				expect([...cache]).toEqual([['a', 1], ['b', 2]]);
			});
		});

		describe('getAll', () => {
			test('retrieves multiple values', () => {
				const cache = new EvictingCache<string, number>(3);
				cache.put('a', 1);
				cache.put('b', 2);
				const result = cache.getAll(['a', 'b', 'c']);
				expect(result.size).toBe(2);
				expect(result.get('a')).toBe(1);
				expect(result.get('b')).toBe(2);
				expect(result.has('c')).toBe(false);
			});

			test('updates LRU order for retrieved keys', () => {
				const cache = new EvictingCache<string, number>(3);
				cache.put('a', 1);
				cache.put('b', 2);
				cache.put('c', 3);
				cache.getAll(['a']); // Move 'a' to end
				cache.put('d', 4); // Should evict 'b'
				expect(cache.has('a')).toBe(true);
				expect(cache.has('b')).toBe(false);
				expect(cache.has('c')).toBe(true);
				expect(cache.has('d')).toBe(true);
			});

			test('works with empty iterable', () => {
				const cache = new EvictingCache<string, number>(3);
				cache.put('a', 1);
				const result = cache.getAll([]);
				expect(result.size).toBe(0);
			});

			test('works with Set as input', () => {
				const cache = new EvictingCache<string, number>(3);
				cache.put('a', 1);
				cache.put('b', 2);
				const keys = new Set(['a', 'b', 'c']);
				const result = cache.getAll(keys);
				expect(result.size).toBe(2);
			});

			test('preserves undefined values', () => {
				const cache = new EvictingCache<string, number | undefined>(3);
				cache.put('a', undefined);
				cache.put('b', 2);

				const result = cache.getAll(['a', 'c']);

				expect(result.size).toBe(1);
				expect(result.has('a')).toBe(true);
				expect(result.get('a')).toBeUndefined();
				expect(result.has('c')).toBe(false);
				expect(cache.getStats()).toEqual({ hits: 1, misses: 1, hitRate: 0.5 });
			});
		});

		describe('deleteAll', () => {
			test('removes multiple keys', () => {
				const cache = new EvictingCache<string, number>(3);
				cache.put('a', 1);
				cache.put('b', 2);
				cache.put('c', 3);
				const count = cache.deleteAll(['a', 'c', 'd']);
				expect(count).toBe(2);
				expect(cache.size).toBe(1);
				expect(cache.has('b')).toBe(true);
			});

			test('returns 0 for empty iterable', () => {
				const cache = new EvictingCache<string, number>(3);
				cache.put('a', 1);
				const count = cache.deleteAll([]);
				expect(count).toBe(0);
				expect(cache.size).toBe(1);
			});

			test('returns 0 when no keys exist', () => {
				const cache = new EvictingCache<string, number>(3);
				const count = cache.deleteAll(['x', 'y', 'z']);
				expect(count).toBe(0);
			});

			test('works with object keys', () => {
				const cache = new EvictingCache<{ id: number }, string>(3);
				const key1 = { id: 1 };
				const key2 = { id: 2 };
				const key3 = { id: 3 };
				cache.put(key1, 'one');
				cache.put(key2, 'two');
				cache.put(key3, 'three');
				const count = cache.deleteAll([key1, key3]);
				expect(count).toBe(2);
				expect(cache.size).toBe(1);
				expect(cache.has(key2)).toBe(true);
			});
		});
	});

	describe('statistics', () => {
		test('tracks hits and misses', () => {
			const cache = new EvictingCache<string, number>(2);
			cache.put('a', 1);
			cache.get('a'); // hit
			cache.get('b'); // miss
			cache.get('a'); // hit

			const stats = cache.getStats();
			expect(stats.hits).toBe(2);
			expect(stats.misses).toBe(1);
			expect(stats.hitRate).toBeCloseTo(0.667, 3);
		});

		test('getStats returns the exported CacheStats type', () => {
			const cache = new EvictingCache<string, number>(2);
			const stats: CacheStats = cache.getStats();

			expectTypeOf(cache.getStats()).toEqualTypeOf<CacheStats>();
			expect(stats).toEqual({ hits: 0, misses: 0, hitRate: 0 });
		});

		test('hitRate is 0 when no gets', () => {
			const cache = new EvictingCache<string, number>(2);
			const stats = cache.getStats();
			expect(stats.hits).toBe(0);
			expect(stats.misses).toBe(0);
			expect(stats.hitRate).toBe(0);
		});

		test('hitRate is 1.0 for all hits', () => {
			const cache = new EvictingCache<string, number>(2);
			cache.put('a', 1);
			cache.get('a');
			cache.get('a');
			const stats = cache.getStats();
			expect(stats.hits).toBe(2);
			expect(stats.misses).toBe(0);
			expect(stats.hitRate).toBe(1.0);
		});

		test('hitRate is 0.0 for all misses', () => {
			const cache = new EvictingCache<string, number>(2);
			cache.get('a');
			cache.get('b');
			const stats = cache.getStats();
			expect(stats.hits).toBe(0);
			expect(stats.misses).toBe(2);
			expect(stats.hitRate).toBe(0);
		});

		test('resetStats clears counters', () => {
			const cache = new EvictingCache<string, number>(2);
			cache.put('a', 1);
			cache.get('a'); // hit
			cache.get('b'); // miss
			cache.resetStats();

			const stats = cache.getStats();
			expect(stats.hits).toBe(0);
			expect(stats.misses).toBe(0);
			expect(stats.hitRate).toBe(0);
		});

		test('stats continue after reset', () => {
			const cache = new EvictingCache<string, number>(2);
			cache.put('a', 1);
			cache.get('a');
			cache.resetStats();
			cache.get('a'); // new hit
			cache.get('b'); // new miss

			const stats = cache.getStats();
			expect(stats.hits).toBe(1);
			expect(stats.misses).toBe(1);
			expect(stats.hitRate).toBe(0.5);
		});

		test('clear keeps stats', () => {
			const cache = new EvictingCache<string, number>(2);
			cache.put('a', 1);
			cache.get('a'); // hit
			cache.get('b'); // miss
			cache.clear();

			expect(cache.getStats()).toEqual({ hits: 1, misses: 1, hitRate: 0.5 });
			cache.resetStats();
			expect(cache.getStats()).toEqual({ hits: 0, misses: 0, hitRate: 0 });
		});

		test('peek does not affect stats', () => {
			const cache = new EvictingCache<string, number>(2);
			cache.put('a', 1);
			cache.peek('a');
			cache.peek('b');

			const stats = cache.getStats();
			expect(stats.hits).toBe(0);
			expect(stats.misses).toBe(0);
		});

		test('getAll affects stats', () => {
			const cache = new EvictingCache<string, number>(3);
			cache.put('a', 1);
			cache.put('b', 2);
			cache.getAll(['a', 'b', 'c']); // 2 hits, 1 miss

			const stats = cache.getStats();
			expect(stats.hits).toBe(2);
			expect(stats.misses).toBe(1);
		});

		test('getOrPut affects stats on hit', () => {
			const cache = new EvictingCache<string, number>(2);
			cache.put('a', 1);
			cache.getOrPut('a', () => 999); // hit

			const stats = cache.getStats();
			expect(stats.hits).toBe(1);
			expect(stats.misses).toBe(0);
		});

		test('getOrPut affects stats on miss', () => {
			const cache = new EvictingCache<string, number>(2);
			cache.getOrPut('a', () => 1); // miss

			const stats = cache.getStats();
			expect(stats.hits).toBe(0);
			expect(stats.misses).toBe(1);
		});
	});

	describe('getOrPut error handling', () => {
		test('does not replace an existing null value', () => {
			const cache = new EvictingCache<string, number | null>(2);
			const producer = vi.fn(() => 1);
			cache.put('a', null);

			expect(cache.getOrPut('a', producer)).toBeNull();
			expect(producer).not.toHaveBeenCalled();
			expect(cache.getAll(['a'])).toEqual(new Map([['a', null]]));
		});

		test('does not modify cache when producer throws', () => {
			const cache = new EvictingCache<string, number>(2);
			cache.put('a', 1);
			cache.put('b', 2);

			expect(() => {
				cache.getOrPut('c', () => {
					throw new Error('Producer failed');
				});
			}).toThrow('Producer failed');

			expect(cache.size).toBe(2);
			expect([...cache]).toEqual([['a', 1], ['b', 2]]);
			expect(cache.has('c')).toBe(false);
		});

		test('stats updated correctly when producer throws', () => {
			const cache = new EvictingCache<string, number>(2);

			try {
				cache.getOrPut('a', () => {
					throw new Error('Producer failed');
				});
			} catch {
				// Expected
			}

			const stats = cache.getStats();
			expect(stats.hits).toBe(0);
			expect(stats.misses).toBe(1); // The miss is counted before the producer runs
		});
	});

	describe('getOrPut re-entrancy', () => {
		test('the value returned by a producer that puts the same key wins and is stored once', () => {
			const cache = new EvictingCache<string, number>(3, [['a', 1], ['b', 2]]);

			const value = cache.getOrPut('c', () => {
				cache.put('c', 99);
				cache.put('d', 4); // Evicts 'a'

				return 3;
			});

			expect(value).toBe(3);
			expect(cache.size).toBe(3);
			expect([...cache]).toEqual([['b', 2], ['d', 4], ['c', 3]]);
		});

		test('a full cache evicts only once when the producer puts the same key', () => {
			const cache = new EvictingCache<string, number>(2, [['a', 1], ['b', 2]]);

			cache.getOrPut('c', () => {
				cache.put('c', 99); // Evicts 'a'

				return 3;
			});

			expect([...cache]).toEqual([['b', 2], ['c', 3]]);
		});

		test('nested getOrPut for the same key keeps the outer value', () => {
			const cache = new EvictingCache<string, number>(3);

			const value = cache.getOrPut('a', () => cache.getOrPut('a', () => 1) + 1);

			expect(value).toBe(2);
			expect([...cache]).toEqual([['a', 2]]);
			expect(cache.getStats()).toEqual({ hits: 0, misses: 2, hitRate: 0 });
		});
	});

	describe('differential test against a reference LRU', () => {
		test.each([ 1, 3, 100 ])('capacity %i', (capacity) => {
			const random = createRandom(0xC0FFEE + capacity);
			const cache = new EvictingCache<number, number | undefined>(capacity);
			const reference = new ReferenceLru<number, number | undefined>(capacity);
			const keySpace = capacity * 2 + 2;
			const actual: unknown[] = [];
			const expected: unknown[] = [];
			let maxSize = 0;

			for (let i = 0; i < 20_000; i++) {
				const key = Math.floor(random() * keySpace);
				const value = random() < 0.1 ? undefined : i;
				const operation = random();

				if (operation < 0.3) {
					actual.push(cache.get(key));
					expected.push(reference.get(key));
				} else if (operation < 0.6) {
					cache.put(key, value);
					reference.put(key, value);
					actual.push(cache.size);
					expected.push(reference.entries.size);
				} else if (operation < 0.7) {
					actual.push(cache.peek(key));
					expected.push(reference.entries.get(key));
				} else if (operation < 0.8) {
					actual.push(cache.has(key));
					expected.push(reference.entries.has(key));
				} else if (operation < 0.9) {
					actual.push(cache.delete(key));
					expected.push(reference.entries.delete(key));
				} else if (operation < 0.95) {
					actual.push(cache.evict());
					expected.push(reference.evict());
				} else {
					actual.push(cache.getOrPut(key, () => value));
					expected.push(reference.getOrPut(key, () => value));
				}

				maxSize = Math.max(maxSize, cache.size);

				if (i % 1000 === 0) { expect([...cache]).toStrictEqual([...reference.entries]) }
			}

			expect(actual).toStrictEqual(expected);
			expect([...cache]).toStrictEqual([...reference.entries]);
			expect(cache.size).toBe(reference.entries.size);
			expect(cache.getStats()).toMatchObject({ hits: reference.hits, misses: reference.misses });
			expect(maxSize).toBe(capacity);
		});
	});
});
