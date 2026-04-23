# ts-memoize-ttl

> Type-safe memoization with TTL, LRU eviction, cache stats, and stale-while-revalidate for TypeScript.

Zero dependencies. Strict TypeScript. Works in Node.js 18+ and browsers.

## Features

- **TTL expiry** — cache entries auto-expire after a configurable time-to-live
- **LRU / FIFO eviction** — cap cache size with least-recently-used or first-in-first-out policy
- **Cache stats** — track hits, misses, hit rate, and current size
- **Stale-while-revalidate** — return stale data immediately while recomputing in the background
- **Async support** — `memoizeAsync` for async functions with shared in-flight promises
- **Custom key resolver** — control how arguments map to cache keys
- **Event hooks** — `onHit`, `onMiss`, `onEvict` callbacks for logging and monitoring
- **Zero dependencies** — no runtime dependencies, fully tree-shakeable

## Install

```bash
npm install ts-memoize-ttl
```

## Quick Start

### Synchronous memoization

```ts
import { memoize } from 'ts-memoize-ttl';

const expensiveCalc = memoize((n: number): number => {
  console.log('computing...');
  return n * n;
}, { ttl: 60_000 }); // cache for 60 seconds

expensiveCalc(5); // logs "computing...", returns 25
expensiveCalc(5); // cached! returns 25 instantly
expensiveCalc.stats().hits;   // 1
expensiveCalc.stats().misses; // 1
```

### Async memoization

```ts
import { memoizeAsync } from 'ts-memoize-ttl';

const fetchUser = memoizeAsync(async (id: number) => {
  const res = await fetch(`/api/users/${id}`);
  return res.json();
}, { ttl: 30_000, maxSize: 50 });

// Concurrent calls share the same in-flight promise
const [a, b] = await Promise.all([fetchUser(1), fetchUser(1)]);
```

### LRU eviction with hooks

```ts
const fn = memoize((key: string) => compute(key), {
  maxSize: 100,
  evictionPolicy: 'lru',
  onEvict: (key, entry) => console.log(`evicted ${key}`),
  onHit: (key) => metrics.increment('cache.hit'),
  onMiss: (key) => metrics.increment('cache.miss'),
});
```

### Stale-while-revalidate

```ts
const getData = memoize(() => fetchExpensiveData(), {
  ttl: 10_000,
  staleWhileRevalidate: true,
});

// First call: computes and caches
getData();

// After 11 seconds — returns stale value immediately, recomputes in background
getData(); // returns old value, but next call returns fresh data
```

## API

### `memoize<A, V>(fn, options?)`

Memoize a synchronous function.

| Option | Type | Default | Description |
|---|---|---|---|
| `ttl` | `number` | `Infinity` | Time-to-live in ms |
| `maxSize` | `number` | `Infinity` | Max cache entries |
| `evictionPolicy` | `'lru' \| 'fifo'` | `'lru'` | Eviction strategy |
| `keyResolver` | `(...args) => string` | JSON stringify | Custom cache key |
| `staleWhileRevalidate` | `boolean` | `false` | Return stale while recomputing |
| `onEvict` | `(key, entry) => void` | — | Eviction callback |
| `onHit` | `(key, entry) => void` | — | Cache hit callback |
| `onMiss` | `(key) => void` | — | Cache miss callback |

Returns a `MemoizedFn<A, V>` with:

- **`get(...args)`** — get raw cache entry
- **`has(...args)`** — check if cached and not expired
- **`set(...args, value)`** — manually set a cache entry
- **`delete(...args)`** — remove a cache entry
- **`clear()`** — clear all entries and reset stats
- **`stats()`** — returns `{ hits, misses, size, hitRate }`
- **`keys()`** — list all cache keys

### `memoizeAsync<A, V>(fn, options?)`

Memoize an async function. Same options as `memoize` except `staleWhileRevalidate`.

Concurrent calls with the same key share the same in-flight promise. Rejected promises are automatically removed from cache.

### Types

- **`CacheEntry<V>`** — `{ value, createdAt, accessedAt, hits }`
- **`AsyncCacheEntry<V>`** — `{ promise, createdAt, accessedAt, hits }`
- **`CacheStats`** — `{ hits, misses, size, hitRate }`
- **`EvictionPolicy`** — `'lru' | 'fifo'`
- **`MemoizeOptions<V>`** — configuration object for `memoize`
- **`AsyncMemoizeOptions<V>`** — configuration object for `memoizeAsync`

## License

MIT
