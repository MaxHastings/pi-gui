import type { SessionTranscriptMessage } from "@pi-gui/session-driver";
import type { ProjectSuggestionSource, WorkflowIntent } from "./code-suggestion";

export type SuggestionAction =
  | { readonly action: "discover"; readonly source: ProjectSuggestionSource }
  | { readonly action: "another" | "start"; readonly messageId: string };

const requests: Record<WorkflowIntent, string> = {
  "next-step": "What’s one useful capability to add next?",
  maintain: "What’s one concrete thing worth fixing, and what did you observe?",
};

const replyFromContext = "Inspect the relevant files with read-only tools, then reply briefly.";

export function suggestionPrompt(intent: WorkflowIntent, context: readonly string[]) {
  return [requests[intent], replyFromContext, ...context].join("\n\n");
}

const anotherRequest =
  "Give me another recommendation for the same scope using the context we already have.";
export const anotherSuggestionPrompt = `${anotherRequest}\n\nUse read-only tools if you need more evidence.`;

export const trySuggestionPrompt =
  "Try the recommendation in your last reply. Check that it still applies before editing. If there’s no concrete recommendation yet, tell me what you need.";

type SuggestionTranscriptItem =
  | SessionTranscriptMessage
  | { readonly kind: "tool" | "summary" | "activity" | "card" | "custom" | "pin" };

export function latestSuggestionTurn(transcript: readonly SuggestionTranscriptItem[]) {
  let reply: SessionTranscriptMessage | undefined;
  for (let index = transcript.length - 1; index >= 0; index--) {
    const item = transcript[index];
    if (!item || item.kind !== "message") continue;
    if (item.role === "assistant" && item.text.trim()) reply ??= item;
    if (item.role !== "user") continue;
    const request = item.text.split("\n", 1)[0];
    if (
      request !== requests["next-step"] &&
      request !== requests.maintain &&
      request !== anotherRequest
    )
      return;
    return {
      prompt: item,
      reply,
      retry:
        !reply || reply.incomplete === true || reply.text.trimStart().startsWith("<tool_call>"),
    };
  }
}
