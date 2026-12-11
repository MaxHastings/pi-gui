import type { SessionTranscriptMessage } from "@pi-gui/session-driver";
import { expect, test } from "@playwright/test";
import { latestSuggestionTurn, SUGGESTION_MESSAGE_TAGS } from "../../contracts/suggestion-turn";

function message(role: "user" | "assistant", text: string): SessionTranscriptMessage {
  return { kind: "message", id: role, role, text, createdAt: "2026-01-01T00:00:00Z" };
}

test("printed tool calls offer retry while tagged turns with arbitrary wording remain actionable", () => {
  const prompt = {
    ...message("user", "A custom Build prompt"),
    messageTag: SUGGESTION_MESSAGE_TAGS["next-step"],
  };
  const rawReply = message("assistant", "  <tool_call>\n<function=read>\n</tool_call>");
  expect(latestSuggestionTurn([prompt, rawReply])?.retry).toBe(true);

  const reply = message("assistant", "Add a keyboard shortcut to reopen the last file.");
  const previousRequest = {
    ...message("user", "A custom follow-up"),
    messageTag: SUGGESTION_MESSAGE_TAGS.another,
  };
  expect(latestSuggestionTurn([previousRequest, reply])?.retry).toBe(false);
  expect(latestSuggestionTurn([message("user", prompt.text), reply])).toBeUndefined();
});
