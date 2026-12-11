import type { SessionTranscriptMessage } from "@pi-gui/session-driver";
import { expect, test } from "@playwright/test";
import {
  latestSuggestionTurn,
  suggestionDiscoveryRequest,
  SUGGESTION_MESSAGE_TAGS,
} from "../../contracts/suggestion-turn";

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

test("a handoff does not recover an unrelated request from before the latest fresh context", () => {
  const earlier = {
    ...message("user", "Prior task"),
    messageTag: SUGGESTION_MESSAGE_TAGS.maintain,
  };
  const followUp = {
    ...message("user", "Different suggestion"),
    messageTag: SUGGESTION_MESSAGE_TAGS.another,
  };
  const divider = { kind: "summary", freshContext: true } as const;
  expect(suggestionDiscoveryRequest([earlier, divider, followUp], 2)).toBeUndefined();
  expect(latestSuggestionTurn([earlier, divider])).toBeUndefined();
});
