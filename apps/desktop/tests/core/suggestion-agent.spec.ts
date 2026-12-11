import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  anotherSuggestionPrompt,
  suggestionPrompt,
  trySuggestionPrompt,
} from "../../contracts/suggestion-turn";
import {
  createNamedThread,
  getSelectedTranscript,
  launchDesktop,
  makeGitWorkspace,
  makeUserDataDir,
  openNewThreadSurface,
  selectSession,
  waitForTimelineLayout,
} from "../helpers/electron-app";
import {
  seedScriptedProvider,
  startScriptedOpenAiServer,
  type ScriptedChatRequest,
  type ScriptedReply,
} from "../helpers/scripted-openai-server";

const direction = "Make it easy to reopen a working file.";
const response = "Restore the last file by remembering its path on shutdown.";
const another = "Add a recent files list. Show the most recent paths after reopening.";

function deferred() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

async function setup(
  reply: (
    request: ScriptedChatRequest,
    signal: AbortSignal,
  ) => ScriptedReply | Promise<ScriptedReply>,
) {
  const server = await startScriptedOpenAiServer(reply);
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeGitWorkspace("suggestion-thread");
  const file = join(workspace, "feature.ts");
  await writeFile(file, "export const feature = true;\n");
  await writeFile(join(workspace, "..", "outside.txt"), "outside-only content");
  await seedScriptedProvider(agentDir, server.baseUrl);
  const launch = () =>
    launchDesktop(profile, { agentDir, initialWorkspaces: [workspace], testMode: "background" });
  return { server, launch, file };
}

const requestText = (request: ScriptedChatRequest) =>
  request.messages.filter(({ role }) => role === "user").at(-1)?.content ?? "";

test("Build and Maintain use visible, read-only conversation turns and send inline follow-ups", async ({}, testInfo) => {
  const finishBuild = deferred();
  const { server, launch, file } = await setup((request) => {
    const input = requestText(request);
    if (input === trySuggestionPrompt) {
      if (request.messages.at(-1)?.role !== "tool") {
        return {
          tool: "write",
          args: { path: "feature.ts", content: "export const recent = true;\n" },
        };
      }
      return { text: "Added the recent files list." };
    }
    const last = request.messages.at(-1);
    if (input === anotherSuggestionPrompt) {
      if (last?.role !== "tool") return { tool: "read", args: { path: "feature.ts" } };
      if (last.content.includes("export const feature")) {
        return { tool: "write", args: { path: "feature.ts", content: "unexpected edit" } };
      }
      return { text: another };
    }
    if (input.startsWith("What’s one concrete thing")) {
      if (last?.role !== "tool") return { tool: "read", args: { path: "../outside.txt" } };
      return { text: "I need more evidence. Which part of the editor is failing?" };
    }
    if (last?.role !== "tool") return { tool: "read", args: { path: "feature.ts" } };
    return { text: response, finishAfter: finishBuild.promise };
  });
  const app = await launch();
  try {
    const page = await app.firstWindow();
    await openNewThreadSurface(page);
    const directionInput = page.getByLabel("Project direction", { exact: true });
    await directionInput.fill(direction);
    await expect(page.getByTestId("new-thread-composer")).toHaveCount(0);
    const startedAt = performance.now();
    await page.getByRole("button", { name: "Build", exact: true }).click();
    const user = page.locator(".timeline-item--user");
    const assistant = page.locator(".timeline-item--assistant");
    await expect(user.first()).toContainText("What’s one useful capability to add next?");
    const promptMs = Math.round(performance.now() - startedAt);
    await expect(assistant.getByText("Restore the last file", { exact: false })).toBeVisible();
    await expect(page.getByRole("button", { name: "Stop run" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Try this", exact: true })).toHaveCount(0);
    expect(server.requests[0]?.toolNames).toEqual(
      expect.arrayContaining(["read", "find", "ls", "grep"]),
    );
    expect(server.requests[0]?.toolNames).not.toContain("write");
    await expect(page.locator(".timeline-tool").filter({ hasText: "feature.ts" })).toBeVisible();
    const exactPrompt = requestText(server.requests[0]!);
    expect(
      exactPrompt.startsWith(suggestionPrompt("next-step", [`Project direction: ${direction}`])),
    ).toBe(true);
    expect(exactPrompt).toBe(suggestionPrompt("next-step", [`Project direction: ${direction}`]));
    expect((await getSelectedTranscript(page))?.transcript).toContainEqual(
      expect.objectContaining({ kind: "message", role: "user", text: exactPrompt }),
    );
    finishBuild.open();
    const chooser = page.getByRole("group", { name: "Suggestion actions" });
    await expect(chooser.getByRole("button", { name: "Try this" })).toBeVisible();
    await writeFile(testInfo.outputPath("latency-ms.json"), JSON.stringify({ promptMs }));
    await page.screenshot({ path: testInfo.outputPath("inline-choices.png") });

    const draft = page.getByTestId("composer");
    await draft.fill("Keep this unsent.");
    await waitForTimelineLayout(page);
    await chooser.getByRole("button", { name: "Give me another" }).click();
    await expect(user.last()).toContainText(anotherSuggestionPrompt);
    await expect(assistant.getByText(another)).toBeVisible();
    expect(await readFile(file, "utf8")).toBe("export const feature = true;\n");
    await expect(chooser.getByRole("button", { name: "Try this" })).toBeVisible();
    await expect(draft).toHaveValue("Keep this unsent.");

    await waitForTimelineLayout(page);
    await chooser.getByRole("button", { name: "Try this" }).click();
    await expect(user.last()).toContainText(trySuggestionPrompt);
    await expect(assistant.getByText("Added the recent files list.")).toBeVisible();
    expect(
      server.requests.some(
        (request) =>
          requestText(request) === trySuggestionPrompt &&
          request.toolNames.includes("write") &&
          request.messages.some(
            (message) => message.role === "assistant" && message.content === another,
          ),
      ),
    ).toBe(true);
    await expect(draft).toHaveValue("Keep this unsent.");
    expect(await readFile(file, "utf8")).toBe("export const recent = true;\n");

    await openNewThreadSurface(page);
    await expect(directionInput).toHaveValue(direction);
    await page.getByRole("button", { name: "Maintain", exact: true }).click();
    await expect(user.first()).toContainText("What’s one concrete thing worth fixing");
    await expect(assistant.getByText(/need more evidence/)).toBeVisible();
    await expect(chooser.getByRole("button", { name: "Give me another" })).toBeVisible();
    await expect(chooser.getByRole("button", { name: "Try this" })).toBeVisible();
    expect(await readFile(file, "utf8")).toBe("export const recent = true;\n");
    const maintainRequests = server.requests.filter((request) =>
      requestText(request).startsWith("What’s one concrete thing"),
    );
    expect(maintainRequests[0]?.toolNames).toContain("read");
    expect(maintainRequests.at(-1)?.messages.at(-1)?.content).toContain(
      "inside the current checkout",
    );
    expect(maintainRequests.at(-1)?.messages.at(-1)?.content).not.toContain("outside-only content");
    const anotherRequests = server.requests.filter(
      (request) => requestText(request) === anotherSuggestionPrompt,
    );
    expect(anotherRequests[0]?.toolNames).toContain("read");
    expect(anotherRequests[0]?.toolNames).not.toContain("write");
    expect(anotherRequests.at(-1)?.messages.at(-1)?.content).not.toContain("unexpected edit");
  } finally {
    finishBuild.open();
    await app.close();
    await server.close();
  }
});

test("message-scoped discovery stays with its thread and Stop cancels its real request", async () => {
  const held = deferred();
  let aborted = false;
  const { server, launch } = await setup((request, signal) => {
    const input = requestText(request);
    if (input.startsWith("What’s one concrete thing")) {
      signal.addEventListener(
        "abort",
        () => {
          aborted = true;
        },
        { once: true },
      );
      return { text: response, finishAfter: held.promise };
    }
    return { text: "The editor loses its last path." };
  });
  let app = await launch();
  try {
    const page = await app.firstWindow();
    await createNamedThread(page, "Another thread");
    await createNamedThread(page, "Message scope");
    await page.getByTestId("composer").fill("Describe the issue.");
    await page.getByTestId("send").click();
    const reply = page
      .locator(".timeline-item--assistant")
      .getByText("The editor loses its last path.");
    await expect(reply).toBeVisible();
    const stop = page.getByRole("button", { name: "Stop run" });
    await expect(stop).toHaveCount(0);
    await waitForTimelineLayout(page);
    await reply.click({ button: "right" });
    await page
      .locator("[data-message-workflow-menu]")
      .getByRole("button", { name: "Maintain" })
      .click();
    await expect(page.locator(".timeline-item--user").last()).toContainText(
      "Selected message passage:",
    );
    await expect
      .poll(() => requestText(server.requests.at(-1)!))
      .toContain("The editor loses its last path.");
    await selectSession(page, "Another thread");
    await expect(page.getByText("Selected message passage:", { exact: false })).toHaveCount(0);
    await selectSession(page, "Message scope");
    await expect(stop).toBeVisible();
    await expect(
      page
        .locator(".timeline-item--assistant")
        .getByText("Restore the last file", { exact: false }),
    ).toBeVisible();
    await stop.click();
    await expect.poll(() => aborted).toBe(true);
    held.open();
    await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Try this", exact: true })).toHaveCount(0);
    await app.close();
    app = await launch();
    const reopened = await app.firstWindow();
    await selectSession(reopened, "Message scope");
    await expect(reopened.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
    await expect(reopened.getByRole("button", { name: "Try this", exact: true })).toHaveCount(0);
  } finally {
    held.open();
    await app.close();
    await server.close();
  }
});
