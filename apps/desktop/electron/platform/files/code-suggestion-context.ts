import type {
  CodeLocation,
  CodeSuggestion,
  CodeSuggestionRequest,
} from "../../../contracts/code-suggestion";
import { readWorkspaceFile } from "./app-store-files";

const MAX_EXCERPT_CHARS = 1_600;

interface Excerpt extends CodeLocation {
  readonly startLine: number;
  readonly text: string;
}

export async function buildCodeSuggestionPrompt(
  workspacePath: string,
  request: CodeSuggestionRequest,
  projectGoal = "",
): Promise<string | null> {
  const preview = await readWorkspaceFile(workspacePath, request.path);
  const lines = preview.content.split("\n");
  if (preview.binary || lines[request.line - 1] !== request.codeLine) return null;
  const anchor = excerpt(lines, request, 4, Math.min(request.endLine, request.line + 12));
  return JSON.stringify({
    anchor,
    endLine: request.endLine,
    ...(projectGoal ? { projectGoal } : {}),
    ...(request.symbol ? { symbol: request.symbol } : {}),
  });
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

export function parseCodeSuggestion(text: string): CodeSuggestion | null {
  const raw = text.trim();
  const json = /^\x60\x60\x60(?:json)?\s*([\s\S]*?)\s*\x60\x60\x60$/i.exec(raw)?.[1] ?? raw;
  const value: unknown = JSON.parse(json);
  if (value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("The model returned an invalid suggestion.");
  const fields = value as Record<string, unknown>;
  const required = (key: string, max: number) => {
    const field = fields[key];
    if (typeof field !== "string" || !field.trim() || field.trim().length > max)
      throw new Error("The model returned an invalid suggestion.");
    return field.trim();
  };
  return {
    title: required("title", 90),
    description: required("description", 320),
  };
}
