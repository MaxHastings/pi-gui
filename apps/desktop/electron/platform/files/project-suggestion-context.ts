import type { SessionRunOutcome, SessionTranscriptMessage } from "@pi-gui/session-driver";
import { PLAYTEST_REPAIR_INTRO } from "../../../contracts/code-suggestion";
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
  const latestRequest = isRunning ? userRequests.at(-1) : undefined;
  // Assistant messages between tool calls can finish while the user's request is still running.
  const inProgressRequest =
    latestRequest && /^continue[.!]?$/i.test(latestRequest.text.trim())
      ? (userRequests.filter((message) => !/^continue[.!]?$/i.test(message.text.trim())).at(-1) ??
        latestRequest)
      : latestRequest;
  const completed = inProgressRequest
    ? messages.slice(0, messages.lastIndexOf(inProgressRequest))
    : messages;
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
      ({ text }) =>
        !/^(?:yes|yep|yeah|no|ok(?:ay)?|sure|thanks|continue|go ahead|go for it|do it|please do)[.!]?$/i.test(
          text.trim(),
        ) &&
        !text.trim().startsWith(PLAYTEST_REPAIR_INTRO) &&
        !/^(Implement the agreed next step only\.|Investigate the agreed issue only\.|Complete this independent task in this checkout only\.)/.test(
          text.trim(),
        ),
    )
    .at(-1);
  const evidence = await readProjectCheckoutEvidence(workspacePath);
  return {
    ...source,
    ...(projectGoal ? { projectGoal } : {}),
    ...(recentRequest ? { recentRequest: excerpt(recentRequest.text, 700) } : {}),
    ...(recentReply ? { recentReply: excerpt(recentReply.text, 1_400) } : {}),
    ...(recentFeedback && recentFeedback !== recentRequest && recentFeedback !== inProgressRequest
      ? { recentFeedback: excerpt(recentFeedback.text, 500) }
      : {}),
    ...(!isRunning && lastRunOutcome ? { lastRunOutcome } : {}),
    ...(inProgressRequest ? { inProgressRequest: excerpt(inProgressRequest.text, 700) } : {}),
    ...(queued.length
      ? { queuedRequests: queued.slice(0, 5).map((text) => excerpt(text, 320)) }
      : {}),
    ...evidence,
  };
}
