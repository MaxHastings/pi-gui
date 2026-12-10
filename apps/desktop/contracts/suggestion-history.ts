import type {
  CodeSuggestion,
  CodeSuggestionPlanResult,
  CodeSuggestionResult,
  SuggestionChoice,
  SuggestionContext,
  SuggestionSource,
} from "./code-suggestion";

export type SuggestionInteraction =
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
      readonly route: "build" | "draft" | "queue" | "separate";
      readonly text: string;
    }
  | { readonly type: "queue-cancelled" | "queue-failed"; readonly messageId: string }
  | { readonly type: "draft-cleared" }
  | { readonly type: "build-failed"; readonly message: string };

export type SuggestionHistoryEntry = SuggestionHistoryEvent & {
  readonly runId: string;
  readonly at: string;
};
