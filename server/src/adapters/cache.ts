export interface CacheStore {
  get<T>(key: string): Promise<T | undefined> | T | undefined;
  set<T>(key: string, value: T, ttlMs?: number): Promise<void> | void;
  del(key: string): Promise<boolean> | boolean;
  invalidatePrefix(prefix: string): Promise<number> | number;
  clear(): Promise<void> | void;
  getOrLoad<T>(key: string, loader: () => Promise<T> | T, ttlMs?: number): Promise<T>;
}

export interface InMemoryTTLCacheOptions {
  defaultTtlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

interface CacheEntry {
  value: unknown;
  expiresAt: number;
}

export class InMemoryTTLCache implements CacheStore {
  private readonly store = new Map<string, CacheEntry>();
  private readonly defaultTtlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(options: InMemoryTTLCacheOptions = {}) {
    this.defaultTtlMs = options.defaultTtlMs ?? 60_000;
    this.maxEntries = options.maxEntries ?? 2_000;
    this.now = options.now ?? (() => Date.now());
  }

  get size(): number {
    this.sweepExpired();
    return this.store.size;
  }

  get<T>(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) {
      return undefined;
    }
    if (this.now() >= entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    // Refresh LRU order on read
    this.store.delete(key);
    this.store.set(key, entry);
    return structuredClone(entry.value) as T;
  }

  set<T>(key: string, value: T, ttlMs?: number): void {
    const effectiveTtl = ttlMs ?? this.defaultTtlMs;
    if (effectiveTtl <= 0) {
      this.store.delete(key);
      return;
    }

    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      this.sweepExpired();
      while (this.store.size >= this.maxEntries) {
        const oldestKey = this.store.keys().next().value;
        if (oldestKey === undefined) {
          break;
        }
        this.store.delete(oldestKey);
      }
    }

    this.store.set(key, {
      value: structuredClone(value),
      expiresAt: this.now() + effectiveTtl,
    });
  }

  del(key: string): boolean {
    return this.store.delete(key);
  }

  invalidatePrefix(prefix: string): number {
    let removed = 0;
    for (const key of Array.from(this.store.keys())) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  clear(): void {
    this.store.clear();
  }

  async getOrLoad<T>(key: string, loader: () => Promise<T> | T, ttlMs?: number): Promise<T> {
    return cachedRead(this, key, loader, ttlMs);
  }

  private sweepExpired(): void {
    const current = this.now();
    for (const [key, entry] of this.store.entries()) {
      if (current >= entry.expiresAt) {
        this.store.delete(key);
      }
    }
  }
}

/**
 * Executes a cache-aside read with guaranteed graceful fallback to `loader()`
 * if the underlying CacheStore throws on `get` or `set`.
 */
export async function cachedRead<T>(
  store: CacheStore,
  key: string,
  loader: () => Promise<T> | T,
  ttlMs?: number,
): Promise<T> {
  try {
    const cached = await store.get<T>(key);
    if (cached !== undefined) {
      return cached;
    }
  } catch {
    // Graceful fallback to primary data source on cache read error
  }

  const fresh = await loader();

  try {
    await store.set(key, fresh, ttlMs);
  } catch {
    // Graceful fallback: never fail request due to cache write error
  }

  return fresh;
}
