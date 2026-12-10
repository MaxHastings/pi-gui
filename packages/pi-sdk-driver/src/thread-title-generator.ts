import type { SessionModelSelection, WorkspaceRef } from "@pi-gui/session-driver";
import { completeInMemory } from "./in-memory-completion.js";

export interface GenerateThreadTitleOptions {
  readonly prompt: string;
  readonly model?: SessionModelSelection;
  readonly thinkingLevel?: string;
  readonly signal?: AbortSignal;
}

interface ThreadTitleGeneratorDeps {
  readonly agentDir: string;
}

const MAX_THREAD_TITLE_LENGTH = 36;
const THREAD_TITLE_SYSTEM_PROMPT = [
  "You generate concise UI thread titles for a coding assistant.",
  "Return only the title text.",
  "Keep it short, usually 2 to 5 words.",
  "Use the same language as the source message.",
  "Preserve ticket IDs exactly.",
  "No markdown, quotes, labels, or trailing punctuation.",
].join("\n");

export async function generateThreadTitle(
  workspace: WorkspaceRef,
  options: GenerateThreadTitleOptions,
  deps: ThreadTitleGeneratorDeps,
): Promise<string | null> {
  const prompt = options.prompt.trim();
  if (!prompt || options.signal?.aborted) {
    return null;
  }

  const response = await completeInMemory(
    workspace,
    {
      ...options,
      prompt: buildTitlePrompt(prompt),
      systemPrompt: THREAD_TITLE_SYSTEM_PROMPT,
    },
    deps,
  );
  return response === null ? null : normalizeThreadTitle(response);
}

function buildTitlePrompt(prompt: string): string {
  return [
    "Generate a short UI thread title for the user's first message.",
    "Return only the title.",
    "",
    "<user_message>",
    prompt,
    "</user_message>",
  ].join("\n");
}

function normalizeThreadTitle(title: string): string | null {
  let normalized = title.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return null;
  }

  normalized = normalized.replace(/^title\s*:\s*/i, "").trim();
  normalized = stripWrappingQuotes(normalized);
  normalized = normalized.replace(/[.?!,:;]+$/g, "").trim();
  if (!normalized) {
    return null;
  }

  if (normalized.length > MAX_THREAD_TITLE_LENGTH) {
    normalized = `${normalized.slice(0, MAX_THREAD_TITLE_LENGTH - 3).trimEnd()}...`;
  }

  return normalized || null;
}

function stripWrappingQuotes(value: string): string {
  let current = value.trim();
  while (current.length >= 2) {
    const first = current[0];
    const last = current[current.length - 1];
    if (
      (first === '"' && last === '"') ||
      (first === "'" && last === "'") ||
      (first === "`" && last === "`")
    ) {
      current = current.slice(1, -1).trim();
      continue;
    }
    break;
  }
  return current;
}
