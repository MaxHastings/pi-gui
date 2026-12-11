import { execFile } from "node:child_process";
import { mkdir, mkdtemp, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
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

test("working checkout evidence includes staged and unstaged content, untracked source, and the real entry point", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "pi-gui-project-evidence-"));
  const git = promisify(execFile);
  await git("git", ["init", "-q", workspace]);
  const src = join(workspace, "src");
  await mkdir(src);
  await writeFile(join(workspace, "README.md"), "The library is a placeholder.");
  await writeFile(join(workspace, ".gitignore"), "ignored.ts\n");
  await writeFile(join(src, "main.ts"), "import { openAlbum } from './album';\nopenAlbum();");
  const album = join(src, "album.ts");
  const sourceLines = Array.from({ length: 100 }, (_, i) => `// Existing library function ${i}`);
  await writeFile(album, sourceLines.join("\n"));
  await writeFile(join(src, "removed.ts"), "export const obsolete = true;");
  await git("git", ["-C", workspace, "add", "--all"]);
  await git("git", [
    "-C",
    workspace,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.test",
    "commit",
    "-qm",
    "Baseline",
  ]);
  sourceLines[45] = "export const albumMode = 'staged placeholder';";
  await writeFile(album, sourceLines.join("\n"));
  await git("git", ["-C", workspace, "add", "src/album.ts"]);
  sourceLines[45] = "export const albumMode = 'working thumbnail grid';";
  await writeFile(album, sourceLines.join("\n"));
  await unlink(join(src, "removed.ts"));
  await writeFile(join(src, "preview.ts"), "export const preview = 'opens selected photo';");
  await writeFile(join(src, "samples.ts"), "export const samples = 'sample photos';");
  await writeFile(join(src, "ignored.ts"), "export const ignored = true;");

  const context = await buildProjectSuggestionContext(
    workspace,
    { kind: "project", intent: "next-step" },
    "Build a photo library.",
    [
      {
        id: "feedback",
        kind: "message",
        role: "user",
        createdAt: new Date(0).toISOString(),
        text: "The photo grid works but I cannot navigate it with the keyboard.",
      },
      {
        id: "step",
        kind: "message",
        role: "user",
        createdAt: new Date(1).toISOString(),
        text: "Implement the agreed next step only. Run the quality checks.",
      },
      {
        id: "partial",
        kind: "message",
        role: "assistant",
        createdAt: new Date(2).toISOString(),
        text: "I am going to run the checks.",
      },
    ],
    undefined,
    false,
    [],
    "stopped",
  );
  expect(context.lastRunOutcome).toBe("stopped");
  expect(context.recentFeedback).toContain("cannot navigate");
  expect(context.changedFiles).toEqual(
    expect.arrayContaining([
      { path: "src/album.ts", status: "modified" },
      { path: "src/preview.ts", status: "untracked" },
      { path: "src/removed.ts", status: "deleted" },
    ]),
  );
  expect(context.files).toEqual(
    expect.arrayContaining([
      {
        path: "src/main.ts",
        source: "entry-point",
        excerpt: expect.stringContaining("openAlbum();"),
      },
      {
        path: "src/album.ts",
        source: "working-tree",
        excerpt: expect.stringContaining("working thumbnail grid"),
      },
      {
        path: "src/preview.ts",
        source: "working-tree",
        excerpt: expect.stringContaining("opens selected photo"),
      },
    ]),
  );
  expect(context.files.some(({ path }) => path === "README.md")).toBe(false);
  expect(context.files.some(({ path }) => path === "src/samples.ts")).toBe(false);
  const focused = await buildProjectSuggestionContext(
    workspace,
    { kind: "project", intent: "next-step" },
    "Build a photo library.",
    [],
    undefined,
    false,
    [],
    undefined,
    "Use src/samples.ts to open a sample photo.",
  );
  expect(focused.files).toContainEqual({
    path: "src/samples.ts",
    source: "working-tree",
    excerpt: "export const samples = 'sample photos';",
  });
  expect(JSON.stringify(context)).not.toContain("staged placeholder");
  expect(JSON.stringify(context)).not.toContain("ignored.ts");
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
