export interface CodeLocation {
  readonly path: string;
  readonly line: number;
}

export interface CodeSuggestionRequest extends CodeLocation {
  readonly workspaceId: string;
  readonly endLine: number;
  readonly codeLine: string;
  readonly symbol?: string;
  readonly related: readonly CodeLocation[];
}

export interface CodeSuggestion {
  readonly title: string;
  readonly trial: string;
  readonly learn: string;
}

export type CodeSuggestionResult =
  | { readonly state: "suggestion"; readonly suggestion: CodeSuggestion }
  | { readonly state: "none" }
  | { readonly state: "unavailable"; readonly message: string };

export type GetCodeSuggestion = (
  request: Omit<CodeSuggestionRequest, "workspaceId">,
) => Promise<CodeSuggestionResult>;
