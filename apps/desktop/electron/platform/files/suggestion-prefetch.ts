const PREFETCH_LIMIT = 12;
const PREFETCH_TTL = 90_000;

export class SuggestionPrefetch<Result extends { readonly state: string }> {
  private readonly entries = new Map<
    string,
    { readonly promise: Promise<Result>; readonly expiresAt: number }
  >();

  warm(key: string, generate: () => Promise<Result>): Promise<Result> {
    const now = Date.now();
    for (const [entry, { expiresAt }] of this.entries) {
      if (expiresAt <= now) this.entries.delete(entry);
    }
    const existing = this.entries.get(key);
    if (existing) return existing.promise;
    while (this.entries.size >= PREFETCH_LIMIT) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    const promise = generate();
    this.entries.set(key, { promise, expiresAt: now + PREFETCH_TTL });
    return promise;
  }

  async get(key: string): Promise<Result | undefined> {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    const result = await entry.promise.catch(() => undefined);
    if (result && result.state !== "unavailable") return result;
    if (this.entries.get(key) === entry) this.entries.delete(key);
    return undefined;
  }
}
