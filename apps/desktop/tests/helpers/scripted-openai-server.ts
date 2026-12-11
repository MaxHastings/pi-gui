import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

export interface ScriptedChatMessage {
  readonly role: string;
  readonly content: string;
}

export interface ScriptedChatRequest {
  readonly messages: readonly ScriptedChatMessage[];
  readonly toolNames: readonly string[];
  readonly thinkingEnabled?: boolean;
  readonly reasoningEffort?: string;
}

/** One model reply: plain text, or a single tool call that pi runs before asking again. */
export type ScriptedReply =
  | { readonly text: string; readonly finishAfter?: Promise<void> }
  | {
      readonly tool: string;
      readonly args: Readonly<Record<string, unknown>>;
      readonly argumentStream?: {
        readonly firstChunkLength: number;
        readonly continueAfter: Promise<void>;
      };
    }
  | { readonly error: string };

export interface ScriptedOpenAiServer {
  readonly baseUrl: string;
  readonly requests: readonly ScriptedChatRequest[];
  readonly close: () => Promise<void>;
}

export async function seedScriptedProvider(agentDir: string, baseUrl: string): Promise<void> {
  await mkdir(agentDir, { recursive: true });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "scripted",
      defaultModel: "scripted",
      defaultThinkingLevel: "off",
    }),
  );
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        scripted: {
          baseUrl,
          api: "openai-completions",
          apiKey: "unused",
          models: [{ id: "scripted" }],
        },
      },
    }),
  );
}

/**
 * An OpenAI-compatible chat endpoint whose replies a test scripts from the request, so a
 * real pi agent loop runs real tools without a provider login.
 */
export async function startScriptedOpenAiServer(
  reply: (
    request: ScriptedChatRequest,
    signal: AbortSignal,
  ) => ScriptedReply | Promise<ScriptedReply>,
): Promise<ScriptedOpenAiServer> {
  const requests: ScriptedChatRequest[] = [];
  let calls = 0;
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => {
      body += chunk.toString();
    });
    request.on("end", () => {
      const payload = JSON.parse(body) as {
        messages?: { role: string; content: unknown }[];
        tools?: { function?: { name?: string } }[];
        enable_thinking?: boolean;
        reasoning_effort?: string;
      };
      const scripted: ScriptedChatRequest = {
        ...(typeof payload.enable_thinking === "boolean"
          ? { thinkingEnabled: payload.enable_thinking }
          : {}),
        ...(typeof payload.reasoning_effort === "string"
          ? { reasoningEffort: payload.reasoning_effort }
          : {}),
        messages: (payload.messages ?? []).map((message) => ({
          role: message.role,
          content: contentText(message.content),
        })),
        toolNames: (payload.tools ?? []).flatMap((tool) =>
          tool.function?.name ? [tool.function.name] : [],
        ),
      };
      requests.push(scripted);
      const controller = new AbortController();
      response.once("close", () => {
        if (!response.writableFinished) controller.abort();
      });
      Promise.resolve()
        .then(() => reply(scripted, controller.signal))
        .then(async (next) => {
          if (response.destroyed) return;
          if ("error" in next) {
            response.writeHead(400, { "Content-Type": "application/json" });
            response.end(
              JSON.stringify({ error: { message: next.error, type: "invalid_request_error" } }),
            );
            return;
          }
          response.writeHead(200, { "Content-Type": "text/event-stream" });
          const chunk = (delta: unknown, finishReason: string | null) =>
            response.write(
              `data: ${JSON.stringify({
                id: "scripted",
                object: "chat.completion.chunk",
                model: "scripted",
                choices: [{ index: 0, delta, finish_reason: finishReason }],
              })}\n\n`,
            );
          if ("tool" in next) {
            calls += 1;
            const args = JSON.stringify(next.args);
            const split = next.argumentStream?.firstChunkLength ?? args.length;
            chunk(
              {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: `scripted-call-${calls}`,
                    type: "function",
                    function: { name: next.tool, arguments: args.slice(0, split) },
                  },
                ],
              },
              null,
            );
            if (next.argumentStream) {
              await next.argumentStream.continueAfter;
              if (response.destroyed) return;
              chunk(
                { tool_calls: [{ index: 0, function: { arguments: args.slice(split) } }] },
                null,
              );
            }
            chunk({}, "tool_calls");
          } else {
            chunk({ role: "assistant", content: next.text }, null);
            await next.finishAfter;
            chunk({}, "stop");
          }
          response.end("data: [DONE]\n\n");
        })
        .catch((error: unknown) => response.destroy(error instanceof Error ? error : undefined));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    requests,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part: unknown) => {
        const text = typeof part === "object" && part ? (part as { text?: unknown }).text : "";
        return typeof text === "string" ? text : "";
      })
      .join("");
  }
  return "";
}
