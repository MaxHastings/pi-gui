import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { SessionTranscriptMessage } from "@pi-gui/session-driver";
import { buildCodeSuggestionContext } from "../../electron/platform/files/code-suggestion-context";
import { buildProjectSuggestionContext } from "../../electron/platform/files/project-suggestion-context";

test("a large source file contributes the enclosing definition and a bounded related test", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "pi-gui-suggestion-context-"));
  const padding = Array.from({ length: 140 }, (_, i) => `// Separate feature ${i}`);
  const declaration = "export function parseAccount(input) {";
  const anchor = "  const account = JSON.parse(input);";
  await writeFile(
    join(workspace, "accounts.js"),
    [...padding, declaration, anchor, "  return normalizeAccount(account);", "}", ...padding].join(
      "\n",
    ),
  );
  await writeFile(
    join(workspace, "accounts.test.js"),
    "import { parseAccount } from './accounts.js';\nexpect(parseAccount('{}')).toEqual({});\n",
  );

  const line = padding.length + 2;
  const context = await buildCodeSuggestionContext(workspace, {
    workspaceId: "accounts",
    path: "accounts.js",
    line,
    endLine: line,
    codeLine: anchor,
  });
  expect(context?.fullFile).toBeUndefined();
  expect(context?.anchor).toMatchObject({ line, path: "accounts.js" });
  expect(context?.anchor.text).toContain(declaration);
  expect(context?.anchor.text).toContain("return normalizeAccount(account);");
  expect(context?.anchor.text).not.toContain("Separate feature 0");
  expect(context?.relatedSource).toMatchObject({ path: "accounts.test.js" });
  expect(context?.relatedSource?.text).toContain("expect(parseAccount('{}')).toEqual({});");
});

test("project suggestions keep the active request across tool replies and a resume", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "pi-gui-project-context-"));
  const messages: SessionTranscriptMessage[] = [
    ["user", "Render voxel terrain."],
    ["assistant", "The terrain renders."],
    ["user", "Land the player on solid blocks."],
    ["assistant", "I inspected the collision code."],
    ["user", "continue"],
    ["assistant", "I found the player position."],
  ].map(([role, text], index) => ({
    id: String(index),
    kind: "message",
    createdAt: new Date(index).toISOString(),
    role: role === "assistant" ? "assistant" : "user",
    text: text ?? "",
  }));
  const source = { kind: "project", intent: "next-step" } as const;
  for (const transcript of [messages.slice(0, 4), messages]) {
    const running = await buildProjectSuggestionContext(
      workspace,
      source,
      "Build a voxel game.",
      transcript,
      undefined,
      true,
      ["Add block textures."],
    );
    expect(running).toMatchObject({
      recentRequest: "Render voxel terrain.",
      recentReply: "The terrain renders.",
      inProgressRequest: "Land the player on solid blocks.",
      queuedRequests: ["Add block textures."],
    });
  }
  const idle = await buildProjectSuggestionContext(
    workspace,
    source,
    "Build a voxel game.",
    messages,
  );
  expect(idle.inProgressRequest).toBeUndefined();
  expect(idle.recentReply).toBe("I found the player position.");
});
