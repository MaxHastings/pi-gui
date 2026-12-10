import {
  CODE_SUGGESTION_SCOPES,
  type CodeLocation,
  type CodeSuggestion,
  type CodeSuggestionContext,
  type CodeSuggestionRequest,
  type CodeSuggestionScope,
} from "../../../contracts/code-suggestion";
import { readWorkspaceFile } from "./app-store-files";

const MAX_EXCERPT_CHARS = 1_600;

interface Excerpt extends CodeLocation {
  readonly startLine: number;
  readonly text: string;
}

export async function buildCodeSuggestionContext(
  workspacePath: string,
  request: CodeSuggestionRequest,
  projectGoal = "",
): Promise<CodeSuggestionContext | null> {
  const preview = await readWorkspaceFile(workspacePath, request.path);
  const lines = preview.content.split("\n");
  if (preview.binary || lines[request.line - 1] !== request.codeLine) return null;

  if (request.selection) {
    const selection = selectedExcerpt(lines, request, request.selection);
    return selection ? { ...selection, ...(projectGoal ? { projectGoal } : {}) } : null;
  }

  const anchor = excerpt(lines, request, 4, Math.min(request.endLine, request.line + 12));
  return {
    anchor,
    endLine: anchor.startLine + anchor.text.split("\n").length - 1,
    ...(projectGoal ? { projectGoal } : {}),
    ...(request.symbol ? { symbol: request.symbol } : {}),
  };
}

function selectedExcerpt(
  lines: readonly string[],
  request: CodeSuggestionRequest,
  { startColumn, endColumn }: NonNullable<CodeSuggestionRequest["selection"]>,
): CodeSuggestionContext | null {
  const { path, line, endLine } = request;
  const last = lines[endLine - 1];
  if (last === undefined || startColumn > request.codeLine.length || endColumn > last.length) {
    return null;
  }

  let text = "";
  for (let current = line; current <= endLine; current += 1) {
    const row = lines[current - 1] ?? "";
    const from = current === line ? startColumn : 0;
    const to = current === endLine ? endColumn : row.length;
    if (current > line) text += "\n";
    text += row.slice(from, Math.min(to, from + MAX_EXCERPT_CHARS + 1 - text.length));
    if (text.length > MAX_EXCERPT_CHARS) break;
  }

  const clipped = text.slice(0, MAX_EXCERPT_CHARS);
  if (!clipped.trim()) return null;
  return {
    anchor: { path, line, startLine: line, text: clipped },
    endLine: line + clipped.split("\n").length - 1,
    ...(text.length > MAX_EXCERPT_CHARS ? { truncated: true } : {}),
  };
}

function excerpt(
  lines: readonly string[],
  location: CodeLocation,
  padding: number,
  endLine: number,
): Excerpt {
  const first = Math.max(0, location.line - 1 - padding);
  const last = Math.min(lines.length, endLine + padding);
  // Include the target even when preceding lines are unusually long.
  const perLine = Math.floor(MAX_EXCERPT_CHARS / Math.max(1, last - first));
  return {
    path: location.path,
    line: location.line,
    startLine: first + 1,
    text: lines
      .slice(first, last)
      .map((line) => line.slice(0, perLine))
      .join("\n"),
  };
}

export function parseCodeSuggestions(text: string): readonly CodeSuggestion[] {
  const raw = text.trim();
  const json = /^\x60\x60\x60(?:json)?\s*([\s\S]*?)\s*\x60\x60\x60$/i.exec(raw)?.[1] ?? raw;
  const value: unknown = JSON.parse(json);
  if (value === null || (Array.isArray(value) && value.length === 0)) return [];
  if (!Array.isArray(value) || value.length > CODE_SUGGESTION_SCOPES.length) {
    throw new Error("The model returned invalid suggestions.");
  }

  const byScope = new Map<CodeSuggestionScope, CodeSuggestion>();
  for (const entry of value as unknown[]) {
    if (!entry || typeof entry !== "object") continue;
    const { scope, title, description } = entry as Record<string, unknown>;
    if (scope !== "small" && scope !== "medium" && scope !== "big") continue;
    if (byScope.has(scope) || typeof title !== "string" || typeof description !== "string")
      continue;
    const cleanTitle = title.trim();
    const cleanDescription = description.trim();
    if (!cleanTitle || cleanTitle.length > 90 || !cleanDescription || cleanDescription.length > 320)
      continue;
    byScope.set(scope, { scope, title: cleanTitle, description: cleanDescription });
  }
  if (!byScope.size) throw new Error("The model returned invalid suggestions.");
  return CODE_SUGGESTION_SCOPES.flatMap((scope) => byScope.get(scope) ?? []);
}
