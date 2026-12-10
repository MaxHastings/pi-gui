import type { AgentSession, ExtensionFactory } from "@earendil-works/pi-coding-agent";

const TASK_BOUNDARY = "pi-gui-approved-task";

export function beginTaskContext(session: AgentSession): void {
  const manager = session.sessionManager;
  manager.appendCustomEntry(TASK_BOUNDARY);
  // Pi checks for compaction before the first provider call. Old usage must not trigger a
  // compaction of the previous task while the developer is waiting for this one to start.
  session.agent.state.messages = session.agent.state.messages.filter(
    (message) => message.role === "system",
  );
}

export const taskContextExtension: ExtensionFactory = (pi) => {
  pi.on("context", (event, ctx) => {
    const { cutoff } = taskBoundary(ctx.sessionManager.getBranch());
    if (cutoff === undefined) return;
    return { messages: event.messages.filter((message) => message.timestamp >= cutoff) };
  });

  pi.on("session_before_compact", (event) => {
    const { cutoff, hasTaskSummary } = taskBoundary(event.branchEntries);
    if (cutoff === undefined) return;
    const { preparation } = event;
    preparation.messagesToSummarize = preparation.messagesToSummarize.filter(
      (message) => message.timestamp >= cutoff,
    );
    preparation.turnPrefixMessages = preparation.turnPrefixMessages.filter(
      (message) => message.timestamp >= cutoff,
    );
    if (!hasTaskSummary) delete preparation.previousSummary;
  });
};

function taskBoundary(entries: ReturnType<AgentSession["sessionManager"]["getBranch"]>): {
  cutoff?: number;
  hasTaskSummary: boolean;
} {
  let hasTaskSummary = false;
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry?.type === "custom" && entry.customType === TASK_BOUNDARY) {
      return { cutoff: Date.parse(entry.timestamp), hasTaskSummary };
    }
    if (entry?.type === "compaction") hasTaskSummary = true;
  }
  return { hasTaskSummary };
}
