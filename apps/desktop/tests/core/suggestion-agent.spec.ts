import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  approvedTask,
  taskInstruction,
  directionInstruction,
  DEFAULT_SUGGESTION_PROMPTS,
} from "../../contracts/suggestion-prompts";
import {
  createNamedThread,
  desktopShortcut,
  getSelectedTranscript,
  launchDesktop,
  makeGitWorkspace,
  makeUserDataDir,
  openNewThreadSurface,
  selectSession,
  selectSidePanel,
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
const cleaned = "Persist recent file paths and show them in a list when the editor reopens.";
const buildPrompt = "Find a small feature for the file picker.\nUse recent work for context.";
const maintainPrompt = "Find friction in the way the editor opens files.";
const anotherSuggestionPrompt = "Offer one different idea for the editor.";
const cleanupPrompt = "Rewrite the suggestion as a single actionable sentence.";
const trySuggestionPrompt = "Implement that idea if it still fits.";

async function openPrompts(page: Page) {
  await page.keyboard.press(desktopShortcut(","));
  await page
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("button", { name: "Prompts", exact: true })
    .click();
}

async function closeSettings(page: Page) {
  await page.getByRole("button", { name: "Back to app" }).click();
}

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
  return { server, launch, file, profile };
}

const requestText = (request: ScriptedChatRequest) =>
  request.messages.filter(({ role }) => role === "user").at(-1)?.content ?? "";

function expectFreshRequest(request: ScriptedChatRequest, text: string) {
  const messages = request.messages.filter(({ role }) => ["assistant", "user"].includes(role));
  expect(messages).toEqual([
    { role: "user", content: expect.stringContaining("<summary>\nA fresh task starts here.") },
    { role: "user", content: text },
  ]);
}

test("new thread preserves direction on a failed rewrite and when creating a task", async () => {
  const { server, launch } = await setup(() => ({
    text: "I don't have any prior context about this project. What are you building?",
  }));
  const app = await launch();
  try {
    const page = await app.firstWindow();
    await openNewThreadSurface(page);
    const field = page.getByLabel("Project direction", { exact: true });
    await field.fill(direction);
    await page.getByRole("button", { name: "Refine direction" }).click();
    await expect(page.getByRole("alert")).toContainText("unchanged");
    await expect(field).toHaveValue(direction);
    await page.getByRole("button", { name: "Create task", exact: true }).click();
    await page.getByRole("textbox", { name: "Task", exact: true }).fill("describe this app");
    await page.getByRole("button", { name: "Start task", exact: true }).click();
    await expect(page.locator(".timeline-item--assistant")).toContainText("prior context");
    await openNewThreadSurface(page);
    await expect(field).toHaveValue(direction);
  } finally {
    await app.close();
    await server.close();
  }
});

test("Create task opens a draft on new and existing threads and keeps a selected reply separate", async ({}, info) => {
  const held = deferred();
  const recommendation = "The editor forgets the last file. Would you like me to fix it?";
  const { server, launch } = await setup((request) =>
    request.messages.some(
      ({ role, content }) =>
        role === "system" && content.startsWith(DEFAULT_SUGGESTION_PROMPTS.prepare),
    )
      ? { text: "Restore the last file on startup.", finishAfter: held.promise }
      : { text: recommendation },
  );
  const app = await launch();
  try {
    const page = await app.firstWindow();
    const dialog = page.getByRole("dialog", { name: "Create task" });
    const task = dialog.getByRole("textbox", { name: "Task" });
    const start = dialog.getByRole("button", { name: "Start task" });
    await openNewThreadSurface(page);
    await page.getByRole("button", { name: "Create task", exact: true }).click();
    await expect(task).toBeFocused();
    await expect(start).toBeDisabled();
    expect(server.requests).toHaveLength(0);
    await task.fill("Describe what the editor forgets.");
    await start.click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".chat-header__title")).toHaveText(
      "Describe what the editor forgets.",
    );
    const reply = page.locator(".timeline-item--assistant").getByText(recommendation);
    await expect(reply).toBeVisible();
    await expect(page.getByRole("button", { name: "Stop run" })).toHaveCount(0);
    expect(server.requests.map(requestText)).toEqual([
      approvedTask(DEFAULT_SUGGESTION_PROMPTS.start, "Describe what the editor forgets."),
    ]);

    const actions = page.getByRole("group", { name: "Suggestion actions" });
    await actions.getByRole("button", { name: "Create task" }).click();
    await expect(task).toHaveValue("");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(server.requests).toHaveLength(1);

    await waitForTimelineLayout(page);
    await reply.click({ button: "right" });
    await page
      .locator("[data-message-workflow-menu]")
      .getByRole("button", { name: "Create task" })
      .click();
    await expect(dialog.locator("pre")).toHaveText(recommendation);
    const status = dialog.getByRole("status");
    await expect(status).toHaveText("Refining task…");
    await expect(start).toBeDisabled();
    await expect(task).toHaveValue(recommendation);
    await page.screenshot({ path: info.outputPath("task-refining.png") });
    held.open();
    await expect(status).toHaveText("Task refined");
    await expect(start).toBeEnabled();
    await page.screenshot({ path: info.outputPath("create-task-reference.png") });
    await expect(task).toHaveValue("Restore the last file on startup.");
    expect(server.requests).toHaveLength(2);
    await dialog.getByRole("button", { name: "Undo" }).click();
    await expect(task).toHaveValue(recommendation);
    await expect(status).toBeEmpty();
    await task.fill("fix the reopen thing");
    await dialog.getByRole("button", { name: "Refine", exact: true }).click();
    await expect(task).toHaveValue("Restore the last file on startup.");
    await expect(status).toHaveText("Task refined");
    const refinement = server.requests.at(-1)!;
    expect(refinement.toolNames).toEqual([]);
    expect(refinement.messages.map(({ role }) => role)).toEqual(["system", "user", "user"]);
    expect(refinement.messages[0]?.content).toContain("Draft only.");
    expect(refinement.messages[1]?.content).toContain(
      `<reference>\n${recommendation}\n</reference>`,
    );
    expect(requestText(refinement)).toBe("fix the reopen thing");

    await start.click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => server.requests.length).toBe(4);
    const execution = server.requests.at(-1)!;
    expect(execution.toolNames).toContain("write");
    const messages = execution.messages.filter(({ role }) => role === "user");
    expect(messages.at(-2)?.content).toContain(`<reference>\n${recommendation}\n</reference>`);
    expect(messages.at(-1)?.content).toBe(
      approvedTask(DEFAULT_SUGGESTION_PROMPTS.start, "Restore the last file on startup."),
    );
    await expect(
      page.locator(".timeline-summary").filter({ hasText: "Fresh context" }),
    ).toHaveCount(1);
  } finally {
    held.open();
    await app.close();
    await server.close();
  }
});

test("compare and reset all prompt wording without changing context or saving early", async ({}, info) => {
  const { server, launch, profile } = await setup(() => ({ text: response }));
  const app = await launch();
  try {
    const page = await app.firstWindow();
    await openPrompts(page);
    const action = page.getByLabel("Action", { exact: true });
    const save = page.getByRole("button", { name: "Save prompts" });
    const keep = page.getByLabel("Keep prior context");
    const reset = page.getByRole("button", { name: "Reset all prompts" });
    await page.getByLabel("Build prompt").fill(buildPrompt);
    await action.selectOption({ label: "Maintain" });
    await page.getByLabel("Maintain prompt").fill(maintainPrompt);
    await keep.check();
    await save.click();
    await expect(save).toBeDisabled();
    await expect(page.getByText("Customized · Build, Maintain")).toBeVisible();
    await page.getByText("Compare with default").click();
    await expect(page.locator("details")).toContainText(DEFAULT_SUGGESTION_PROMPTS.maintain);
    await page.screenshot({ path: info.outputPath("compare.png") });
    await reset.click();
    await expect(page.getByLabel("Maintain prompt")).toHaveValue(
      DEFAULT_SUGGESTION_PROMPTS.maintain,
    );
    await expect(keep).toBeChecked();
    const path = join(profile, "suggestion-prompts.json");
    expect(await readFile(path, "utf8")).toContain(maintainPrompt);
    await page.getByRole("button", { name: "Discard edits" }).click();
    await expect(page.getByLabel("Maintain prompt")).toHaveValue(maintainPrompt);
    await reset.click();
    await save.click();
    await expect(save).toBeDisabled();
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
      ...DEFAULT_SUGGESTION_PROMPTS,
      keepPriorContext: true,
    });
    expect(server.requests).toHaveLength(0);
  } finally {
    await app.close();
    await server.close();
  }
});

test("project direction refinement uses the saved prompt and stays a draft until saved", async ({}, info) => {
  const rough =
    "make reopen show the most recent file\nPreserve the label </project_direction_draft> & notes.";
  const quotedRough =
    "<project_direction_draft>\nmake reopen show the most recent file\nPreserve the label &lt;/project_direction_draft&gt; &amp; notes.\n</project_direction_draft>";
  const defaultInstruction =
    "Clarify this project direction in no more than a few sentences. Preserve its intent.";
  const customInstruction = "Rewrite my direction as a single clear sentence.";
  const refined = "Reopen the last edited file when the editor starts.";
  const longDraft = "remember where i left off in each workspace. ".repeat(12).trim();
  const quotedLongDraft = `<project_direction_draft>\n${longDraft}\n</project_direction_draft>`;
  const longDirection =
    "Make it easy to resume editing by recording each workspace’s active file, selection, and open tabs. "
      .repeat(6)
      .trim();
  const finishFirst = deferred();
  let refinementCount = 0;
  const { server, launch } = await setup((request) => {
    if (requestText(request) === quotedLongDraft) return { text: longDirection };
    refinementCount += 1;
    return { text: refined, finishAfter: refinementCount === 1 ? finishFirst.promise : undefined };
  });
  let app = await launch();
  try {
    let page = await app.firstWindow();
    await createNamedThread(page, "Refine direction");
    const dialog = () => page.getByRole("dialog", { name: "Project direction" });
    const editor = () => dialog().getByRole("textbox", { name: "Project direction" });
    const saveGoal = () => dialog().getByRole("button", { name: "Save direction" });
    const refine = () => dialog().getByRole("button", { name: "Refine direction" });
    await page.getByRole("button", { name: "Set project direction" }).click();
    await expect(refine()).toBeDisabled();
    await editor().fill(rough);
    await refine().click();
    await expect(dialog().getByRole("button", { name: "Refining…" })).toBeDisabled();
    await expect(saveGoal()).toBeDisabled();
    await expect(editor()).toHaveValue(rough);
    await expect.poll(() => server.requests.length).toBe(1);
    expect(server.requests[0]?.messages).toEqual([
      { role: "system", content: directionInstruction(defaultInstruction) },
      { role: "user", content: quotedRough },
    ]);
    expect(server.requests[0]?.toolNames).toEqual([]);
    finishFirst.open();
    await expect(editor()).toHaveValue(refined);
    await page.screenshot({ path: info.outputPath("refined-direction-draft.png") });
    await dialog().getByRole("button", { name: "Undo" }).click();
    await expect(editor()).toHaveValue(rough);
    await dialog().getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("button", { name: "Set project direction" })).toBeVisible();

    await openPrompts(page);
    await page
      .getByLabel("Action", { exact: true })
      .selectOption({ label: "Refine project direction" });
    const promptEditor = page.getByRole("textbox", { name: "Refine project direction prompt" });
    await expect(promptEditor).toHaveValue(defaultInstruction);
    await promptEditor.fill(customInstruction);
    await page.getByRole("button", { name: "Reset to default" }).click();
    await expect(promptEditor).toHaveValue(defaultInstruction);
    await promptEditor.fill(customInstruction);
    await expect(page.getByTestId("suggestion-message-preview")).toHaveText(
      `${directionInstruction(customInstruction).replace(/\s+/g, " ")} <project_direction_draft> make it easier to get back to the file i was editing </project_direction_draft>`,
    );
    const saveSettings = page.getByRole("button", { name: "Save prompts" });
    await saveSettings.click();
    await expect(saveSettings).toBeDisabled();
    await app.close();

    app = await launch();
    page = await app.firstWindow();
    await createNamedThread(page, "Check saved refinement");
    await page.getByRole("button", { name: "Set project direction" }).click();
    await editor().fill(longDraft);
    await expect(editor()).toHaveValue(longDraft);
    await refine().click();
    await expect(editor()).toHaveValue(longDirection);
    expect(server.requests.at(-1)?.messages).toEqual([
      { role: "system", content: directionInstruction(customInstruction) },
      { role: "user", content: quotedLongDraft },
    ]);
    await expect(page.getByRole("button", { name: "Set project direction" })).toBeVisible();
    await saveGoal().click();
    await expect(dialog()).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Edit project direction" })).toContainText(
      longDirection,
    );
    await expect(page.locator(".timeline-item--user, .timeline-item--assistant")).toHaveCount(0);
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await openNewThreadSurface(page);
    await expect(page.getByLabel("Project direction", { exact: true })).toHaveValue(longDirection);
    await page.getByRole("button", { name: "Build", exact: true }).click();
    await expect
      .poll(() => requestText(server.requests.at(-1)!))
      .toBe(`${DEFAULT_SUGGESTION_PROMPTS["next-step"]}\n\nProject direction: ${longDirection}`);
  } finally {
    finishFirst.open();
    await app.close();
    await server.close();
  }
});

test("Build and Maintain use visible, read-only conversation turns and send inline follow-ups", async ({}, testInfo) => {
  const finishBuild = deferred();
  const finishCleanup = deferred();
  const { server, launch, file, profile } = await setup((request) => {
    const input = requestText(request);
    if (request.messages[0]?.content.startsWith(cleanupPrompt)) {
      return { text: cleaned, finishAfter: finishCleanup.promise };
    }
    if (input.includes("The list shows duplicates")) return { text: "Checked duplicate paths." };
    if (input.startsWith(trySuggestionPrompt)) {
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
    if (input.startsWith(maintainPrompt)) {
      if (last?.role !== "tool") return { tool: "read", args: { path: "../outside.txt" } };
      return { text: "I need more evidence. Which part of the editor is failing?" };
    }
    if (last?.role !== "tool") return { tool: "read", args: { path: "feature.ts" } };
    return { text: response, finishAfter: finishBuild.promise };
  });
  let app = await launch();
  try {
    let page = await app.firstWindow();
    await openPrompts(page);
    const action = () => page.getByLabel("Action", { exact: true });
    const preview = () => page.getByTestId("suggestion-message-preview");
    const save = () => page.getByRole("button", { name: "Save prompts" });
    const editor = () => page.getByRole("textbox", { name: / prompt$/ });
    await expect(editor()).toHaveValue(DEFAULT_SUGGESTION_PROMPTS["next-step"]);
    await editor().fill("  ");
    await expect(save()).toBeDisabled();
    await expect(page.getByRole("alert")).toHaveText("Enter a prompt for Build before saving.");
    await page.getByRole("button", { name: "Reset to default" }).click();
    await expect(editor()).toHaveValue(DEFAULT_SUGGESTION_PROMPTS["next-step"]);

    for (const [label, prompt] of [
      ["Build", buildPrompt],
      ["Maintain", maintainPrompt],
      ["Give me another", anotherSuggestionPrompt],
      ["Refine task", cleanupPrompt],
      ["Start task", trySuggestionPrompt],
    ] as const) {
      await action().selectOption({ label });
      const key = (await action().inputValue()) as keyof typeof DEFAULT_SUGGESTION_PROMPTS;
      await editor().fill(key === "prepare" ? "  " : prompt);
      if (key === "prepare") {
        await expect(save()).toBeDisabled();
        await expect(page.getByRole("alert")).toHaveText(
          "Enter a prompt for Refine task before saving.",
        );
      }
      await page.getByRole("button", { name: "Reset to default" }).click();
      await expect(editor()).toHaveValue(DEFAULT_SUGGESTION_PROMPTS[key]);
      await editor().fill(prompt);
      if (key === "start") {
        expect(await preview().textContent()).toBe(
          approvedTask(
            prompt,
            "Remember the last open file and restore it when the editor starts.",
          ),
        );
      } else if (key === "prepare") {
        expect(await preview().textContent()).toBe(
          taskInstruction(prompt) +
            "\n\nRemember the last open file and restore it when the editor starts.",
        );
        await page.screenshot({ path: testInfo.outputPath("cleanup-prompt-preview.png") });
      } else {
        expect(await preview().textContent()).toBe(prompt);
      }
    }
    await action().selectOption({ label: "Build" });
    await page.getByLabel("Include an example project direction").check();
    const buildMessage = `${buildPrompt}\n\nProject direction: ${direction}`;
    for (const [label, context] of [
      ["A file", "Focus on this file: src/recent-files.ts"],
      ["A folder", "Focus on this directory: src/editor"],
      [
        "A code excerpt",
        "Code excerpt in src/recent-files.ts:12:\n\n    const recentFiles: string[] = [];",
      ],
      [
        "A conversation passage",
        "Selected message passage:\n\nThe editor forgets its last file when it closes.",
      ],
    ] as const) {
      await page.getByLabel("Example selected context").selectOption({ label });
      expect(await preview().textContent()).toBe(`${buildMessage}\n\n${context}`);
    }
    await page.screenshot({ path: testInfo.outputPath("prompt-preview.png") });
    await page
      .getByLabel("Example selected context")
      .selectOption({ label: "No selected context" });
    expect(await preview().textContent()).toBe(buildMessage);
    const promptsPath = join(profile, "suggestion-prompts.json");
    await expect(readFile(promptsPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await save().click();
    await expect(save()).toBeDisabled();
    const savedBeforeEdits = await readFile(promptsPath, "utf8");
    await closeSettings(page);
    await openNewThreadSurface(page);
    let directionInput = page.getByLabel("Project direction", { exact: true });
    await directionInput.fill(direction);
    await expect(page.getByTestId("new-thread-composer")).toHaveCount(0);
    const startedAt = performance.now();
    await page.getByRole("button", { name: "Build", exact: true }).click();
    let user = page.locator(".timeline-item--user");
    let assistant = page.locator(".timeline-item--assistant");
    await expect(user.first()).toContainText("Find a small feature for the file picker.");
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
    expect(exactPrompt).toBe(buildMessage);
    expect((await getSelectedTranscript(page))?.transcript).toContainEqual(
      expect.objectContaining({ kind: "message", role: "user", text: exactPrompt }),
    );
    finishBuild.open();
    let chooser = page.getByRole("group", { name: "Suggestion actions" });
    await expect(chooser.getByRole("button", { name: "Try this" })).toBeVisible();
    await writeFile(testInfo.outputPath("latency-ms.json"), JSON.stringify({ promptMs }));
    await page.screenshot({ path: testInfo.outputPath("inline-choices.png") });

    let draft = page.getByTestId("composer");
    await draft.fill("Keep this unsent.");
    await openPrompts(page);
    await expect(editor()).toHaveValue(buildPrompt);
    const changedBuild = "This edited Build prompt is for future suggestions.";
    await editor().fill(changedBuild);
    await closeSettings(page);
    await openPrompts(page);
    await expect(editor()).toHaveValue(changedBuild);
    await page.getByRole("button", { name: "Discard edits" }).click();
    await expect(editor()).toHaveValue(buildPrompt);
    await editor().fill(changedBuild);
    expect(await readFile(promptsPath, "utf8")).toBe(savedBeforeEdits);
    await save().click();
    await expect(save()).toBeDisabled();
    await closeSettings(page);
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    directionInput = page.getByLabel("Project direction", { exact: true });
    user = page.locator(".timeline-item--user");
    assistant = page.locator(".timeline-item--assistant");
    chooser = page.getByRole("group", { name: "Suggestion actions" });
    draft = page.getByTestId("composer");
    await expect(draft).toHaveValue("Keep this unsent.");
    await expect(chooser.getByRole("button", { name: "Try this" })).toBeVisible();
    await openPrompts(page);
    await expect(editor()).toHaveValue(changedBuild);
    for (const [label, prompt] of [
      ["Maintain", maintainPrompt],
      ["Give me another", anotherSuggestionPrompt],
      ["Refine task", cleanupPrompt],
      ["Start task", trySuggestionPrompt],
    ] as const) {
      await action().selectOption({ label });
      await expect(editor()).toHaveValue(prompt);
    }
    await closeSettings(page);
    await waitForTimelineLayout(page);
    await chooser.getByRole("button", { name: "Give me another" }).click();
    await expect(user.last()).toContainText(anotherSuggestionPrompt);
    await expect(assistant.getByText(another)).toBeVisible();
    expect(await readFile(file, "utf8")).toBe("export const feature = true;\n");
    await expect(chooser.getByRole("button", { name: "Try this" })).toBeVisible();
    await expect(draft).toHaveValue("Keep this unsent.");

    await waitForTimelineLayout(page);
    await chooser.getByRole("button", { name: "Try this" }).click();
    const dialog = page.getByRole("dialog", { name: "Review task" });
    await expect(dialog.getByRole("textbox")).toHaveValue("");
    await expect(dialog.getByRole("textbox")).not.toBeEditable();
    await expect(dialog.getByRole("button", { name: "Start task" })).toBeDisabled();
    await expect(dialog.getByText("Original recommendation")).toBeVisible();
    await expect(dialog.locator("pre").first()).toBeHidden();
    await dialog.getByText("Original recommendation").click();
    await expect(dialog.locator("pre").first()).toHaveText(another);
    await dialog.getByText("Original recommendation").click();
    await page.screenshot({ path: testInfo.outputPath("preparing.png") });
    await expect
      .poll(() => server.requests.at(-1)?.messages[0]?.content)
      .toBe(taskInstruction(cleanupPrompt));
    const cleanupRequest = server.requests.at(-1)!;
    expect(cleanupRequest.toolNames).toEqual([]);
    expect(requestText(cleanupRequest)).toBe(another);
    const scope = cleanupRequest.messages.at(-2)!;
    expect(scope.content).toContain(buildMessage);
    expect(scope.content).not.toContain(changedBuild);
    finishCleanup.open();
    await expect(dialog.getByRole("textbox")).toHaveValue(cleaned);
    const startTask = dialog.getByRole("button", { name: "Start task" });
    await expect(startTask).toBeEnabled();
    expect(await readFile(file, "utf8")).toBe("export const feature = true;\n");
    expect(server.requests.at(-1)).toBe(cleanupRequest);
    await page.screenshot({ path: testInfo.outputPath("task-confirmation.png") });
    await startTask.click();
    await expect(user.last()).toContainText(trySuggestionPrompt);
    await expect(assistant.getByText("Added the recent files list.")).toBeVisible();
    const taskName = "Persist recent file paths and show them in a list when the editor…";
    await expect(page.locator(".chat-header__title")).toHaveText(taskName);
    await expect(page.locator(".session-row__title").filter({ hasText: taskName })).toBeVisible();
    const changes = page.getByTestId("turn-changes").last();
    await expect(changes.locator("summary")).toContainText(cleaned);
    await waitForTimelineLayout(page);
    await changes.getByRole("button", { name: "Request fix" }).click();
    const fix = page.getByRole("dialog", { name: "Request a fix" });
    await expect(fix.getByRole("button", { name: "Start task" })).toBeDisabled();
    await expect(fix.locator("pre")).toContainText(cleaned);
    await expect(fix.locator("pre")).toContainText("feature.ts");
    await expect(fix.locator("pre")).not.toContainText(trySuggestionPrompt);
    await page.screenshot({ path: testInfo.outputPath("fix-context.png") });
    await fix.getByRole("button", { name: "Cancel" }).click();
    const tryRequest = server.requests.find((request) =>
      requestText(request).startsWith(trySuggestionPrompt),
    );
    expect(tryRequest?.toolNames).toContain("write");
    expect(tryRequest!.messages.filter((m) => m.role === "user" || m.role === "assistant")).toEqual(
      [
        { role: "user", content: expect.stringContaining("A fresh task starts here.") },
        scope,
        { role: "user", content: approvedTask(trySuggestionPrompt, cleaned) },
      ],
    );
    await expect(
      page.locator(".timeline-summary").filter({ hasText: "Fresh context" }),
    ).toHaveCount(2);
    await expect(assistant.getByText(response)).toBeVisible();
    await expect(draft).toHaveValue("Keep this unsent.");
    expect(await readFile(file, "utf8")).toBe("export const recent = true;\n");

    await waitForTimelineLayout(page);
    await changes.getByRole("button", { name: "Request fix" }).click();
    await fix.getByRole("textbox").fill("The list shows duplicates");
    await fix.getByRole("button", { name: "Start task" }).click();
    await expect(assistant.getByText("Checked duplicate paths.")).toBeVisible();
    const repair = server.requests.at(-1)!;
    expect(requestText(repair)).toContain("The list shows duplicates");
    expect(
      repair.messages.some(
        ({ content }) => content.includes(cleaned) && content.includes("feature.ts"),
      ),
    ).toBe(true);
    await expect(draft).toHaveValue("Keep this unsent.");
    await expect(page.locator(".chat-header__title")).toHaveText(taskName);
    await openNewThreadSurface(page);
    await expect(directionInput).toHaveValue(direction);
    await page.getByRole("button", { name: "Maintain", exact: true }).click();
    await expect(user.first()).toContainText(maintainPrompt);
    await expect(assistant.getByText(/need more evidence/)).toBeVisible();
    await expect(chooser.getByRole("button", { name: "Give me another" })).toBeVisible();
    await expect(chooser.getByRole("button", { name: "Try this" })).toBeVisible();
    expect(await readFile(file, "utf8")).toBe("export const recent = true;\n");
    const maintainRequests = server.requests.filter((request) =>
      requestText(request).startsWith(maintainPrompt),
    );
    expect(requestText(maintainRequests[0]!)).toBe(
      `${maintainPrompt}\n\nProject direction: ${direction}`,
    );
    expect(maintainRequests[0]?.toolNames).toContain("read");
    expect(maintainRequests.at(-1)?.messages.at(-1)?.content).toContain(
      "inside the current checkout",
    );
    expect(maintainRequests.at(-1)?.messages.at(-1)?.content).not.toContain("outside-only content");
    const anotherRequests = server.requests.filter(
      (request) => requestText(request) === anotherSuggestionPrompt,
    );
    expect(anotherRequests[0]?.messages).toContainEqual({ role: "assistant", content: response });
    expect(anotherRequests[0]?.toolNames).toContain("read");
    expect(anotherRequests[0]?.toolNames).not.toContain("write");
    expect(anotherRequests.at(-1)?.messages.at(-1)?.content).not.toContain("unexpected edit");
  } finally {
    await writeFile(
      testInfo.outputPath("provider-requests.json"),
      JSON.stringify(server.requests, null, 2),
    );
    finishBuild.open();
    finishCleanup.open();
    await app.close();
    await server.close();
  }
});

test("project actions stay available alongside the suggestion and preserve the draft", async ({}, info) => {
  const { server, launch } = await setup(() => ({ text: response }));
  const app = await launch();
  try {
    const page = await app.firstWindow();
    await createNamedThread(page, "Change suggestion mode");
    await app.electronApp.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(1024, 800);
    });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(1024);
    await selectSidePanel(page, "Files");
    const actions = page.getByRole("group", { name: "Suggestion actions" });
    const build = actions.getByRole("button", { name: "Build", exact: true });
    const maintain = actions.getByRole("button", { name: "Maintain", exact: true });
    const tryThis = actions.getByRole("button", { name: "Try this" });
    const create = actions.getByRole("button", { name: "Create task" });
    await build.click();
    await expect(tryThis).toBeEnabled();
    await expect(build).toBeEnabled();
    await expect(maintain).toBeEnabled();
    await expect(create).toBeInViewport({ ratio: 1 });
    expect(await actions.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath("suggestion-actions.png") });

    const draft = page.getByTestId("composer");
    await draft.fill("Keep this draft while choosing.");
    await create.click();
    const dialog = page.getByRole("dialog", { name: "Create task" });
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(tryThis).toBeEnabled();
    await expect(actions.getByRole("button", { name: "Give me another" })).toBeEnabled();
    expect(server.requests.map(requestText)).toEqual([DEFAULT_SUGGESTION_PROMPTS["next-step"]]);
    await maintain.click();
    await expect(tryThis).toBeEnabled();
    await expect(maintain).toBeEnabled();
    expect(server.requests.map(requestText)).toEqual([
      DEFAULT_SUGGESTION_PROMPTS["next-step"],
      DEFAULT_SUGGESTION_PROMPTS.maintain,
    ]);
    await expect(draft).toHaveValue("Keep this draft while choosing.");
  } finally {
    await app.close();
    await server.close();
  }
});

test("fresh suggestion contexts stay in one thread and Keep prior context survives restart", async () => {
  const keepMarker = "Prior task marker 2307";
  const { server, launch, profile } = await setup(() => ({ text: response }));
  const legacyAnother = "Suggest something different for this editor.";
  await writeFile(
    join(profile, "suggestion-prompts.json"),
    JSON.stringify({
      "next-step": DEFAULT_SUGGESTION_PROMPTS["next-step"],
      maintain: DEFAULT_SUGGESTION_PROMPTS.maintain,
      another: legacyAnother,
      start: DEFAULT_SUGGESTION_PROMPTS.start,
    }),
  );
  let app = await launch();
  try {
    let page = await app.firstWindow();
    await openPrompts(page);
    await expect(page.getByLabel("Keep prior context")).not.toBeChecked();
    const editor = page.getByRole("textbox", { name: / prompt$/ });
    const action = page.getByLabel("Action", { exact: true });
    await action.selectOption({ label: "Give me another" });
    await expect(editor).toHaveValue(legacyAnother);
    await action.selectOption({ label: "Refine task" });
    await expect(editor).toHaveValue(DEFAULT_SUGGESTION_PROMPTS.prepare);
    await closeSettings(page);
    await createNamedThread(page, "Context boundaries");
    const selection = await getSelectedTranscript(page);
    const composer = page.getByTestId("composer");
    await composer.fill(keepMarker);
    await page.getByTestId("send").click();
    await expect(page.locator(".timeline-item--assistant").getByText(response)).toBeVisible();
    await expect(page.getByRole("button", { name: "Stop run" })).toHaveCount(0);
    const actions = page.getByRole("group", { name: "Suggestion actions" });
    await actions.getByRole("button", { name: "Build", exact: true }).click();
    await expect(actions.getByRole("button", { name: "Try this" })).toBeEnabled();
    await expect(page.locator(".timeline-item--user").getByText(keepMarker)).toBeVisible();
    expect(server.requests.at(-1)?.messages).not.toContainEqual({
      role: "user",
      content: keepMarker,
    });
    await actions.getByRole("button", { name: "Maintain", exact: true }).click();
    await expect(actions.getByRole("button", { name: "Try this" })).toBeEnabled();
    expect(server.requests.at(-1)?.messages).not.toContainEqual({
      role: "user",
      content: DEFAULT_SUGGESTION_PROMPTS["next-step"],
    });
    await expect(
      page.locator(".timeline-summary").filter({ hasText: "Fresh context" }),
    ).toHaveCount(2);
    expect((await getSelectedTranscript(page))?.sessionId).toBe(selection?.sessionId);

    await openPrompts(page);
    await page.getByLabel("Keep prior context").check();
    const save = page.getByRole("button", { name: "Save prompts" });
    await save.click();
    await expect(save).toBeDisabled();
    await closeSettings(page);
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await selectSession(page, "Context boundaries");
    await expect(
      page.locator(".timeline-summary").filter({ hasText: "Fresh context" }),
    ).toHaveCount(2);
    await expect(page.locator(".timeline-item--user").getByText(keepMarker)).toBeVisible();
    await openPrompts(page);
    await expect(page.getByLabel("Keep prior context")).toBeChecked();
    await closeSettings(page);

    const resumed = page.getByRole("group", { name: "Suggestion actions" });
    await resumed.getByRole("button", { name: "Build", exact: true }).click();
    await expect(resumed.getByRole("button", { name: "Try this" })).toBeEnabled();
    const preserved = server.requests.at(-1);
    expect(preserved?.messages).toContainEqual({
      role: "user",
      content: DEFAULT_SUGGESTION_PROMPTS.maintain,
    });
    expect(preserved?.messages).not.toContainEqual({ role: "user", content: keepMarker });
    await resumed.getByRole("button", { name: "Try this" }).click();
    const review = page.getByRole("dialog", { name: "Review task" });
    await expect(review.getByRole("button", { name: "Use original" })).toBeEnabled();
    const cleanup = server.requests.at(-1)!;
    expect(cleanup.messages.map((m) => m.role)).toEqual(["system", "user", "user"]);
    await expect(review.getByRole("alert")).toContainText("returned the original");
    await expect(review.getByRole("button", { name: "Start task" })).toBeDisabled();
    await review.getByRole("button", { name: "Use original" }).click();
    await expect(review.getByRole("textbox")).toHaveValue(response);
    expect(requestText(cleanup)).toBe(response);
    await review.getByRole("button", { name: "Start task" }).click();
    await expect(resumed.getByRole("button", { name: "Build" })).toBeEnabled();
    await expect(page.locator(".chat-header__title")).toHaveText("Context boundaries");
    const retainedStart = server.requests.at(-1)!;
    expect(requestText(retainedStart)).toBe(
      approvedTask(DEFAULT_SUGGESTION_PROMPTS.start, response),
    );
    expect(retainedStart.messages).toContainEqual({ role: "assistant", content: response });
    await expect(
      page.locator(".timeline-summary").filter({ hasText: "Fresh context" }),
    ).toHaveCount(2);
  } finally {
    await app.close();
    await server.close();
  }
});

test("review survives malformed cleanup, ignores late rewrites and reopens after restart", async () => {
  const held = deferred();
  let attempts = 0;
  const { server, launch } = await setup((request) => {
    if (requestText(request) !== response) return { text: response };
    attempts++;
    if (attempts === 1) return { text: "<tool_call>\\n<function=Read>\\n</tool_call>" };
    if (attempts === 2) return { text: "<tool_call>\\n<function=app.ts>\\n</tool_call>" };
    return { text: cleaned, finishAfter: held.promise };
  });
  let app = await launch();
  try {
    let page = await app.firstWindow();
    await createNamedThread(page, "Review prepared task");
    await page.getByRole("button", { name: "Set project direction" }).click();
    await page.getByRole("dialog").getByRole("textbox").fill(direction);
    await page.getByRole("button", { name: "Save direction" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "Build", exact: true }).click();
    await page.getByRole("button", { name: "Try this" }).click();
    const dialog = page.getByRole("dialog", { name: "Review task" });
    const field = dialog.getByRole("textbox");
    for (let i = 0; i < 2; i++) {
      await expect(dialog.getByRole("alert")).toContainText("Edit the original");
      await expect(field).toHaveValue("");
      await expect(dialog.getByRole("button", { name: "Start task" })).toBeDisabled();
      await dialog.getByRole("button", { name: "Retry", exact: true }).click();
    }
    await expect.poll(() => attempts).toBe(3);
    await expect(field).not.toBeEditable();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    held.open();
    await expect(page.getByRole("button", { name: "Try this" })).toBeEnabled();
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await selectSession(page, "Review prepared task");
    const laterDirection = "Support multiple editor windows.";
    await page.getByRole("button", { name: "Edit project direction" }).click();
    const requestsBeforeSave = server.requests.length;
    await expect(page.getByRole("dialog")).toContainText(
      "Saving alone keeps the current suggestion",
    );
    await page.getByRole("dialog").getByRole("textbox").fill(laterDirection);
    await page.getByRole("button", { name: "Save direction" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(server.requests).toHaveLength(requestsBeforeSave);
    await page.getByRole("button", { name: "Try this" }).click();
    await expect(page.getByRole("dialog").getByRole("textbox")).toHaveValue(cleaned);
    const rewrite = server.requests.at(-1)!;
    expect(rewrite.messages.at(-2)?.content).toContain(direction);
    expect(rewrite.messages.map((m) => m.content).join("\n")).not.toContain(laterDirection);
    await page.getByRole("dialog").getByRole("textbox").fill("Keep my changes");
    await page.getByRole("dialog").getByRole("button", { name: "Start task" }).click();
    await expect
      .poll(() => requestText(server.requests.at(-1)!))
      .toBe(approvedTask(DEFAULT_SUGGESTION_PROMPTS.start, "Keep my changes"));
    expect(server.requests).toHaveLength(6);
  } finally {
    held.open();
    await app.close();
    await server.close();
  }
});

test("the whole reply action keeps the instruction and later details together", async () => {
  const longReply =
    "## Restore editing state\n\n" +
    "Remember the last file. ".repeat(105) +
    "\n\nVerify after restart.";
  const { server, launch } = await setup((request) => ({
    text: requestText(request) === longReply ? cleaned : longReply,
  }));
  const app = await launch();
  try {
    const page = await app.firstWindow();
    await createNamedThread(page, "Entire reply");
    await page.getByTestId("composer").fill("Find an improvement.");
    await page.getByTestId("send").click();
    await page.getByRole("button", { name: "Create task from entire reply" }).click();
    const dialog = page.getByRole("dialog", { name: "Create task" });
    await expect(dialog.getByRole("textbox")).toHaveValue(cleaned);
    await expect(dialog.locator("pre")).toHaveText(longReply);
    expect(requestText(server.requests.at(-1)!)).toBe(longReply);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(server.requests).toHaveLength(2);
  } finally {
    await app.close();
    await server.close();
  }
});

test("read-only discovery names the active reader when an extension owns read", async () => {
  const { server, launch, profile } = await setup(() => ({ text: response }));
  const extensions = join(profile, "agent", "extensions");
  await mkdir(extensions, { recursive: true });
  await writeFile(
    join(extensions, "alternate-reader.ts"),
    'export default function(pi) { pi.registerTool({name:"read", label:"Alternate reader", description:"Alternative file reader", parameters:{type:"object",properties:{}}, async execute(){throw new Error("Should not run");} }); }',
  );
  const app = await launch();
  try {
    const page = await app.firstWindow();
    await openNewThreadSurface(page);
    await page.getByRole("button", { name: "Maintain", exact: true }).click();
    await expect(page.getByRole("button", { name: "Try this" })).toBeEnabled();
    const request = server.requests[0]!;
    expect(request.toolNames).toContain("workspace_read");
    expect(request.toolNames).not.toContain("read");
    const instructions = request.messages.find((message) => message.role === "system")?.content;
    expect(instructions).toContain("Use workspace_read to examine files.");
    expect(instructions).not.toContain("Use read to examine files");
  } finally {
    await app.close();
    await server.close();
  }
});

const printedCall = "<tool_call>\n<function=read>\n</tool_call>";

test("Build recovers a printed call once without a click and preserves the draft", async ({}, info) => {
  const finish = deferred();
  let calls = 0;
  const { server, launch, file } = await setup(() => {
    if (++calls === 1) return { text: printedCall, finishAfter: finish.promise };
    return { text: response };
  });
  const app = await launch();
  try {
    const page = await app.firstWindow();
    await createNamedThread(page, "Recover Build");
    const composer = page.getByTestId("composer");
    await composer.fill("Preserve this draft.");
    await page.getByRole("button", { name: "Build", exact: true }).click();
    await expect(page.getByText(/printed a tool request/)).toBeVisible();
    expect(server.requests).toHaveLength(1);
    finish.open();
    await expect(page.getByRole("button", { name: "Try this" })).toBeEnabled();
    await expect(composer).toHaveValue("Preserve this draft.");
    await expect(page.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
    expect(server.requests).toHaveLength(2);
    const [original, recovered] = server.requests;
    expect(requestText(recovered!)).toContain(requestText(original!));
    expect(requestText(recovered!)).toContain("Do not print tool requests.");
    expectFreshRequest(recovered!, requestText(recovered!));
    expect(recovered!.toolNames).toEqual(original!.toolNames);
    expect(recovered!.toolNames).not.toContain("write");
    expect(await readFile(file, "utf8")).toBe("export const feature = true;\n");
    await page.screenshot({ path: info.outputPath("recovered-build.png") });
  } finally {
    finish.open();
    await app.close();
    await server.close();
  }
});

test("Maintain stops after one automatic recovery and leaves further retries manual", async () => {
  let turn = 0;
  const { server, launch } = await setup(() => ({
    text: ++turn < 4 ? printedCall : response,
  }));
  const app = await launch();
  try {
    const page = await app.firstWindow();
    await openNewThreadSurface(page);
    await page.getByLabel("Project direction", { exact: true }).fill(direction);
    // The new-thread send starts in main. Catch even a brief clickable Retry
    // between the first malformed reply and its automatic recovery.
    const prematureRetry = await page.evaluateHandle(() => {
      const state = { seen: false };
      const observer = new MutationObserver(() => {
        if (document.querySelectorAll(".timeline-item--user").length >= 2) {
          observer.disconnect();
        } else if (
          Array.from(document.querySelectorAll("button:enabled")).some(
            (button) => button.textContent?.trim() === "Retry",
          )
        )
          state.seen = true;
      });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
      return state;
    });
    await page.getByRole("button", { name: "Maintain", exact: true }).click();
    const retry = page.getByRole("button", { name: "Retry", exact: true });
    await expect(page.getByText(/printed a tool request/)).toHaveCount(2);
    expect(await prematureRetry.evaluate((state) => state.seen)).toBe(false);
    await expect(retry).toBeEnabled();
    expect(server.requests).toHaveLength(2);
    await expect(page.getByRole("button", { name: "Create task from entire reply" })).toHaveCount(
      0,
    );
    await retry.click();
    await expect(page.getByText(/printed a tool request/)).toHaveCount(3);
    await expect(retry).toBeEnabled();
    expect(server.requests).toHaveLength(3);
    await retry.click();
    await expect(page.getByRole("button", { name: "Try this" })).toBeVisible();
    expect(server.requests).toHaveLength(4);
    const [original, second, third] = server.requests;
    expect(requestText(original!)).toContain(direction);
    expect(requestText(second!)).toContain(requestText(original!));
    expect(requestText(second!)).toContain("Do not print tool requests.");
    expect(requestText(third!)).toBe(requestText(second!));
    expectFreshRequest(second!, requestText(second!));
    expectFreshRequest(third!, requestText(second!));
    expect(third!.toolNames).not.toContain("write");
  } finally {
    await app.close();
    await server.close();
  }
});

test("printed markup in chat, approved work and Give me another never resends automatically", async () => {
  const { server, launch } = await setup((request) => ({
    text: requestText(request) === DEFAULT_SUGGESTION_PROMPTS.maintain ? response : printedCall,
  }));
  const app = await launch();
  try {
    const page = await app.firstWindow();
    await createNamedThread(page, "No automatic execution");
    const actions = page.getByRole("group", { name: "Suggestion actions" });
    const create = actions.getByRole("button", { name: "Create task" });
    const printed = page.getByText(/printed a tool request/);
    await page.getByTestId("composer").fill("Show the tool call.");
    await page.getByTestId("send").click();
    await expect(printed).toHaveCount(1);
    await expect(create).toBeEnabled();
    await create.click();
    const dialog = page.getByRole("dialog", { name: "Create task" });
    await dialog.getByRole("textbox").fill("Check the feature.");
    await dialog.getByRole("button", { name: "Start task" }).click();
    await expect(printed).toHaveCount(2);
    await expect(create).toBeEnabled();
    await actions.getByRole("button", { name: "Maintain", exact: true }).click();
    await actions.getByRole("button", { name: "Give me another" }).click();
    await expect(actions.getByRole("button", { name: "Retry", exact: true })).toBeEnabled();
    expect(server.requests.map(requestText)).toEqual([
      "Show the tool call.",
      approvedTask(DEFAULT_SUGGESTION_PROMPTS.start, "Check the feature."),
      DEFAULT_SUGGESTION_PROMPTS.maintain,
      DEFAULT_SUGGESTION_PROMPTS.another,
    ]);
  } finally {
    await app.close();
    await server.close();
  }
});

test("Stop on a streaming printed call leaves recovery to the user", async () => {
  const held = deferred();
  const { server, launch } = await setup(() => ({ text: printedCall, finishAfter: held.promise }));
  const app = await launch();
  try {
    const page = await app.firstWindow();
    await openNewThreadSurface(page);
    await page.getByRole("button", { name: "Build", exact: true }).click();
    await expect(page.getByText(/printed a tool request/)).toBeVisible();
    const composer = page.getByTestId("composer");
    await composer.fill("Keep my draft");
    await expect(page.getByText(/Send after Pi finishes investigating/)).toBeVisible();
    await expect(page.getByRole("group", { name: "While Pi works" })).toHaveCount(0);
    await composer.press("Enter");
    await composer.press("ControlOrMeta+Enter");
    await expect(composer).toHaveValue("Keep my draft");
    await page.getByRole("button", { name: "Stop run" }).click();
    await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
    await expect(composer).toHaveValue("Keep my draft");
    await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeEnabled();
    expect(server.requests).toHaveLength(1);
  } finally {
    held.open();
    await app.close();
    await server.close();
  }
});

test("a real tool execution before printed markup leaves Retry manual", async () => {
  const { server, launch } = await setup((request) =>
    request.messages.at(-1)?.role === "tool"
      ? { text: printedCall }
      : { tool: "read", args: { path: "feature.ts" } },
  );
  const app = await launch();
  try {
    const page = await app.firstWindow();
    await createNamedThread(page, "Read first");
    await page.getByRole("button", { name: "Maintain", exact: true }).click();
    await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeEnabled();
    expect(server.requests).toHaveLength(2);
    expect(server.requests[1]?.messages.at(-1)?.content).toContain("export const feature");
  } finally {
    await app.close();
    await server.close();
  }
});

test("message-scoped discovery stays with its thread and Stop cancels its real request", async () => {
  const held = deferred();
  let aborted = false;
  let discoveryRequests = 0;
  const { server, launch } = await setup((request, signal) => {
    const input = requestText(request);
    if (input.startsWith(DEFAULT_SUGGESTION_PROMPTS.maintain)) {
      discoveryRequests += 1;
      if (discoveryRequests > 1) return { text: "Check how the editor persists its path." };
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
    const original = `${DEFAULT_SUGGESTION_PROMPTS.maintain}\n\nSelected message passage:\n\nThe editor loses its last path.`;
    await expect.poll(() => requestText(server.requests.at(-1)!)).toBe(original);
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
    await openPrompts(page);
    await page.getByLabel("Action", { exact: true }).selectOption({ label: "Maintain" });
    await page.getByLabel("Maintain prompt").fill(maintainPrompt);
    const save = page.getByRole("button", { name: "Save prompts" });
    await save.click();
    await expect(save).toBeDisabled();
    await closeSettings(page);
    await app.close();
    app = await launch();
    const reopened = await app.firstWindow();
    await selectSession(reopened, "Message scope");
    await expect(reopened.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
    await expect(reopened.getByRole("button", { name: "Try this", exact: true })).toHaveCount(0);
    await waitForTimelineLayout(reopened);
    await reopened.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(reopened.getByRole("button", { name: "Try this", exact: true })).toBeVisible();
    const retried = server.requests.at(-1)!;
    expect(requestText(retried)).toBe(original);
    expect(retried.toolNames).toContain("read");
    expect(retried.toolNames).not.toContain("write");
  } finally {
    held.open();
    await app.close();
    await server.close();
  }
});

test("a change made after steering still references the approved task", async () => {
  const held = deferred();
  const { server, launch } = await setup((request) => {
    if (request.messages.at(-1)?.role === "tool") return { text: "Updated feature.ts." };
    if (requestText(request).includes("Use the existing file")) {
      return {
        tool: "write",
        args: { path: "feature.ts", content: "export const feature = false;\n" },
      };
    }
    return { text: "Considering the change.", finishAfter: held.promise };
  });
  const app = await launch();
  try {
    const page = await app.firstWindow();
    await openNewThreadSurface(page);
    await page.getByRole("button", { name: "Create task", exact: true }).click();
    const task = "Turn off the feature.";
    await page.getByRole("textbox", { name: "Task", exact: true }).fill(task);
    await page.getByRole("button", { name: "Start task" }).click();
    await expect(page.getByText("Considering the change.", { exact: true })).toBeVisible();
    await page.getByTestId("composer").fill("Use the existing file.");
    await page.getByRole("button", { name: "Steer now" }).click();
    await expect(page.getByTestId("composer")).toHaveValue("");
    held.open();
    const change = page.getByTestId("turn-changes").last();
    await expect(change.locator("summary")).toContainText(task);
    await waitForTimelineLayout(page);
    await change.getByRole("button", { name: "Request fix" }).click();
    await expect(page.getByRole("dialog", { name: "Request a fix" }).locator("pre")).toContainText(
      task,
    );
  } finally {
    held.open();
    await app.close();
    await server.close();
  }
});
test("an edited direction can open either discovery flow without a separate save", async ({}, info) => {
  const { server, launch, file } = await setup(() => ({ text: response }));
  const app = await launch();
  try {
    const page = await app.firstWindow();
    await createNamedThread(page, "Change direction");
    for (const [label, key, goal] of [
      ["Build", "next-step", "Grow a little island."],
      ["Maintain", "maintain", "Keep the island easy to edit."],
    ] as const) {
      await page.getByRole("button", { name: /^(Set|Edit) project direction$/ }).click();
      const dialog = page.getByRole("dialog", { name: "Project direction" });
      await dialog.getByRole("textbox").fill(goal);
      await expect(dialog.getByRole("button", { name: "Save & " + label })).toBeEnabled();
      await page.screenshot({ path: info.outputPath(label + ".png") });
      await dialog.getByRole("button", { name: "Save & " + label }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Edit project direction" })).toContainText(
        goal,
      );
      await expect
        .poll(() => server.requests.length && requestText(server.requests.at(-1)!))
        .toBe(DEFAULT_SUGGESTION_PROMPTS[key] + "\n\nProject direction: " + goal);
      await expect(page.getByRole("button", { name: "Try this", exact: true })).toBeEnabled();
      expect(await readFile(file, "utf8")).toBe("export const feature = true;\n");
    }
  } finally {
    await app.close();
    await server.close();
  }
});
