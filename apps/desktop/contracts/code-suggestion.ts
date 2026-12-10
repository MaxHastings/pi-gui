export interface CodeLocation {
  readonly path: string;
  readonly line: number;
}

export interface CodeSuggestionRequest extends CodeLocation {
  readonly workspaceId: string;
  readonly endLine: number;
  readonly codeLine: string;
  readonly symbol?: string;
}

export interface CodeSuggestion {
  readonly title: string;
  readonly description: string;
}

export type CodeSuggestionResult =
  | { readonly state: "suggestion"; readonly suggestion: CodeSuggestion }
  | { readonly state: "none" }
  | { readonly state: "unavailable"; readonly message: string };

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
