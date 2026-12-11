import type {
  CodeSuggestion,
  CodeSuggestionPlanResult,
  CodeSuggestionResult,
  SuggestionChoice,
  SuggestionContext,
  SuggestionSource,
  SuggestionBuildStep,
} from "./code-suggestion";
import type { SessionRef } from "@pi-gui/session-driver/types";

export interface PlaytestResult {
  readonly type: "playtest";
  readonly id: string;
  readonly suggestion: CodeSuggestion;
  readonly step: SuggestionBuildStep;
  readonly result: "works" | "still-broken" | "inconclusive";
}

export interface SavedSuggestionStep {
  readonly type: "saved-step";
  readonly id: string;
  readonly action: "build" | "playtest";
  readonly source: SuggestionSource;
  readonly suggestion: CodeSuggestion;
  readonly choices: readonly SuggestionChoice[];
  readonly step: SuggestionBuildStep;
  readonly continuePlaytestId?: string;
}

export type SuggestionInteraction =
  | PlaytestResult
  | SavedSuggestionStep
  | { readonly type: "dismissed-step"; readonly id: string }
  | { readonly type: "picked"; readonly suggestion: CodeSuggestion }
  | {
      readonly type: "answered";
      readonly choice: SuggestionChoice;
      readonly previousAnswer?: string;
    }
  | { readonly type: "back" | "smaller" | "larger" }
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
  | { readonly type: "separate-starting"; readonly commit: string }
  | {
      readonly type: "sent";
      readonly route: "build" | "draft" | "queue" | "separate" | "repair";
      readonly text: string;
      readonly savedStepId?: string;
      readonly continuedPlaytestId?: string;
      readonly child?: SessionRef;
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
    if (entry.type === "dismissed-step" && results.get(entry.id)?.result === "still-broken") {
      results.delete(entry.id);
    }
    if (entry.type !== "playtest") continue;
    results.delete(entry.id);
    results.set(entry.id, entry);
  }
  return [...results.values()].reverse();
}

export function resumablePassedPlaytest(entries: readonly SuggestionHistoryEntry[]) {
  const passed = latestPlaytestResults(entries).find(({ result }) => result === "works");
  if (
    passed &&
    !entries.some(
      (entry) =>
        (entry.type === "sent" && entry.continuedPlaytestId === passed.id) ||
        (entry.type === "dismissed-step" && entry.id === passed.id),
    )
  )
    return passed;
}

export function savedSuggestionSteps(entries: readonly SuggestionHistoryEntry[]) {
  const saved = new Map<string, SavedSuggestionStep>();
  for (const entry of entries) {
    if (entry.type === "saved-step") saved.set(entry.id, entry);
    if (entry.type === "dismissed-step" || entry.type === "playtest") saved.delete(entry.id);
    if (entry.type === "sent" && entry.savedStepId) saved.delete(entry.savedStepId);
    if (entry.type === "sent" && entry.continuedPlaytestId) saved.delete(entry.continuedPlaytestId);
  }
  return [...saved.values()].reverse();
}
