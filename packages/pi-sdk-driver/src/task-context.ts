import type { AgentSession, ExtensionFactory } from "@earendil-works/pi-coding-agent";

const TASK_BOUNDARY = "pi-gui-approved-task";

export function prepareTaskContext(session: AgentSession) {
  const messages = session.agent.state.messages;
  const cutoff = Date.now();
  // Pi checks for compaction before the first provider call. Old usage must not trigger a
  // compaction of the previous task while the developer is waiting for this one to start.
  session.agent.state.messages = messages.filter((message) => message.role === "system");
  return {
    commit: () => session.sessionManager.appendCustomEntry(TASK_BOUNDARY, { cutoff }),
    restore: () => {
      const retained = new Set(messages);
      session.agent.state.messages = [
        ...messages,
        ...session.agent.state.messages.filter((message) => !retained.has(message)),
      ];
    },
  };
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
      const data: unknown = entry.data;
      const cutoff = data && typeof data === "object" && "cutoff" in data ? data.cutoff : undefined;
      return {
        cutoff: typeof cutoff === "number" ? cutoff : Date.parse(entry.timestamp),
        hasTaskSummary,
      };
    }
    if (entry?.type === "compaction") hasTaskSummary = true;
  }
  return { hasTaskSummary };
}
