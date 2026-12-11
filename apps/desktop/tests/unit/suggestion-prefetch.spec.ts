import { expect, test } from "@playwright/test";
import {
  SuggestionPrefetch,
  SuggestionPrefetchQueue,
} from "../../electron/platform/files/suggestion-prefetch";

test("bounds speculation across caches and prioritizes the selected plan", async () => {
  const queue = new SuggestionPrefetchQueue();
  const ideas = new SuggestionPrefetch<{ state: string }>(queue);
  const plans = new SuggestionPrefetch<{ state: string }>(queue);
  const lifetime = new AbortController();
  const launched: string[] = [];
  let finishIdeas = () => {};
  const ideasResult = ideas.warm("ideas", lifetime.signal, () => {
    launched.push("ideas");
    return new Promise((resolve) => {
      finishIdeas = () => resolve({ state: "ready" });
    });
  });
  const scheduled = Array.from({ length: 16 }, (_, index) =>
    plans.warm(String(index), lifetime.signal, async () => {
      launched.push(String(index));
      return { state: "ready" };
    }),
  );
  expect(launched).toEqual(["ideas"]);
  expect(await scheduled[0]).toBeUndefined();
  const foreground = new AbortController();
  expect(await plans.get("15", foreground.signal)).toEqual({ state: "ready" });
  expect(launched).toEqual(["ideas", "15"]);
  let abandonedSignal: AbortSignal | undefined;
  const abandoned = plans.warm("abandoned", lifetime.signal, (signal) => {
    abandonedSignal = signal;
    return new Promise((resolve) => {
      signal.addEventListener("abort", () => resolve({ state: "unavailable" }), { once: true });
    });
  });
  const abandon = plans.get("abandoned", foreground.signal);
  foreground.abort();
  expect(await abandon).toBeUndefined();
  expect(await abandoned).toBeUndefined();
  expect(abandonedSignal?.aborted).toBe(true);
  lifetime.abort();
  finishIdeas();
  await Promise.all([ideasResult, ...scheduled]);
  expect(launched).toEqual(["ideas", "15"]);
});
