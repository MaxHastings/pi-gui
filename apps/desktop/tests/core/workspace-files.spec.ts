import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  selectSidePanel,
  makeUserDataDir,
  makeWorkspace,
} from "../helpers/electron-app";
import { seedScriptedProvider, startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

async function expectConversationFileExplorerSplit(window: Page): Promise<void> {
  const conversation = window.locator(".canvas--thread");
  const editor = window.getByTestId("file-editor");
  const explorer = window.getByTestId("file-explorer");
  await expect(conversation).toBeVisible();
  await expect(editor).toBeVisible();
  await expect(explorer).toBeVisible();

  const conversationBox = await conversation.boundingBox();
  const editorBox = await editor.boundingBox();
  const explorerBox = await explorer.boundingBox();
  expect(conversationBox).not.toBeNull();
  expect(editorBox).not.toBeNull();
  expect(explorerBox).not.toBeNull();
  if (!conversationBox || !editorBox || !explorerBox) {
    throw new Error("Expected conversation, editor, and explorer boxes");
  }

  expect(conversationBox.x + conversationBox.width).toBeLessThanOrEqual(editorBox.x + 2);
  expect(editorBox.x + editorBox.width).toBeLessThanOrEqual(explorerBox.x + 2);
  expect(Math.abs(editorBox.y - explorerBox.y)).toBeLessThan(8);
  await expect(window.locator(".diff-panel")).toHaveCount(0);
}

async function expectFileCopyFeedback(
  window: Page,
  editor: Locator,
  content: string,
): Promise<void> {
  type PendingCopy = { readonly text: string; readonly complete: (succeeds: boolean) => void };
  type ClipboardFixture = typeof globalThis & { pendingCopy?: PendingCopy };
  await window.evaluate(() => {
    const state = globalThis as ClipboardFixture;
    navigator.clipboard.writeText = (text) =>
      new Promise<void>((resolve, reject) => {
        state.pendingCopy = {
          text,
          complete: (succeeds) => {
            delete state.pendingCopy;
            if (succeeds) resolve();
            else reject(new Error("Clipboard denied"));
          },
        };
      });
  });

  const copyFile = editor.getByRole("button", { name: "Copy file", exact: true });
  const status = editor.getByRole("status");
  const pendingText = () =>
    window.evaluate(() => (globalThis as ClipboardFixture).pendingCopy?.text);
  const complete = (succeeds: boolean) =>
    window.evaluate(
      (allowed) => (globalThis as ClipboardFixture).pendingCopy?.complete(allowed),
      succeeds,
    );

  await copyFile.click();
  await expect.poll(pendingText).toBe(content);
  await expect(status).toBeEmpty();
  await complete(true);
  await expect(status).toHaveText("Copied");

  await copyFile.click();
  await expect.poll(pendingText).toBe(content);
  await expect(status).toBeEmpty();
  await complete(false);
  await expect(status).toHaveText("Couldn’t copy");
  await expect(status).toBeEmpty();
}

test("Files workbench puts the explorer to the right of an open file pane", async () => {
  test.setTimeout(45_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("plain-files-workspace");
  const relativePath = join("src", "nested", "app.ts");
  const filePath = join(workspacePath, relativePath);
  const content = `export const ready = true;\n// ${"long line ".repeat(90)}\n`;
  await mkdir(join(workspacePath, "src", "nested"), { recursive: true });
  await writeFile(filePath, content, "utf8");

  const provider = await startScriptedOpenAiServer(() => ({
    text: "Clarify the public API with a short example.",
  }));
  const agentDir = join(userDataDir, "agent");
  await seedScriptedProvider(agentDir, provider.baseUrl);
  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Plain folder files");
    await selectSidePanel(window, "Files");

    const workbench = window.getByTestId("file-workbench");
    await expect(workbench).toBeVisible();
    await expect(window.locator(".diff-panel")).toHaveCount(0);
    await expect(window.getByTestId("file-workbench-filter")).toHaveAttribute(
      "placeholder",
      "Filter files…",
    );
    await expectConversationFileExplorerSplit(window);

    const tree = window.getByTestId("file-workbench-tree");
    await expect(
      tree.locator('.file-workbench__tree-row--file[data-file-path="README.md"]'),
    ).toBeVisible();
    await expect(
      tree.locator('.file-workbench__tree-row--file[data-file-path="src/nested/app.ts"]'),
    ).toHaveCount(0);

    const srcFolder = tree.getByRole("button", { name: "src", exact: true });
    const nestedFolder = tree.getByRole("button", { name: "nested", exact: true });
    await srcFolder.click();
    await nestedFolder.click();
    await expect(
      tree.locator('.file-workbench__tree-row--file[data-file-path="src/nested/app.ts"]'),
    ).toBeVisible();
    await tree
      .locator('.file-workbench__tree-row--file[data-file-path="src/nested/app.ts"]')
      .click();

    const editor = window.getByTestId("file-editor");
    await expect(editor.getByTestId("file-workbench-tab")).toContainText("app.ts");
    await expect(editor.getByTestId("file-editor-breadcrumb")).toContainText("src");
    await expect(editor.getByTestId("file-workbench-preview")).toContainText("export const ready");
    await expect(
      window.getByTestId("file-explorer").getByTestId("file-workbench-preview"),
    ).toHaveCount(0);

    await window.getByTestId("file-workbench-filter").fill("app.ts");
    await expect(
      tree.locator('.file-workbench__tree-row--file[data-file-path="README.md"]'),
    ).toHaveCount(0);
    await expect(
      tree.locator('.file-workbench__tree-row--file[data-file-path="src/nested/app.ts"]'),
    ).toBeVisible();

    const breadcrumb = editor.getByTestId("file-editor-breadcrumb");
    await breadcrumb.getByRole("button", { name: "Reveal src in Files" }).press("Enter");
    await expect(window.getByTestId("file-workbench-filter")).toHaveValue("");
    await expect(srcFolder).toBeFocused();
    await expect(tree.locator('[data-file-path="README.md"]')).toBeVisible();

    await srcFolder.click();
    await expect(srcFolder).toHaveAttribute("aria-expanded", "false");
    await breadcrumb.getByRole("button", { name: "Reveal nested in Files" }).click();
    await expect(srcFolder).toHaveAttribute("aria-expanded", "true");
    await expect(nestedFolder).toHaveAttribute("aria-expanded", "true");
    await expect(nestedFolder).toBeFocused();
    await expect(editor.getByTestId("file-workbench-tab")).toHaveCount(1);
    await expect(breadcrumb.locator('[aria-current="page"]')).toHaveText("app.ts");
    await expect(editor.getByTestId("file-workbench-preview")).toContainText("export const ready");
    await expectFileCopyFeedback(window, editor, content);

    type MenuFixture = typeof globalThis & {
      fileMenu: {
        choice: string | null;
        items: { label: string; enabled: boolean; checked: boolean }[];
        copiedText?: string;
        revealed?: string;
        launched?: string;
      };
    };
    const editorList = await window.evaluate(() => globalThis.window.piApp!.listEditors());
    await harness.electronApp.evaluate(
      ({ BrowserWindow, clipboard, Menu, shell }, absolutePath) => {
        const state = ((globalThis as MenuFixture).fileMenu = { choice: null, items: [] });
        const owner = BrowserWindow.getAllWindows()[0]!;
        clipboard.writeText = (text) => {
          state.copiedText = text;
        };
        shell.showItemInFolder = (path) => {
          state.revealed = path;
        };
        const childProcess = process.getBuiltinModule("node:child_process")!;
        const events = process.getBuiltinModule("node:events")!;
        const spawn = childProcess.spawn;
        childProcess.spawn = ((...args: Parameters<typeof spawn>) => {
          if (!Array.isArray(args[1]) || !args[1].includes(absolutePath)) {
            return Reflect.apply(spawn, childProcess, args) as ReturnType<typeof spawn>;
          }
          state.launched = absolutePath;
          const child = new events.EventEmitter() as unknown as ReturnType<typeof spawn>;
          child.unref = () => undefined;
          queueMicrotask(() => {
            child.emit("spawn");
            child.emit("exit", 0, null);
          });
          return child;
        }) as typeof spawn;
        Menu.prototype.popup = function (this: InstanceType<typeof Menu>, options) {
          state.items = this.items
            .filter((item) => item.type !== "separator")
            .map(({ label, enabled, checked }) => ({ label, enabled, checked }));
          const chosen = this.items.find((item) => item.label === state.choice && item.enabled);
          if (chosen) Reflect.apply(chosen.click, chosen, [chosen, owner, {}]);
          options?.callback?.();
        };
      },
      filePath,
    );
    const menuState = () =>
      harness.electronApp.evaluate(() => (globalThis as MenuFixture).fileMenu);
    const preview = editor.getByTestId("file-workbench-preview");
    const firstLine = preview.locator('[data-line="1"]');
    const reveal = process.platform === "darwin" ? "Reveal in Finder" : "Reveal in File Manager";
    const choose = async (choice: string | null) => {
      await harness.electronApp.evaluate((_electron, label) => {
        (globalThis as MenuFixture).fileMenu.choice = label;
      }, choice);
      await firstLine.click({ button: "right", position: { x: 12, y: 8 } });
    };

    await choose(null);
    await expect
      .poll(async () => (await menuState()).items.map(({ label }) => label))
      .toEqual([
        "Build",
        "Maintain",
        "Create task",
        "Copy selection",
        "Copy relative path",
        reveal,
        "Open in Editor",
        "Toggle Line Wrap",
      ]);
    expect((await menuState()).items.find(({ label }) => label === "Copy selection")?.enabled).toBe(
      false,
    );
    expect((await menuState()).items.find(({ label }) => label === "Open in Editor")?.enabled).toBe(
      editorList.editors.length > 0,
    );
    expect(
      (await menuState()).items.find(({ label }) => label === "Toggle Line Wrap")?.checked,
    ).toBe(true);

    await firstLine.evaluate((line) => {
      const range = document.createRange();
      range.selectNodeContents(line);
      const selection = document.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await choose("Copy selection");
    await expect
      .poll(async () => (await menuState()).items.find(({ label }) => label === "Copy selection"))
      .toMatchObject({
        label: "Copy selection",
        enabled: true,
      });
    await expect
      .poll(async () => (await menuState()).copiedText)
      .toBe("export const ready = true;");
    await choose("Copy relative path");
    await expect.poll(async () => (await menuState()).copiedText).toBe(relativePath);
    await choose(reveal);
    await expect.poll(async () => (await menuState()).revealed).toBe(filePath);
    if (editorList.editors.length) {
      await choose("Open in Editor");
      await expect.poll(async () => (await menuState()).launched).toBe(filePath);
    }
    await choose("Toggle Line Wrap");
    await expect(firstLine).toHaveCSS("white-space", "pre");
    await expect
      .poll(() =>
        editor
          .locator(".file-editor__body")
          .evaluate((body) => body.scrollWidth > body.clientWidth),
      )
      .toBe(true);
    await choose("Toggle Line Wrap");
    await expect(firstLine).toHaveCSS("white-space", "pre-wrap");
    expect(
      (await menuState()).items.find(({ label }) => label === "Toggle Line Wrap")?.checked,
    ).toBe(false);

    const taskDialog = window.getByRole("dialog", { name: "Create task" });
    const beforeTaskDrafts = provider.requests.length;
    await choose("Create task");
    await expect(taskDialog.locator("pre")).toContainText(`${relativePath}:1`);
    await expect(taskDialog.locator("pre")).toContainText("export const ready = true;");
    const taskText = taskDialog.getByRole("textbox", { name: "Task" });
    await taskText.fill("Document this export.");
    await writeFile(filePath, "export const changed = true;\n");
    await taskDialog.getByRole("button", { name: "Start task" }).click();
    await expect(taskDialog.getByRole("alert")).toContainText("selected code changed");
    await expect(taskText).toHaveValue("Document this export.");
    expect(provider.requests).toHaveLength(beforeTaskDrafts);
    await writeFile(filePath, content);
    await taskDialog.getByRole("button", { name: "Cancel" }).click();
    await tree.locator(`[data-file-path="${relativePath}"]`).click({ button: "right" });
    await window
      .locator(".workflow-action-menu")
      .getByRole("button", { name: "Create task" })
      .click();
    await expect(taskDialog.locator("pre")).toHaveText(`File: ${relativePath}`);
    await taskDialog.getByRole("button", { name: "Cancel" }).click();
    await nestedFolder.click({ button: "right" });
    await window
      .locator(".workflow-action-menu")
      .getByRole("button", { name: "Create task" })
      .click();
    await expect(taskDialog.locator("pre")).toHaveText("Folder: src/nested");
    await taskDialog.getByRole("button", { name: "Cancel" }).click();
    expect(provider.requests).toHaveLength(beforeTaskDrafts);

    const providerPrompt = () =>
      provider.requests
        .at(-1)
        ?.messages.filter(({ role }) => role === "user")
        .at(-1)?.content;
    for (const action of ["Build", "Maintain"] as const) {
      await choose(action);
      const prompt = window.locator(".timeline-item--user").last();
      await expect(prompt).toContainText(
        action === "Build" ? "one useful capability to add" : "source of friction",
      );
      await expect(prompt).toContainText(`Code excerpt in ${relativePath}:1`);
      await expect(window.getByRole("button", { name: "Try this", exact: true })).toBeVisible();
      expect(providerPrompt()).toContain(
        `\n\nCode excerpt in ${relativePath}:1:\n\n    export const ready = true;`,
      );
    }
    await tree.locator(`[data-file-path="${relativePath}"]`).click({ button: "right" });
    await window
      .getByRole("button", { name: "Maintain", exact: true })
      .and(window.locator(".workflow-action-menu button"))
      .click();
    await expect(window.locator(".timeline-item--user").last()).toContainText(
      `Focus on this file: ${relativePath}`,
    );
    const choices = window.getByRole("group", { name: "Suggestion actions" });
    await expect(choices.getByRole("button", { name: "Try this" })).toBeVisible();
    expect(providerPrompt()).toContain(`\n\nFocus on this file: ${relativePath}`);
    await nestedFolder.click({ button: "right" });
    await window.locator(".workflow-action-menu").getByRole("button", { name: "Build" }).click();
    await expect(window.locator(".timeline-item--user").last()).toContainText(
      "Focus on this directory: src/nested",
    );
    await expect(choices.getByRole("button", { name: "Try this" })).toBeVisible();
    expect(providerPrompt()).toContain("\n\nFocus on this directory: src/nested");
    await choices.getByRole("button", { name: "Try this" }).click();
    const review = window.getByRole("dialog", { name: "Review task" });
    await expect(review.getByRole("button", { name: "Use original" })).toBeEnabled();
    await review.getByText("Discovery context included with task").click();
    await expect(review.locator("pre").last()).toContainText("Focus on this directory: src/nested");
    expect(provider.requests.at(-1)?.messages.at(-2)?.content).toContain(
      "Focus on this directory: src/nested",
    );
    await review.getByRole("button", { name: "Cancel" }).click();
  } finally {
    await harness.close();
    await provider.close();
  }
});

test("Files explorer drops the previous workspace tree after a folder switch", async () => {
  test.setTimeout(45_000);
  const userDataDir = await makeUserDataDir();
  const alphaPath = await makeWorkspace("alpha-files-workspace");
  const bravoPath = await makeWorkspace("bravo-files-workspace");
  await writeFile(join(alphaPath, "alpha-only.md"), "# alpha\n", "utf8");
  await writeFile(join(bravoPath, "bravo-only.md"), "# bravo\n", "utf8");

  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [alphaPath, bravoPath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Alpha files", { workspaceName: "alpha-files-workspace" });
    await createNamedThread(window, "Bravo files", { workspaceName: "bravo-files-workspace" });
    await window.locator(".session-row__select", { hasText: "Alpha files" }).click();
    await selectSidePanel(window, "Files");
    const tree = window.getByTestId("file-workbench-tree");
    await expect(
      tree.locator('.file-workbench__tree-row--file[data-file-path="alpha-only.md"]'),
    ).toBeVisible();
    await expect(
      tree.locator('.file-workbench__tree-row--file[data-file-path="bravo-only.md"]'),
    ).toHaveCount(0);

    await window.locator(".session-row__select", { hasText: "Bravo files" }).click();
    const workbench = window.getByTestId("file-workbench");
    if ((await workbench.count()) === 0) {
      await selectSidePanel(window, "Files");
    }
    await expect(workbench).toBeVisible();
    await expect(
      workbench.locator('.file-workbench__tree-row--file[data-file-path="bravo-only.md"]'),
    ).toBeVisible();
    await expect(
      workbench.locator('.file-workbench__tree-row--file[data-file-path="alpha-only.md"]'),
    ).toHaveCount(0);
  } finally {
    await harness.close();
  }
});

test("keeps the active file tab visible when the tab strip overflows", async ({}, info) => {
  const workspace = await makeWorkspace("file-tab-overflow");
  const names = Array.from(
    { length: 8 },
    (_, index) => `source-module-with-a-long-name-${index + 1}.ts`,
  );
  await Promise.all(names.map((name) => writeFile(join(workspace, name), `// ${name}\n`)));
  await writeFile(join(workspace, "opaque.bin"), Buffer.from([1, 0, 2]));

  const harness = await launchDesktop(await makeUserDataDir(), {
    initialWorkspaces: [workspace],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Check file tabs");
    await selectSidePanel(window, "Files");
    const tree = window.getByTestId("file-workbench-tree");
    const editor = window.getByTestId("file-editor");
    const strip = editor.locator(".file-editor__tabs");
    const active = strip.locator(".file-editor__tab--active");
    const selectFile = (name: string) => tree.getByRole("button", { name, exact: true }).click();
    const expectActiveFile = async (name: string) => {
      await expect(active.getByRole("button", { name, exact: true })).toHaveAttribute(
        "aria-current",
        "page",
      );
      await expect(
        editor.getByTestId("file-editor-breadcrumb").locator('[aria-current="page"]'),
      ).toHaveText(name);
      await expect
        .poll(() =>
          active.evaluate((tab) => {
            const box = tab.getBoundingClientRect();
            const container = tab.parentElement!.getBoundingClientRect();
            return box.left >= container.left - 1 && box.right <= container.right + 1;
          }),
        )
        .toBe(true);
      await expect(editor.getByRole("button", { name: "Build from this code" })).toBeEnabled();
      await expect(editor.getByRole("button", { name: "Maintain from this code" })).toBeEnabled();
      await expect(
        editor.getByRole("button", { name: "Create task from this code" }),
      ).toBeEnabled();
    };
    const firstFile = tree.getByRole("button", { name: names[0], exact: true });
    await expect(firstFile).toHaveAttribute("aria-description", "1 line");
    await expect(tree.getByRole("button", { name: "opaque.bin", exact: true })).not.toHaveAttribute(
      "aria-description",
      /lines?/,
    );
    for (const name of names) await selectFile(name);
    await expect
      .poll(() => strip.evaluate((list) => list.scrollWidth > list.clientWidth))
      .toBe(true);
    await expectActiveFile(names[7]!);
    await harness.electronApp.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(720, 840);
    });
    await expect.poll(() => window.evaluate(() => innerWidth)).toBeLessThanOrEqual(740);
    const drawer = window.getByTestId("sidebar-drawer-backdrop");
    await expect(drawer).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expectActiveFile(names[7]!);
    await window.screenshot({ path: info.outputPath("files-narrow.png") });
    await active.getByRole("button", { name: `Close ${names[7]}` }).click();
    await expectActiveFile(names[6]!);
    await selectFile(names[0]!);
    await expectActiveFile(names[0]!);
    await writeFile(join(workspace, names[0]!), "first\nsecond\nthird");
    await window.getByTestId("file-explorer").getByRole("button", { name: "Refresh" }).click();
    await expect(firstFile).toHaveAttribute("aria-description", "3 lines");
  } finally {
    await harness.close();
  }
});
