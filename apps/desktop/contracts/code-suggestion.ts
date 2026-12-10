export interface CodeLocation {
  readonly path: string;
  readonly line: number;
}

export interface CodeSuggestionRequest extends CodeLocation {
  readonly workspaceId: string;
  readonly endLine: number;
  readonly codeLine: string;
  readonly symbol?: string;
  readonly selection?: { readonly startColumn: number; readonly endColumn: number };
}

export interface CodeSuggestionContext {
  readonly anchor: CodeLocation & { readonly startLine: number; readonly text: string };
  readonly endLine: number;
  readonly projectGoal?: string;
  readonly symbol?: string;
  readonly truncated?: true;
}

export const CODE_SUGGESTION_SCOPES = ["small", "medium", "big"] as const;

export type CodeSuggestionScope = (typeof CODE_SUGGESTION_SCOPES)[number];

export interface CodeSuggestion {
  readonly scope: CodeSuggestionScope;
  readonly title: string;
  readonly description: string;
}

export type CodeSuggestionResult = (
  | { readonly state: "suggestion"; readonly suggestions: readonly CodeSuggestion[] }
  | { readonly state: "none" }
  | { readonly state: "unavailable"; readonly message: string }
) & { readonly context?: CodeSuggestionContext };

export type GetCodeSuggestion = (
  request: Omit<CodeSuggestionRequest, "workspaceId">,
) => Promise<CodeSuggestionResult>;

export const MAX_PROJECT_GOAL_LENGTH = 400;

export interface SuggestionProjectGoal {
  readonly text: string;
  readonly revision: string;
}

export interface SaveSuggestionProjectGoal {
  readonly workspaceId: string;
  readonly text: string;
  readonly revision: string;
}

export interface SuggestionChoice {
  readonly question: string;
  readonly answer: string;
}

export interface CodeSuggestionPlanRequest {
  readonly sessionId: string;
  readonly source: CodeSuggestionRequest;
  readonly suggestion: CodeSuggestion;
  readonly choices: readonly SuggestionChoice[];
}

export const MAX_SUGGESTION_STEP_LENGTH = 240;

export interface SuggestionBuildStep {
  readonly outcome: string;
  readonly work: string;
  readonly verify: string;
}

export type CodeSuggestionPlanResult =
  | { readonly state: "question"; readonly question: string; readonly options: readonly string[] }
  | { readonly state: "ready"; readonly step: SuggestionBuildStep }
  | { readonly state: "unavailable"; readonly message: string };

export interface BuildCodeSuggestionRequest extends CodeSuggestionPlanRequest {
  readonly step: SuggestionBuildStep;
}
