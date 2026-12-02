import { describe, expect, it, vi } from 'vitest';
import { InMemoryTTLCache, cachedRead, type CacheStore } from '../adapters/cache.js';

describe('server CacheStore — InMemoryTTLCache & graceful cachedRead fallback', () => {
  it('supports get/set/del and deterministic TTL expiration via injected clock', () => {
    let nowMs = 1_000_000;
    const cache = new InMemoryTTLCache({ defaultTtlMs: 5_000, now: () => nowMs });

    cache.set('venues:search:1', { items: ['청주예술의전당'] });
    expect(cache.get<{ items: string[] }>('venues:search:1')).toEqual({
      items: ['청주예술의전당'],
    });

    nowMs += 4_999;
    expect(cache.get('venues:search:1')).toBeDefined();

    nowMs += 1;
    expect(cache.get('venues:search:1')).toBeUndefined();

    cache.set('k1', 'v1', 10_000);
    expect(cache.del('k1')).toBe(true);
    expect(cache.del('k1')).toBe(false);
  });

  it('invalidates only keys matching prefix and returns removed count', () => {
    const cache = new InMemoryTTLCache();
    cache.set('venues:list:capital', [1, 2]);
    cache.set('venues:map:2026-12', { pins: [] });
    cache.set('regions:all', [1, 2, 3, 4, 5]);

    const removed = cache.invalidatePrefix('venues:');
    expect(removed).toBe(2);
    expect(cache.get('venues:list:capital')).toBeUndefined();
    expect(cache.get('venues:map:2026-12')).toBeUndefined();
    expect(cache.get('regions:all')).toEqual([1, 2, 3, 4, 5]);
  });

  it('enforces maxEntries LRU bound and isolates objects via structuredClone', () => {
    const cache = new InMemoryTTLCache({ maxEntries: 2 });
    const obj = { nested: { count: 1 } };
    cache.set('a', obj);
    obj.nested.count = 999; // External mutation must not affect cached copy
    const readA = cache.get<{ nested: { count: number } }>('a')!;
    expect(readA.nested.count).toBe(1);
    readA.nested.count = 777; // Mutating returned value must not corrupt cache
    expect(cache.get<{ nested: { count: number } }>('a')!.nested.count).toBe(1);

    cache.set('b', 2);
    // Access 'a' to make 'b' least-recently-used
    expect(cache.get('a')).toBeDefined();
    cache.set('c', 3); // Evicts 'b'
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBeDefined();
    expect(cache.get('c')).toBe(3);
  });

  it('falls back transparently to loader when underlying CacheStore throws on get or set', async () => {
    const failingStore: CacheStore = {
      get: async () => {
        throw new Error('Redis connection refused');
      },
      set: async () => {
        throw new Error('Redis write timeout');
      },
      del: async () => false,
      invalidatePrefix: async () => 0,
      clear: async () => {},
      getOrLoad: async (k, loader, ttl) => cachedRead(failingStore, k, loader, ttl),
    };

    const loader = vi.fn(async () => ({ venues: 20 }));
    const res = await cachedRead(failingStore, 'venues:all', loader, 30_000);
    expect(res).toEqual({ venues: 20 });
    expect(loader).toHaveBeenCalledTimes(1);

    // Working cache caches loader result on second call
    const workingCache = new InMemoryTTLCache();
    const countedLoader = vi.fn(() => ({ total: 5 }));
    expect(await workingCache.getOrLoad('regions', countedLoader)).toEqual({ total: 5 });
    expect(await workingCache.getOrLoad('regions', countedLoader)).toEqual({ total: 5 });
    expect(countedLoader).toHaveBeenCalledTimes(1);
  });
});
