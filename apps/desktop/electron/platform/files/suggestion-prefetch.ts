const PREFETCH_LIMIT = 12;
const PREFETCH_TTL = 90_000;

interface PrefetchJob {
  readonly run: () => Promise<void>;
}

function deferred<Result>() {
  let resolve!: (value: Result) => void;
  const promise = new Promise<Result>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

export class SuggestionPrefetchQueue {
  private readonly pending = new Set<PrefetchJob>();
  private running = false;
  private foreground = 0;

  pause() {
    this.foreground += 1;
    return () => {
      this.foreground -= 1;
      this.pump();
    };
  }

  enqueue(job: PrefetchJob) {
    this.pending.add(job);
    this.pump();
    return {
      cancel: () => this.pending.delete(job),
      promote: () => {
        if (this.pending.delete(job)) return job.run();
      },
    };
  }

  private pump() {
    const job = this.pending.values().next().value;
    if (this.foreground || this.running || !job) return;
    this.pending.delete(job);
    this.running = true;
    const next = () => {
      this.running = false;
      this.pump();
    };
    job.run().then(next, next);
  }
}

interface Prefetched<Result> {
  readonly promise: Promise<Result | undefined>;
  readonly expiresAt: number;
  readonly promote: () => Promise<void> | undefined;
  readonly cancel: () => void;
  pending: boolean;
}

export class SuggestionPrefetch<Result extends { readonly state: string }> {
  private readonly entries = new Map<string, Prefetched<Result>>();

  constructor(private readonly queue: SuggestionPrefetchQueue) {}

  warm(key: string, signal: AbortSignal, generate: (signal: AbortSignal) => Promise<Result>) {
    const now = Date.now();
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.evict(key);
    }
    const existing = this.entries.get(key);
    if (existing) return existing.promise;
    if (signal.aborted) return Promise.resolve(undefined);
    while (this.entries.size >= PREFETCH_LIMIT) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.evict(oldest);
    }

    const abort = new AbortController();
    const combined = AbortSignal.any([signal, abort.signal]);
    const { promise, resolve } = deferred<Result | undefined>();
    const job = this.queue.enqueue({
      run: async () => {
        if (!combined.aborted) {
          const result = await generate(combined).catch(() => undefined);
          if (!combined.aborted) resolve(result);
        }
        resolve(undefined);
      },
    });
    const cancel = () => {
      job.cancel();
      abort.abort();
      resolve(undefined);
    };
    combined.addEventListener("abort", cancel, { once: true });
    const entry = {
      promise,
      expiresAt: now + PREFETCH_TTL,
      promote: job.promote,
      cancel,
      pending: true,
    };
    this.entries.set(key, entry);
    promise
      .then((result) => {
        entry.pending = false;
        combined.removeEventListener("abort", cancel);
        if ((!result || result.state === "unavailable") && this.entries.get(key) === entry) {
          this.entries.delete(key);
        }
      })
      .catch(() => {});
    return promise;
  }

  cancelPendingExcept(keep?: string) {
    for (const [key, entry] of this.entries) {
      if (entry.pending && key !== keep) this.evict(key);
    }
  }

  async get(key: string, signal: AbortSignal): Promise<Result | undefined> {
    const entry = this.entries.get(key);
    if (!entry || signal.aborted) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.evict(key);
      return undefined;
    }
    const promoted = entry.promote();
    promoted?.catch(() => {});
    const { promise, resolve } = deferred<undefined>();
    const abort = () => {
      if (promoted && this.entries.get(key) === entry) this.evict(key);
      resolve(undefined);
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      const result = await Promise.race([entry.promise, promise]);
      return result?.state === "unavailable" ? undefined : result;
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }

  private evict(key: string) {
    this.entries.get(key)?.cancel();
    this.entries.delete(key);
  }
}
