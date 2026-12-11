import {
  SUGGESTION_AVAILABILITIES,
  MAX_SUGGESTION_SCOPE_LENGTH,
  MAX_SUGGESTION_STEP_LENGTH,
  type CodeLocation,
  type SuggestionCard,
  type ProjectWorkflowRecommendation,
  type CodeSuggestionContext,
  type CodeSuggestionExcerpt,
  type CodeSuggestionRequest,
  type CodeSuggestionPlanResult,
  type SuggestionChoice,
  type MessageSuggestionContext,
  type MessageSuggestionSource,
} from "../../../contracts/code-suggestion";
import { dirname, extname } from "node:path/posix";
import { listWorkspaceFiles, readWorkspaceFile } from "./app-store-files";

const MAX_EXCERPT_CHARS = 2_400;
const MAX_SELECTION_CHARS = 1_600;
const MAX_FULL_FILE_BYTES = 4_096;
const MAX_RELATED_FILES = 12;
const DECLARATION =
  /\b(?:class|def|enum|fn|func|function|impl|interface|record|struct|trait|type)\s+([\p{ID_Start}_$][\p{ID_Continue}$]*)/u;

export async function buildCodeSuggestionContext(
  workspacePath: string,
  request: CodeSuggestionRequest,
  projectGoal = "",
  includeRelatedSource = true,
): Promise<CodeSuggestionContext | null> {
  const preview = await readWorkspaceFile(workspacePath, request.path);
  const lines = preview.content.split("\n");
  if (preview.binary || lines[request.line - 1] !== request.codeLine) return null;
  const selection = request.selection && selectedExcerpt(lines, request, request.selection);
  if (request.selection && !selection) return null;

  const fullFile = !preview.truncated && preview.sizeBytes <= MAX_FULL_FILE_BYTES;
  const { start, end, symbol } = enclosingSource(lines, request);
  const surrounding = fullFile
    ? { path: request.path, line: request.line, startLine: 1, text: preview.content }
    : excerpt(lines, request, start, end, MAX_EXCERPT_CHARS);
  const anchor = selection ? selection.anchor : surrounding;
  const relatedSource =
    includeRelatedSource && !fullFile && symbol
      ? await findRelatedSource(workspacePath, request.path, lines, symbol, start, end)
      : undefined;
  return {
    anchor,
    endLine: anchor.startLine + anchor.text.split("\n").length - 1,
    ...(selection ? { surroundingSource: surrounding } : {}),
    ...(selection?.truncated ? { truncated: true } : {}),
    ...(fullFile ? { fullFile: true } : {}),
    ...(relatedSource ? { relatedSource } : {}),
    ...(projectGoal ? { projectGoal } : {}),
    ...(symbol ? { symbol } : {}),
  };
}

function enclosingSource(lines: readonly string[], request: CodeSuggestionRequest) {
  const target = request.line - 1;
  const maxEnd = Math.min(lines.length, target + 38);
  const lastSelected = Math.min(request.endLine, maxEnd);
  const range = { start: Math.max(0, target - 10), end: Math.min(maxEnd, lastSelected + 12) };
  for (let start = target; start >= Math.max(0, target - 34); start -= 1) {
    const line = lines[start] ?? "";
    const declaration = DECLARATION.exec(line);
    if (!declaration) continue;
    // For indentation-based definitions and brace blocks, a dedented line or closing
    // brace bounds the definition. Stop after a small window for longer constructs.
    const indent = line.search(/\S/);
    let end = start + 1;
    while (end < maxEnd) {
      const next = lines[end] ?? "";
      const nextIndent = next.search(/\S/);
      if (nextIndent >= 0 && nextIndent <= indent) {
        if (next.trimStart().startsWith("}")) end += 1;
        break;
      }
      end += 1;
    }
    if (end > target) {
      return {
        start: Math.max(0, start - 3),
        end: Math.max(lastSelected, end),
        symbol: request.symbol ?? declaration[1],
      };
    }
  }
  return { ...range, symbol: request.symbol };
}

async function findRelatedSource(
  workspacePath: string,
  sourcePath: string,
  sourceLines: readonly string[],
  symbol: string,
  start: number,
  end: number,
): Promise<CodeSuggestionExcerpt | undefined> {
  if (!/^[\p{ID_Start}_$][\p{ID_Continue}$]{0,127}$/u.test(symbol)) return;
  const escaped = symbol.replaceAll("$", () => String.raw`\$`);
  const reference = new RegExp(`(?<![\\p{ID_Continue}$])${escaped}(?![\\p{ID_Continue}$])`, "u");
  const local = sourceLines.findIndex((line, index) => index >= end && reference.test(line));
  if (local >= 0) return relatedExcerpt(sourceLines, sourcePath, local, end);

  const extension = extname(sourcePath);
  if (!/^\.[a-z][a-z0-9]{0,7}$/i.test(extension)) return;
  const isTest = (file: string) => /(?:^|[/. _-])(?:tests?|specs?)(?:[/. _-]|$)/i.test(file);
  const sourceDirectory = dirname(sourcePath);
  const files = await listWorkspaceFiles(workspacePath).catch(() => []);
  const candidates = files
    .filter(
      (file) =>
        file !== sourcePath &&
        extname(file) === extension &&
        (dirname(file) === sourceDirectory || isTest(file)),
    )
    .sort((left, right) => Number(isTest(right)) - Number(isTest(left)))
    .slice(0, MAX_RELATED_FILES);
  const previews = await Promise.allSettled(
    candidates.map((file) => readWorkspaceFile(workspacePath, file)),
  );
  for (const preview of previews) {
    if (preview.status !== "fulfilled" || preview.value.binary) continue;
    const lines = preview.value.content.split("\n");
    const index = lines.findIndex((line) => reference.test(line));
    if (index >= 0) return relatedExcerpt(lines, preview.value.path, index);
  }

  const earlierLines = sourceLines.slice(0, start);
  const earlier = earlierLines.findIndex((line) => reference.test(line));
  if (earlier >= 0) return relatedExcerpt(earlierLines, sourcePath, earlier);
}

function relatedExcerpt(lines: readonly string[], path: string, index: number, floor = 0) {
  return excerpt(lines, { path, line: index + 1 }, Math.max(floor, index - 3), index + 5, 700);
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
    text += row.slice(from, Math.min(to, from + MAX_SELECTION_CHARS + 1 - text.length));
    if (text.length > MAX_SELECTION_CHARS) break;
  }

  const clipped = text.slice(0, MAX_SELECTION_CHARS);
  if (!clipped.trim()) return null;
  return {
    anchor: { path, line, startLine: line, text: clipped },
    endLine: line + clipped.split("\n").length - 1,
    ...(text.length > MAX_SELECTION_CHARS ? { truncated: true } : {}),
  };
}

function excerpt(
  lines: readonly string[],
  location: CodeLocation,
  first: number,
  end: number,
  budget: number,
): CodeSuggestionExcerpt {
  const last = Math.min(lines.length, end);
  const perLine = Math.max(1, Math.floor(budget / Math.max(1, last - first)) - 1);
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

export function buildMessageSuggestionContext(
  text: string,
  source: MessageSuggestionSource,
  projectGoal: string,
): MessageSuggestionContext | null {
  if (source.end > text.length) return null;
  const budget = MAX_EXCERPT_CHARS;
  let passage = text.slice(source.start, Math.min(source.end, source.start + budget + 1)).trim();
  if (!passage) return null;
  if (source.includeFollowing && passage.length < budget) {
    // A heading identifies the topic. Include its immediately following block if it
    // has one, without crossing into another heading or importing the entire reply.
    const following = text.slice(source.end, source.end + budget).trimStart();
    const block = following.split(/\r?\n[ \t]*\r?\n/, 1)[0]?.trim();
    if (block && !/^#{1,6}\s|^`{3}|^~{3}/.test(block)) passage += `\n\n${block}`;
  }
  return {
    kind: "message",
    passage: passage.slice(0, budget).trimEnd(),
    ...(passage.length > budget || source.end - source.start > budget ? { truncated: true } : {}),
    ...(projectGoal ? { projectGoal } : {}),
  };
}

function parseModelJson(text: string): unknown {
  const raw = text.trim();
  const json = /^\x60\x60\x60(?:json)?\s*([\s\S]*?)\s*\x60\x60\x60$/i.exec(raw)?.[1] ?? raw;
  return JSON.parse(json) as unknown;
}

export function parseSuggestionResponse(
  text: string,
  includeWorkflowRecommendation: boolean,
  options: SuggestionParseOptions,
) {
  const value = parseModelJson(text);
  if (
    includeWorkflowRecommendation &&
    value &&
    typeof value === "object" &&
    "suggestions" in value
  ) {
    const { suggestions, recommendation } = value as Record<string, unknown>;
    const { action, reason } =
      recommendation && typeof recommendation === "object"
        ? (recommendation as Record<string, unknown>)
        : {};
    const workflowRecommendation: ProjectWorkflowRecommendation | undefined =
      (action === "build" || action === "fix" || action === "clean") &&
      typeof reason === "string" &&
      reason.trim() &&
      reason.trim().length <= 180
        ? { action, reason: reason.trim() }
        : undefined;
    return { suggestions: decodeSuggestionCards(suggestions, options), workflowRecommendation };
  }
  return { suggestions: decodeSuggestionCards(value, options) };
}

type SuggestionParseOptions = {
  readonly includeAvailability?: boolean;
  readonly allowManualChecks?: boolean;
  readonly excludedTitles?: readonly string[];
  readonly maintenance?: boolean;
};

function decodeSuggestionCards(
  value: unknown,
  options: SuggestionParseOptions,
): readonly SuggestionCard[] {
  if (value === null || (Array.isArray(value) && value.length === 0)) return [];
  if (!Array.isArray(value)) {
    throw new Error("The model returned invalid suggestions.");
  }

  const suggestions: SuggestionCard[] = [];
  let validEntry = false;
  const titles = new Set(options.excludedTitles?.map((title) => title.trim().toLowerCase()));
  for (const entry of value as unknown[]) {
    if (!entry || typeof entry !== "object") continue;
    const {
      title,
      description,
      availability: rawAvailability,
      plan: rawPlan,
      maintenance: rawMaintenance,
    } = entry as Record<string, unknown>;
    if (typeof title !== "string" || typeof description !== "string") continue;
    if (rawAvailability === "try-now" && options.allowManualChecks === false) continue;
    const maintenance =
      options.maintenance && (rawMaintenance === "repair" || rawMaintenance === "prevent")
        ? rawMaintenance
        : undefined;
    if (options.maintenance && !maintenance) continue;
    const cleanTitle = title.trim();
    const cleanDescription = description.trim();
    if (!cleanTitle || cleanTitle.length > 90 || !cleanDescription || cleanDescription.length > 320)
      continue;
    validEntry = true;
    if (titles.has(cleanTitle.toLowerCase())) continue;
    titles.add(cleanTitle.toLowerCase());
    const availability = (
      rawAvailability === "try-now" ? options.allowManualChecks : options.includeAvailability
    )
      ? SUGGESTION_AVAILABILITIES.find((candidate) => candidate === rawAvailability)
      : undefined;
    const plan = decodeSuggestionPlan(rawPlan ?? { state: "ready", step: entry }, []);
    suggestions.push({
      title: cleanTitle,
      description: cleanDescription,
      ...(availability ? { availability } : {}),
      ...(maintenance ? { maintenance } : {}),
      ...(plan ? { plan } : {}),
    });
    if (suggestions.length === 3) break;
  }
  if (!validEntry) {
    throw new Error("The model returned invalid suggestions.");
  }
  return suggestions;
}

export function parseSuggestionPlan(
  response: string,
  choices: readonly SuggestionChoice[],
): Exclude<CodeSuggestionPlanResult, { state: "unavailable" }> {
  const plan = decodeSuggestionPlan(parseModelJson(response), choices);
  if (!plan) throw new Error("The model returned an invalid next step.");
  return plan;
}

function decodeSuggestionPlan(
  value: unknown,
  choices: readonly SuggestionChoice[],
): SuggestionCard["plan"] {
  const validText = (value: unknown, maxLength = 150): value is string =>
    typeof value === "string" &&
    Boolean(value.trim()) &&
    value.length <= maxLength &&
    !/[\r\n]/.test(value);
  if (value && typeof value === "object" && "state" in value) {
    if (value.state === "question" && "question" in value && "options" in value) {
      const question = value.question;
      const options: unknown = value.options;
      const normalize = (text: string) =>
        text
          .trim()
          .toLowerCase()
          .replace(/[?.!]$/, "");
      if (
        validText(question) &&
        Array.isArray(options) &&
        (options.length === 2 || options.length === 3) &&
        options.every((option) => validText(option)) &&
        new Set(options.map(normalize)).size === options.length &&
        !choices.some((choice) => normalize(choice.question) === normalize(question))
      ) {
        return {
          state: "question",
          question: question.trim(),
          options: options.map((option) => option.trim()),
        };
      }
    }
    if (
      value.state === "blocked" &&
      "prerequisite" in value &&
      validText(value.prerequisite, MAX_SUGGESTION_STEP_LENGTH)
    ) {
      return { state: "blocked", prerequisite: value.prerequisite.trim() };
    }
    if (
      value.state === "ready" &&
      "step" in value &&
      value.step &&
      typeof value.step === "object"
    ) {
      const { outcome, work, verify, assumption } = value.step as Record<string, unknown>;
      if (
        validText(outcome, MAX_SUGGESTION_STEP_LENGTH) &&
        validText(work, MAX_SUGGESTION_SCOPE_LENGTH) &&
        validText(verify, MAX_SUGGESTION_STEP_LENGTH)
      ) {
        return {
          state: "ready",
          step: {
            outcome: outcome.trim(),
            work: work.trim(),
            verify: verify.trim(),
            ...(validText(assumption, MAX_SUGGESTION_STEP_LENGTH)
              ? { assumption: assumption.trim() }
              : {}),
          },
        };
      }
    }
  }
  return undefined;
}
