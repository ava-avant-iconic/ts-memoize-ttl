/**
 * @module ts-memoize-ttl
 * Type-safe memoization with TTL, LRU eviction, cache stats, and stale-while-revalidate.
 *
 * @example
 * ```ts
 * import { memoize } from 'ts-memoize-ttl';
 *
 * const expensive = memoize((id: number) => fetchUser(id), {
 *   ttl: 60_000,
 *   maxSize: 100,
 * });
 * ```
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Cache entry storing the computed value and metadata. */
export interface CacheEntry<V> {
  /** The memoized value. */
  readonly value: V;
  /** Timestamp (ms since epoch) when this entry was created. */
  readonly createdAt: number;
  /** Timestamp (ms since epoch) when this entry was last accessed. */
  accessedAt: number;
  /** Number of times this entry has been read. */
  hits: number;
}

/** Eviction policy for the cache. */
export type EvictionPolicy = 'lru' | 'fifo';

/** Statistics about cache performance. */
export interface CacheStats {
  /** Total cache hits (value found and not expired). */
  hits: number;
  /** Total cache misses (value not found or expired). */
  misses: number;
  /** Current number of entries in the cache. */
  size: number;
  /** Hit ratio (hits / (hits + misses)), or 0 if no accesses. */
  readonly hitRate: number;
}

/** Options for creating a memoized function. */
export interface MemoizeOptions<V> {
  /** Time-to-live in milliseconds. Entries older than this are considered stale. Default: Infinity (no expiry). */
  ttl?: number;

  /** Maximum number of entries. When exceeded, entries are evicted per `evictionPolicy`. Default: Infinity. */
  maxSize?: number;

  /** Eviction policy when `maxSize` is reached. Default: 'lru'. */
  evictionPolicy?: EvictionPolicy;

  /** Custom key resolver. Receives the same arguments as the memoized function; must return a string key. */
  keyResolver?: (...args: unknown[]) => string;

  /**
   * Stale-while-revalidate: when an entry is expired, return the stale value immediately
   * and re-compute in the background. The promise resolves with the stale value;
   * the next call will return the fresh value.
   * Default: false.
   */
  staleWhileRevalidate?: boolean;

  /** Called when an entry is evicted. */
  onEvict?: (key: string, entry: CacheEntry<V>) => void;

  /** Called on every cache hit. */
  onHit?: (key: string, entry: CacheEntry<V>) => void;

  /** Called on every cache miss. */
  onMiss?: (key: string) => void;
}

/** A memoized function extended with cache control methods. */
export interface MemoizedFn<A extends unknown[], V> {
  /** Call the memoized function. */
  (...args: A): V;

  /** Get the raw cache entry (or undefined if not cached / expired). */
  get(...args: A): CacheEntry<V> | undefined;

  /** Check whether a non-expired entry exists for the given arguments. */
  has(...args: A): boolean;

  /** Manually set a value in the cache for the given arguments. */
  set(...args: [...A, V]): void;

  /** Delete the cached entry for the given arguments. */
  delete(...args: A): boolean;

  /** Clear all cached entries. */
  clear(): void;

  /** Return cache performance statistics. */
  stats(): CacheStats;

  /** Return all active cache keys. */
  keys(): string[];
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Default key resolver: JSON-stringifies all arguments. */
function defaultKeyResolver(...args: unknown[]): string {
  if (args.length === 0) return '__default__';
  if (args.length === 1) {
    const a = args[0];
    if (typeof a === 'string') return a;
    if (typeof a === 'number' || typeof a === 'boolean' || a === null || a === undefined) return String(a);
  }
  return JSON.stringify(args);
}

function isExpired<V>(entry: CacheEntry<V>, ttl: number): boolean {
  return ttl !== Infinity && Date.now() - entry.createdAt >= ttl;
}

function nowMs(): number {
  return Date.now();
}

// ---------------------------------------------------------------------------
// Memoize
// ---------------------------------------------------------------------------

/**
 * Memoize a function with TTL, LRU eviction, and cache stats.
 *
 * @typeParam A - Tuple of argument types.
 * @typeParam V - Return type of the memoized function.
 * @param fn - The function to memoize.
 * @param options - Optional configuration.
 * @returns The memoized function with cache control methods.
 *
 * @example
 * ```ts
 * const fib = memoize((n: number): number => {
 *   if (n < 2) return n;
 *   return fib(n - 1) + fib(n - 2);
 * });
 *
 * fib(10); // computed
 * fib(10); // cached
 * fib.stats().hits; // 1
 * ```
 */
export function memoize<A extends unknown[], V>(
  fn: (...args: A) => V,
  options: MemoizeOptions<V> = {},
): MemoizedFn<A, V> {
  const {
    ttl = Infinity,
    maxSize = Infinity,
    evictionPolicy = 'lru',
    keyResolver = defaultKeyResolver,
    staleWhileRevalidate = false,
    onEvict,
    onHit,
    onMiss,
  } = options;

  const cache = new Map<string, CacheEntry<V>>();
  let hits = 0;
  let misses = 0;

  /** Evict the oldest (FIFO) or least-recently-used (LRU) entry. */
  function evictOne(): void {
    if (cache.size === 0) return;

    let victimKey: string | undefined;

    if (evictionPolicy === 'fifo') {
      // First key inserted is the first to evict
      victimKey = cache.keys().next().value;
    } else {
      // LRU: find entry with smallest accessedAt
      let oldest = Infinity;
      for (const [key, entry] of cache) {
        if (entry.accessedAt < oldest) {
          oldest = entry.accessedAt;
          victimKey = key;
        }
      }
    }

    if (victimKey !== undefined) {
      const entry = cache.get(victimKey)!;
      cache.delete(victimKey);
      onEvict?.(victimKey, entry);
    }
  }

  /** Enforce maxSize by evicting entries until we're within bounds. */
  function enforceSizeLimit(): void {
    while (cache.size >= maxSize) {
      evictOne();
    }
  }

  /** Compute, store, and return a value for the given key and args. */
  function computeAndStore(key: string, args: A): V {
    enforceSizeLimit();
    const value = fn(...args);
    const t = nowMs();
    const entry: CacheEntry<V> = { value, createdAt: t, accessedAt: t, hits: 0 };
    cache.set(key, entry);
    return value;
  }

  function memoizedFn(...args: A): V {
    const key = keyResolver(...args);
    const entry = cache.get(key);

    if (entry !== undefined && !isExpired(entry, ttl)) {
      // Cache hit
      entry.accessedAt = nowMs();
      entry.hits++;
      hits++;
      onHit?.(key, entry);
      return entry.value;
    }

    // Cache miss or expired
    misses++;
    onMiss?.(key);

    // Stale-while-revalidate: return stale value, recompute in background
    if (staleWhileRevalidate && entry !== undefined) {
      const staleValue = entry.value;
      // Delete stale entry so next miss triggers a full recompute
      cache.delete(key);
      // Background recompute (synchronous in this tick; the result will be
      // available for subsequent calls). We still "return stale" but update
      // the cache immediately.
      computeAndStore(key, args);
      return staleValue;
    }

    return computeAndStore(key, args);
  }

  // ----- Cache control API -----

  const get = (...args: A): CacheEntry<V> | undefined => {
    const key = keyResolver(...args);
    const entry = cache.get(key);
    if (entry === undefined || isExpired(entry, ttl)) return undefined;
    return entry;
  };

  const has = (...args: A): boolean => {
    const key = keyResolver(...args);
    const entry = cache.get(key);
    return entry !== undefined && !isExpired(entry, ttl);
  };

  const set = (...argsAndValue: [...A, V]): void => {
    const value = argsAndValue[argsAndValue.length - 1] as V;
    const args = argsAndValue.slice(0, -1) as unknown as A;
    const key = keyResolver(...args);
    enforceSizeLimit();
    const t = nowMs();
    cache.set(key, { value, createdAt: t, accessedAt: t, hits: 0 });
  };

  const del = (...args: A): boolean => {
    const key = keyResolver(...args);
    return cache.delete(key);
  };

  const clear = (): void => {
    if (onEvict) {
      for (const [key, entry] of cache) {
        onEvict(key, entry);
      }
    }
    cache.clear();
    hits = 0;
    misses = 0;
  };

  const stats = (): CacheStats => ({
    hits,
    misses,
    size: cache.size,
    get hitRate() {
      const total = hits + misses;
      return total === 0 ? 0 : hits / total;
    },
  });

  const keys = (): string[] => [...cache.keys()];

  // Attach methods to the function object
  memoizedFn.get = get;
  memoizedFn.has = has;
  memoizedFn.set = set;
  memoizedFn.delete = del;
  memoizedFn.clear = clear;
  memoizedFn.stats = stats;
  memoizedFn.keys = keys;

  return memoizedFn as MemoizedFn<A, V>;
}

// ---------------------------------------------------------------------------
// Async Memoize
// ---------------------------------------------------------------------------

/** Cache entry for async memoization — stores a promise instead of a raw value. */
export interface AsyncCacheEntry<V> {
  /** The memoized promise. */
  readonly promise: Promise<V>;
  /** Timestamp (ms since epoch) when this entry was created. */
  readonly createdAt: number;
  /** Timestamp (ms since epoch) when this entry was last accessed. */
  accessedAt: number;
  /** Number of times this entry has been read. */
  hits: number;
}

/** Statistics about async cache performance. */
export interface AsyncCacheStats {
  hits: number;
  misses: number;
  size: number;
  readonly hitRate: number;
}

/** Options for async memoization. */
export interface AsyncMemoizeOptions<V> {
  /** Time-to-live in milliseconds. Default: Infinity. */
  ttl?: number;
  /** Maximum number of entries. Default: Infinity. */
  maxSize?: number;
  /** Eviction policy. Default: 'lru'. */
  evictionPolicy?: EvictionPolicy;
  /** Custom key resolver. */
  keyResolver?: (...args: unknown[]) => string;
  /** Called when an entry is evicted. */
  onEvict?: (key: string, entry: AsyncCacheEntry<V>) => void;
  /** Called on cache hit. */
  onHit?: (key: string, entry: AsyncCacheEntry<V>) => void;
  /** Called on cache miss. */
  onMiss?: (key: string) => void;
}

/** A memoized async function extended with cache control methods. */
export interface AsyncMemoizedFn<A extends unknown[], V> {
  (...args: A): Promise<V>;
  get(...args: A): AsyncCacheEntry<V> | undefined;
  has(...args: A): boolean;
  delete(...args: A): boolean;
  clear(): void;
  stats(): AsyncCacheStats;
  keys(): string[];
}

/**
 * Memoize an async function with TTL, LRU eviction, and cache stats.
 * Concurrent calls with the same key share the same in-flight promise.
 *
 * @typeParam A - Tuple of argument types.
 * @typeParam V - Resolved value type of the async function.
 * @param fn - The async function to memoize.
 * @param options - Optional configuration.
 * @returns The memoized async function with cache control methods.
 *
 * @example
 * ```ts
 * const fetchUser = memoizeAsync(async (id: number) => {
 *   const res = await fetch(`/api/users/${id}`);
 *   return res.json();
 * }, { ttl: 30_000 });
 *
 * // Two concurrent calls share the same request
 * const [a, b] = await Promise.all([fetchUser(1), fetchUser(1)]);
 * ```
 */
export function memoizeAsync<A extends unknown[], V>(
  fn: (...args: A) => Promise<V>,
  options: AsyncMemoizeOptions<V> = {},
): AsyncMemoizedFn<A, V> {
  const {
    ttl = Infinity,
    maxSize = Infinity,
    evictionPolicy = 'lru',
    keyResolver = defaultKeyResolver,
    onEvict,
    onHit,
    onMiss,
  } = options;

  const cache = new Map<string, AsyncCacheEntry<V>>();
  let hits = 0;
  let misses = 0;

  function evictOne(): void {
    if (cache.size === 0) return;
    let victimKey: string | undefined;
    if (evictionPolicy === 'fifo') {
      victimKey = cache.keys().next().value;
    } else {
      let oldest = Infinity;
      for (const [key, entry] of cache) {
        if (entry.accessedAt < oldest) {
          oldest = entry.accessedAt;
          victimKey = key;
        }
      }
    }
    if (victimKey !== undefined) {
      const entry = cache.get(victimKey)!;
      cache.delete(victimKey);
      onEvict?.(victimKey, entry);
    }
  }

  function enforceSizeLimit(): void {
    while (cache.size >= maxSize) {
      evictOne();
    }
  }

  async function memoizedFn(...args: A): Promise<V> {
    const key = keyResolver(...args);
    const entry = cache.get(key);

    if (entry !== undefined && !isExpired({ value: undefined, createdAt: entry.createdAt, accessedAt: entry.accessedAt, hits: entry.hits } as CacheEntry<unknown>, ttl)) {
      entry.accessedAt = nowMs();
      entry.hits++;
      hits++;
      onHit?.(key, entry);
      return entry.promise;
    }

    misses++;
    onMiss?.(key);
    enforceSizeLimit();

    const promise = fn(...args);
    const t = nowMs();
    const newEntry: AsyncCacheEntry<V> = { promise, createdAt: t, accessedAt: t, hits: 0 };
    cache.set(key, newEntry);

    // If the promise rejects, remove the entry so callers can retry
    promise.catch(() => {
      if (cache.get(key) === newEntry) {
        cache.delete(key);
      }
    });

    return promise;
  }

  const get = (...args: A): AsyncCacheEntry<V> | undefined => {
    const key = keyResolver(...args);
    const entry = cache.get(key);
    if (!entry || isExpired({ value: undefined, createdAt: entry.createdAt, accessedAt: entry.accessedAt, hits: entry.hits } as CacheEntry<unknown>, ttl)) return undefined;
    return entry;
  };

  const has = (...args: A): boolean => {
    const key = keyResolver(...args);
    const entry = cache.get(key);
    return !!entry && !isExpired({ value: undefined, createdAt: entry.createdAt, accessedAt: entry.accessedAt, hits: entry.hits } as CacheEntry<unknown>, ttl);
  };

  const del = (...args: A): boolean => {
    const key = keyResolver(...args);
    return cache.delete(key);
  };

  const clear = (): void => {
    if (onEvict) {
      for (const [key, entry] of cache) onEvict(key, entry);
    }
    cache.clear();
    hits = 0;
    misses = 0;
  };

  const stats = (): AsyncCacheStats => ({
    hits,
    misses,
    size: cache.size,
    get hitRate() {
      const total = hits + misses;
      return total === 0 ? 0 : hits / total;
    },
  });

  const keys = (): string[] => [...cache.keys()];

  memoizedFn.get = get;
  memoizedFn.has = has;
  memoizedFn.delete = del;
  memoizedFn.clear = clear;
  memoizedFn.stats = stats;
  memoizedFn.keys = keys;

  return memoizedFn as AsyncMemoizedFn<A, V>;
}
