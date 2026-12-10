import type {
  CodeSuggestion,
  CodeSuggestionPlanResult,
  CodeSuggestionResult,
  SuggestionChoice,
  SuggestionContext,
  SuggestionSource,
  SuggestionBuildStep,
} from "./code-suggestion";

export interface PlaytestResult {
  readonly type: "playtest";
  readonly id: string;
  readonly suggestion: CodeSuggestion;
  readonly step: SuggestionBuildStep;
  readonly result: "works" | "still-broken";
}

export type SuggestionInteraction =
  | PlaytestResult
  | { readonly type: "picked"; readonly suggestion: CodeSuggestion }
  | {
      readonly type: "answered";
      readonly choice: SuggestionChoice;
      readonly previousAnswer?: string;
    }
  | { readonly type: "back" | "smaller" }
  | { readonly type: "more"; readonly similarTo?: CodeSuggestion }
  | { readonly type: "closed" }
  | { readonly type: "drafted"; readonly text: string };

export type SuggestionHistoryEvent =
  | SuggestionInteraction
  | {
      readonly type: "ideas";
      readonly source: SuggestionSource;
      readonly result: CodeSuggestionResult;
    }
  | {
      readonly type: "plan";
      readonly context?: SuggestionContext;
      readonly result: CodeSuggestionPlanResult;
    }
  | { readonly type: "queued"; readonly messageId: string; readonly text: string }
  | {
      readonly type: "sent";
      readonly route: "build" | "draft" | "queue" | "separate" | "repair";
      readonly text: string;
    }
  | { readonly type: "queue-cancelled" | "queue-failed"; readonly messageId: string }
  | { readonly type: "draft-cleared" }
  | { readonly type: "build-failed"; readonly message: string };

export type SuggestionHistoryEntry = SuggestionHistoryEvent & {
  readonly runId: string;
  readonly at: string;
};

export function latestPlaytestResults(entries: readonly SuggestionHistoryEntry[]) {
  const results = new Map<string, PlaytestResult>();
  for (const entry of entries) {
    if (entry.type !== "playtest") continue;
    results.delete(entry.id);
    results.set(entry.id, entry);
  }
  return [...results.values()].reverse();
}
