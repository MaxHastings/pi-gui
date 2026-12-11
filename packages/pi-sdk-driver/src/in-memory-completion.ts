import { join } from "node:path";
import {
  SessionManager,
  SettingsManager,
  createExtensionRuntime,
  createAgentSession,
  ModelRuntime,
  type CreateAgentSessionOptions,
  type ResourceLoader,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { SessionModelSelection, WorkspaceRef } from "@pi-gui/session-driver";
import { messageText } from "./session-supervisor-utils.js";

interface InMemoryCompletionOptions {
  readonly prompt: string;
  readonly systemPrompt: string;
  readonly model?: SessionModelSelection;
  readonly thinkingLevel?: string;
  readonly signal?: AbortSignal;
  readonly requireSuccessfulResponse?: boolean;
  readonly customTools?: ToolDefinition[];
}

export async function completeInMemory(
  workspace: WorkspaceRef,
  options: InMemoryCompletionOptions,
  deps: { readonly agentDir: string },
): Promise<string | null> {
  if (options.signal?.aborted) return null;
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false },
    retry: { enabled: false },
  });
  const resourceLoader = emptyResourceLoader(options.systemPrompt);
  const modelRuntime = await ModelRuntime.create({
    authPath: join(deps.agentDir, "auth.json"),
    modelsPath: join(deps.agentDir, "models.json"),
    refreshOnCreate: false,
  });
  await modelRuntime.refresh({ allowNetwork: false });

  const createOptions: CreateAgentSessionOptions = {
    cwd: workspace.path,
    agentDir: deps.agentDir,
    modelRuntime,
    resourceLoader,
    settingsManager,
    sessionManager: SessionManager.inMemory(workspace.path),
    tools: options.customTools?.map(({ name }) => name) ?? [],
    ...(options.customTools ? { customTools: options.customTools } : {}),
  };
  if (options.model) {
    const selectedModel = modelRuntime.getModel(options.model.provider, options.model.modelId);
    if (!selectedModel) {
      return null;
    }
    createOptions.model = selectedModel;
  }
  if (options.thinkingLevel) {
    createOptions.thinkingLevel = options.thinkingLevel as NonNullable<
      CreateAgentSessionOptions["thinkingLevel"]
    >;
  }

  const { session } = await createAgentSession(createOptions);
  const handleAbort = () => {
    void session.abort().catch(() => undefined);
  };
  options.signal?.addEventListener("abort", handleAbort, { once: true });
  try {
    if (options.signal?.aborted) {
      return null;
    }
    if (!session.model) {
      return null;
    }
    const auth = await session.modelRuntime.getAuth(session.model.provider);
    if (options.signal?.aborted || !auth?.auth.apiKey) {
      return null;
    }

    await session.prompt(options.prompt, { source: "interactive" });
    if (options.signal?.aborted) return null;
    if (options.requireSuccessfulResponse) {
      // A terminal tool can finish the turn without a follow-up assistant message.
      const message = [...session.messages].reverse().find(({ role }) => role === "assistant");
      if (
        !message ||
        message.role !== "assistant" ||
        message.stopReason === "error" ||
        message.stopReason === "aborted"
      )
        throw new Error("The model couldn’t complete the request.");
    }
    return extractLastAssistantText(session);
  } finally {
    options.signal?.removeEventListener("abort", handleAbort);
    session.dispose();
  }
}

function emptyResourceLoader(systemPrompt: string): ResourceLoader {
  return {
    getExtensions: () => ({ extensions: [], errors: [], runtime: createExtensionRuntime() }),
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => systemPrompt,
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async () => {},
  };
}

function extractLastAssistantText(session: { messages: readonly unknown[] }): string {
  for (let index = session.messages.length - 1; index >= 0; index -= 1) {
    const message = session.messages[index];
    if (!isRecord(message) || message.role !== "assistant") {
      continue;
    }
    return messageText(message);
  }
  return "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
