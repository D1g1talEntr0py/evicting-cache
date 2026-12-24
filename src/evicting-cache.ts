/** Hit and miss counters reported by {@link EvictingCache.getStats}. */
export type CacheStats = { hits: number, misses: number, hitRate: number };

/** Marks the absence of a slot: the ends of an empty list, or a lookup miss. */
const NIL = -1;

/** Number of link slots allocated by the first insert. Storage then doubles as needed, up to the capacity. */
const INITIAL_SLOTS = 16;

/**
 * A Least Recently Used (LRU) cache that evicts the least recently used entry when it is full.
 *
 * Entries live in slots of a doubly linked list whose links are stored in typed arrays, ordered from
 * least recently used (head) to most recently used (tail). A `Map` from key to slot index gives O(1)
 * lookups, and slots freed by `delete` or `evict` are reused. Storage grows lazily up to the capacity.
 *
 * @template K The type of the keys.
 * @template V The type of the values.
 */
export class EvictingCache<K, V> {
	#hits = 0;
	#misses = 0;
	#head = NIL;
	#tail = NIL;
	#keys: (K | undefined)[] = [];
	#values: (V | undefined)[] = [];
	#next = new Int32Array(0);
	#prev = new Int32Array(0);
	#free: number[] = [];
	readonly #index = new Map<K, number>();
	readonly #capacity: number;

	/**
	 * Creates a new Evicting Cache with the given capacity.
	 *
	 * @param capacity The maximum number of key-value pairs the cache can hold.
	 * @param entries Optional initial entries, added in order with the same semantics as {@link EvictingCache.put}.
	 * @throws {TypeError} If `capacity` is not a number.
	 * @throws {RangeError} If `capacity` is not an integer or is less than 1.
	 */
	constructor(capacity: number = 100, entries?: Iterable<readonly [K, V]>) {
		if (typeof capacity !== 'number') { throw new TypeError('capacity must be a number') }

		if (!Number.isInteger(capacity)) { throw new RangeError('capacity must be an integer') }

		if (capacity < 1) { throw new RangeError('capacity must be greater than 0') }

		this.#capacity = capacity;

		if (entries !== undefined) { this.putAll(entries) }
	}

	/**
	 * Returns the value associated with the given key and marks the key as the most recently used.
	 * Counts a hit or a miss. Use {@link EvictingCache.has} to distinguish a stored `undefined` from a missing key.
	 *
	 * @param key The key to get the value for.
	 * @returns The associated value if the key is in the cache, or `undefined` otherwise.
	 */
	get(key: K): V | undefined {
		const slot = this.#access(key);

		return slot === NIL ? undefined : this.#values[slot];
	}

	/**
	 * Returns true if the given key is in the cache, false otherwise.
	 * Does not affect the LRU order or the statistics.
	 *
	 * @param key The key to check.
	 * @returns True if the key is in the cache, false otherwise.
	 */
	has(key: K): boolean {
		return this.#index.has(key);
	}

	/**
	 * Adds or updates a key-value pair and marks the key as the most recently used.
	 * If adding a new key would exceed the capacity, the least recently used entry is evicted first.
	 *
	 * @param key The key to add.
	 * @param value The value to add.
	 * @returns This cache, to allow chaining.
	 */
	put(key: K, value: V): this {
		const slot = this.#index.get(key);

		if (slot === undefined) {
			this.#insert(key, value);
		} else {
			this.#values[slot] = value;
			this.#moveToTail(slot);
		}

		return this;
	}

	/**
	 * Removes the specified key from the cache.
	 *
	 * @param key The key to remove.
	 * @returns True if the key was in the cache and was removed, false otherwise.
	 */
	delete(key: K): boolean {
		const slot = this.#index.get(key);

		if (slot === undefined) { return false }

		this.#index.delete(key);
		this.#release(slot);

		return true;
	}

	/**
	 * Returns the value associated with the given key without updating the LRU order or the statistics.
	 *
	 * @param key The key to get the value for.
	 * @returns The associated value if the key is in the cache, or `undefined` otherwise.
	 */
	peek(key: K): V | undefined {
		const slot = this.#index.get(key);

		return slot === undefined ? undefined : this.#values[slot];
	}

	/**
	 * Returns the value for the key if it is in the cache (a hit, which marks the key as the most recently used).
	 * Otherwise counts a miss, calls `producer`, stores its result as the most recently used entry
	 * (evicting the least recently used entry if the cache is full) and returns it.
	 *
	 * If `producer` throws, the error propagates and this method does not change the cache contents or order,
	 * but the miss is still counted. Changes the producer itself makes to the cache are not rolled back; if it
	 * puts the same key, the value it returns replaces that entry, which is stored once as the most recently used.
	 *
	 * @param key The key.
	 * @param producer A function that produces the value to store when the key is not in the cache.
	 * @returns The cached value, or the value returned by `producer`.
	 */
	getOrPut(key: K, producer: () => V): V {
		const slot = this.#access(key);

		if (slot !== NIL) { return this.#values[slot] as V }

		const value = producer();

		this.put(key, value);

		return value;
	}

	/**
	 * Removes the least recently used key-value pair from the cache.
	 *
	 * @returns True if an item was removed, false if the cache was empty.
	 */
	evict(): boolean {
		if (this.#index.size === 0) { return false }

		const slot = this.#head;

		this.#index.delete(this.#keys[slot] as K);
		this.#release(slot);

		return true;
	}

	/**
	 * Removes all entries and releases the backing storage. Hit and miss statistics are kept;
	 * use {@link EvictingCache.resetStats} to reset them.
	 */
	clear(): void {
		this.#index.clear();
		this.#keys = [];
		this.#values = [];
		this.#next = new Int32Array(0);
		this.#prev = new Int32Array(0);
		this.#free = [];
		this.#head = NIL;
		this.#tail = NIL;
	}

	/**
	 * Executes a provided function once per key-value pair, from least to most recently used.
	 * Iterates over a snapshot taken when called, so the callback may safely modify the cache: entries it adds
	 * are not visited, and entries it changes or removes are still visited with their snapshot values.
	 * Does not affect the LRU order or the statistics.
	 *
	 * @param callbackfn Function to execute for each element. Receives `(value, key, cache)`, where `cache` is this `EvictingCache` instance, mirroring `Map.prototype.forEach`.
	 * @param thisArg Value to use as `this` when executing callback.
	 */
	forEach(callbackfn: (value: V, key: K, cache: EvictingCache<K, V>) => void, thisArg?: unknown): void {
		const size = this.#index.size;
		const keys = new Array<K>(size);
		const values = new Array<V>(size);
		const next = this.#next;

		// Snapshot both columns before calling back, without allocating an entry tuple per element.
		for (let slot = this.#head, i = 0; i < size; i++, slot = next[slot]!) {
			keys[i] = this.#keys[slot] as K;
			values[i] = this.#values[slot] as V;
		}

		for (let i = 0; i < size; i++) { callbackfn.call(thisArg, values[i] as V, keys[i] as K, this) }
	}

	/**
	 * Adds multiple key-value pairs to the cache.
	 * Each pair is added in order with the same semantics as {@link EvictingCache.put}.
	 *
	 * @param entries The entries to add.
	 */
	putAll(entries: Iterable<readonly [K, V]>): void {
		for (const [ key, value ] of entries) { this.put(key, value) }
	}

	/**
	 * Gets multiple values from the cache.
	 * Each key found is marked as the most recently used, and each key counts a hit or a miss.
	 *
	 * @param keys The keys to get values for.
	 * @returns A map of keys to their values (excludes missing keys).
	 */
	getAll(keys: Iterable<K>): Map<K, V> {
		const result = new Map<K, V>();

		for (const key of keys) {
			const slot = this.#access(key);

			if (slot !== NIL) { result.set(key, this.#values[slot] as V) }
		}

		return result;
	}

	/**
	 * Removes multiple keys from the cache.
	 *
	 * @param keys The keys to remove.
	 * @returns The number of keys that were removed.
	 */
	deleteAll(keys: Iterable<K>): number {
		let count = 0;

		for (const key of keys) {
			if (this.delete(key)) { count++ }
		}

		return count;
	}

	/**
	 * Gets cache statistics including hit/miss counts and hit rate.
	 *
	 * @returns Cache statistics.
	 */
	getStats(): CacheStats {
		const total = this.#hits + this.#misses;

		return { hits: this.#hits, misses: this.#misses, hitRate: total === 0 ? 0 : this.#hits / total };
	}

	/**
	 * Resets cache statistics to zero.
	 */
	resetStats(): void {
		this.#hits = 0;
		this.#misses = 0;
	}

	/**
	 * Gets the capacity of the cache.
	 * This is the maximum number of key-value pairs the cache can hold.
	 * This is not the number of key-value pairs in the cache.
	 *
	 * @returns The capacity of the cache.
	 */
	get capacity(): number {
		return this.#capacity;
	}

	/**
	 * Gets the size of the cache.
	 * This is the number of key-value pairs currently in the cache, which is less than or equal to the capacity.
	 *
	 * @returns The size of the cache.
	 */
	get size(): number {
		return this.#index.size;
	}

	/**
	 * Returns an iterator over a snapshot of the keys, from least to most recently used.
	 * The snapshot is taken when this method is called; later changes to the cache do not affect it.
	 * Does not affect the LRU order or the statistics.
	 *
	 * @returns An iterator over the keys in the cache.
	 */
	keys(): IteratorObject<K, BuiltinIteratorReturn, unknown> {
		return this.#snapshot((slot) => this.#keys[slot] as K).values();
	}

	/**
	 * Returns an iterator over a snapshot of the values, from least to most recently used.
	 * The snapshot is taken when this method is called; later changes to the cache do not affect it.
	 * Does not affect the LRU order or the statistics.
	 *
	 * @returns An iterator over the values in the cache.
	 */
	values(): IteratorObject<V, BuiltinIteratorReturn, unknown> {
		return this.#snapshot((slot) => this.#values[slot] as V).values();
	}

	/**
	 * Returns an iterator over a snapshot of the entries, from least to most recently used.
	 * The snapshot is taken when this method is called; later changes to the cache do not affect it.
	 * Does not affect the LRU order or the statistics.
	 *
	 * @returns An iterator over the entries in the cache.
	 */
	entries(): IteratorObject<[K, V], BuiltinIteratorReturn, unknown> {
		return this.#snapshot((slot): [K, V] => [ this.#keys[slot] as K, this.#values[slot] as V ]).values();
	}

	/**
	 * Returns an iterator over a snapshot of the entries, from least to most recently used.
	 * Equivalent to {@link EvictingCache.entries}.
	 *
	 * @returns An iterator over the entries in the cache.
	 */
	[Symbol.iterator](): IteratorObject<[K, V], BuiltinIteratorReturn, unknown> {
		return this.entries();
	}

	/**
	 * Gets the description of the object.
	 *
	 * @returns The description of the object.
	 */
	get [Symbol.toStringTag](): string {
		return 'EvictingCache';
	}

	/**
	 * Looks up a key, counts a hit or a miss and, on a hit, marks the key as the most recently used.
	 *
	 * @param key The key to look up.
	 * @returns The slot of the key, or `NIL` if the key is not in the cache.
	 */
	#access(key: K): number {
		const slot = this.#index.get(key);

		if (slot === undefined) {
			this.#misses++;

			return NIL;
		}

		this.#hits++;
		this.#moveToTail(slot);

		return slot;
	}

	/**
	 * Adds a key that is not in the cache as the most recently used entry.
	 * When the cache is full, the least recently used slot is reused for the new entry.
	 *
	 * @param key The key to add.
	 * @param value The value to add.
	 */
	#insert(key: K, value: V): void {
		const index = this.#index;

		if (index.size === this.#capacity) {
			const slot = this.#head;

			index.delete(this.#keys[slot] as K);
			index.set(key, slot);
			this.#keys[slot] = key;
			this.#values[slot] = value;
			this.#moveToTail(slot);

			return;
		}

		// Reuse a freed slot, otherwise append one (`#keys.length` is the number of slots ever allocated).
		const slot = this.#free.pop() ?? this.#keys.length;

		if (slot === this.#next.length) { this.#grow() }

		if (index.size === 0) {
			this.#head = slot;
		} else {
			this.#next[this.#tail] = slot;
			this.#prev[slot] = this.#tail;
		}

		this.#tail = slot;
		this.#keys[slot] = key;
		this.#values[slot] = value;
		index.set(key, slot);
	}

	/**
	 * Moves a slot to the tail (most recently used end) of the list.
	 *
	 * @param slot The slot of an entry in the cache.
	 */
	#moveToTail(slot: number): void {
		const tail = this.#tail;

		if (slot === tail) { return }

		const next = this.#next;
		const after = next[slot]!;

		if (slot === this.#head) {
			this.#head = after;
		} else {
			const prev = this.#prev;
			const before = prev[slot]!;

			next[before] = after;
			prev[after] = before;
		}

		this.#prev[slot] = tail;
		next[tail] = slot;
		this.#tail = slot;
	}

	/**
	 * Unlinks a slot whose key was already removed from the index, clears its references so they
	 * can be garbage collected, and pushes it onto the free stack for reuse.
	 *
	 * @param slot The slot to release.
	 */
	#release(slot: number): void {
		if (slot === this.#tail) {
			if (slot === this.#head) {
				this.#head = NIL;
				this.#tail = NIL;
			} else {
				this.#tail = this.#prev[slot]!;
			}
		} else if (slot === this.#head) {
			this.#head = this.#next[slot]!;
		} else {
			const before = this.#prev[slot]!;
			const after = this.#next[slot]!;

			this.#next[before] = after;
			this.#prev[after] = before;
		}

		this.#keys[slot] = undefined;
		this.#values[slot] = undefined;
		this.#free.push(slot);
	}

	/** Doubles the link storage, starting at `INITIAL_SLOTS` and never exceeding the capacity. */
	#grow(): void {
		const length = Math.min(Math.max(this.#next.length * 2, INITIAL_SLOTS), this.#capacity);
		const next = new Int32Array(length);
		const prev = new Int32Array(length);

		next.set(this.#next);
		prev.set(this.#prev);
		this.#next = next;
		this.#prev = prev;
	}

	/**
	 * Collects one item per entry, from least to most recently used.
	 *
	 * @template T The type of the collected items.
	 * @param read Reads the item for a slot.
	 * @returns The collected items.
	 */
	#snapshot<T>(read: (slot: number) => T): T[] {
		const items: T[] = [];
		const next = this.#next;

		// The link out of the tail is never followed, so it does not need to be maintained.
		for (let slot = this.#head, remaining = this.#index.size; remaining > 0; remaining--, slot = next[slot]!) {
			items.push(read(slot));
		}

		return items;
	}
}
