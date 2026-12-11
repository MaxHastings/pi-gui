import type { SessionRunOutcome, SessionTranscriptMessage } from "@pi-gui/session-driver";
import type {
  ProjectSuggestionContext,
  ProjectSuggestionSource,
} from "../../../contracts/code-suggestion";
import {
  projectTextExcerpt as excerpt,
  readProjectCheckoutEvidence,
} from "./project-checkout-evidence";

export async function buildProjectSuggestionContext(
  workspacePath: string,
  source: ProjectSuggestionSource,
  projectGoal: string,
  messages: readonly SessionTranscriptMessage[],
  activeAssistantId?: string,
  isRunning = false,
  queued: readonly string[] = [],
  lastRunOutcome?: SessionRunOutcome,
): Promise<ProjectSuggestionContext> {
  const userRequests = messages.filter((message) => message.role === "user" && message.text.trim());
  const requestIndex = isRunning ? activeRequestIndex(messages) : -1;
  const inProgressRequest = requestIndex >= 0 ? messages[requestIndex] : undefined;
  const steeringAmendments = inProgressRequest
    ? messages
        .slice(requestIndex + 1)
        .filter(({ steering }) => steering)
        .map(({ text }) => text)
    : [];
  const completed = inProgressRequest ? messages.slice(0, requestIndex) : messages;
  const recentReply = completed
    .filter(
      (message) =>
        message.role === "assistant" && message.id !== activeAssistantId && message.text.trim(),
    )
    .at(-1);
  const before = recentReply ? completed.slice(0, completed.lastIndexOf(recentReply)) : completed;
  const recentRequest = before
    .filter((message) => message.role === "user" && message.text.trim())
    .at(-1);
  const recentFeedback = userRequests
    .filter(
      ({ text, steering }) =>
        !steering &&
        !/^(?:yes|yep|yeah|no|ok(?:ay)?|sure|thanks|continue|go ahead|go for it|do it|please do)[.!]?$/i.test(
          text.trim(),
        ) &&
        !text.startsWith("Implement this approved proposal."),
    )
    .at(-1);
  const evidence = await readProjectCheckoutEvidence(workspacePath, source.location);
  return {
    ...source,
    ...(projectGoal ? { projectGoal } : {}),
    ...(recentRequest ? { recentRequest: excerpt(recentRequest.text, 450) } : {}),
    ...(recentReply ? { recentReply: excerpt(recentReply.text, 800) } : {}),
    ...(recentFeedback && recentFeedback !== recentRequest && recentFeedback !== inProgressRequest
      ? { recentFeedback: excerpt(recentFeedback.text, 350) }
      : {}),
    ...(!isRunning && lastRunOutcome ? { lastRunOutcome } : {}),
    ...(inProgressRequest ? { inProgressRequest: excerpt(inProgressRequest.text, 700) } : {}),
    ...(steeringAmendments.length
      ? {
          steeringAmendments: steeringAmendments.slice(-5).map((text) => excerpt(text, 320)),
        }
      : {}),
    ...(queued.length
      ? { queuedRequests: queued.slice(0, 5).map((text) => excerpt(text, 320)) }
      : {}),
    ...evidence,
  };
}

function activeRequestIndex(
  messages: readonly {
    readonly kind: string;
    readonly role?: string;
    readonly text?: string;
    readonly steering?: true;
  }[],
): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    const text = message?.text?.trim();
    if (
      message?.kind === "message" &&
      message.role === "user" &&
      !message.steering &&
      text &&
      !/^continue[.!]?$/i.test(text)
    )
      return index;
  }
  return -1;
}
