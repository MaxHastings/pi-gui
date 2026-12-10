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

async function expectFileCopyFeedback(window: Page, editor: Locator): Promise<void> {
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
  await expect.poll(pendingText).toBe("export const ready = true;\n");
  await expect(status).toBeEmpty();
  await complete(true);
  await expect(status).toHaveText("Copied");

  await copyFile.click();
  await expect.poll(pendingText).toBe("export const ready = true;\n");
  await expect(status).toBeEmpty();
  await complete(false);
  await expect(status).toHaveText("Couldn’t copy");
  await expect(status).toBeEmpty();
}

test("Files workbench puts the explorer to the right of an open file pane", async () => {
  test.setTimeout(45_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("plain-files-workspace");
  await mkdir(join(workspacePath, "src", "nested"), { recursive: true });
  await writeFile(
    join(workspacePath, "src", "nested", "app.ts"),
    "export const ready = true;\n",
    "utf8",
  );

  const harness = await launchDesktop(userDataDir, {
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
    await expectFileCopyFeedback(window, editor);

    // Observe the native menu without changing the user's clipboard in the core lane.
    await harness.electronApp.evaluate(({ Menu }) => {
      const state = globalThis as typeof globalThis & { contextLabels: readonly string[] };
      state.contextLabels = [];
      Menu.prototype.popup = function (this: InstanceType<typeof Menu>) {
        state.contextLabels = this.items.map((item) => item.label);
      };
    });
    const firstLine = editor.getByTestId("file-workbench-preview").locator('[data-line="1"]');
    await firstLine.evaluate((line) => {
      const range = document.createRange();
      range.selectNodeContents(line);
      const selection = document.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await firstLine.click({ button: "right", position: { x: 12, y: 8 } });
    await expect
      .poll(() =>
        harness.electronApp.evaluate(
          () =>
            (globalThis as typeof globalThis & { contextLabels: readonly string[] }).contextLabels,
        ),
      )
      .toEqual(["Copy"]);
  } finally {
    await harness.close();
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
