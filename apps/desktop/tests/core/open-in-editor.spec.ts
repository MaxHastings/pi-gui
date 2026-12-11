import { expect, test } from "@playwright/test";
import { hasEditorIcon } from "../../src/ui/editor-icons";
import {
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";

test("keeps editor and folder commands inside Actions", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspace = await makeWorkspace("open-in-editor");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspace],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspace);

    const actions = window.getByTestId("thread-header-menu");
    const mainButton = window.getByTestId("open-in-editor");
    const trigger = window.getByTestId("open-in-editor-menu-trigger");
    const sidePanel = window.getByTestId("toggle-side-panel");
    await expect(sidePanel).toBeVisible();
    await expect(sidePanel.getByText("Side panel", { exact: true })).toBeVisible();
    expect((await sidePanel.boundingBox())?.height).toBeGreaterThanOrEqual(36);
    await expect(actions).toHaveText("Actions…");
    await expect(mainButton).toHaveCount(0);
    await expect(trigger).toHaveCount(0);

    const listEditors = () =>
      window.evaluate(async () => {
        const app = globalThis.window.piApp;
        if (!app) throw new Error("piApp IPC bridge is unavailable");
        return app.listEditors();
      });
    const list = await listEditors();
    await actions.click();
    await expect(actions).toHaveAttribute("aria-expanded", "true");
    const menu = window.locator(".chat-header__menu");
    const folder = menu.getByTestId("open-in-editor-folder");
    await expect(folder).toBeVisible();
    const preferred =
      list.editors.find(({ id }) => id === list.preferredEditorId) ?? list.editors[0];
    if (preferred) {
      await expect(mainButton).toHaveText(`Open in ${preferred.shortLabel}`);
      await expect(mainButton.locator("svg")).toHaveCount(hasEditorIcon(preferred.id) ? 1 : 0);
    } else {
      await expect(mainButton).toHaveCount(0);
    }
    if (list.editors.length > 1) {
      await trigger.click();
      await expect(trigger).toHaveAttribute("aria-expanded", "true");
      const choices = menu.getByTestId("open-in-editor-menu");
      for (const editor of list.editors) {
        await expect(choices.getByTestId(`open-in-editor-${editor.id}`)).toContainText(
          editor.label,
        );
      }
      const other = list.editors.find((editor) => editor.id !== preferred?.id)!;
      await choices.getByTestId(`open-in-editor-${other.id}`).click();
      await expect(choices).toHaveCount(0);
      await expect(mainButton).toHaveText(`Open in ${other.shortLabel}`);
      expect((await listEditors()).preferredEditorId).toBe(other.id);
    } else {
      await expect(trigger).toHaveCount(0);
    }

    await window.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await actions.click();
    type FolderFixture = typeof globalThis & { openedActionsFolder?: string };
    await harness.electronApp.evaluate(({ shell }) => {
      shell.openPath = (path) => {
        (globalThis as FolderFixture).openedActionsFolder = path;
        return Promise.resolve("");
      };
    });
    await folder.click();
    await expect(actions).toHaveAttribute("aria-expanded", "false");
    await expect
      .poll(() =>
        harness.electronApp.evaluate(() => (globalThis as FolderFixture).openedActionsFolder),
      )
      .toBe(workspace);

    const state = await getDesktopState(window);
    const selected = state.workspaces.find((entry) => entry.path === workspace);
    expect(selected).toBeDefined();
    const rejection = await window.evaluate(async (workspaceId: string) => {
      const app = globalThis.window.piApp;
      if (!app) {
        throw new Error("piApp IPC bridge is unavailable");
      }
      try {
        await app.openWorkspaceInEditor(workspaceId, "not-a-real-editor");
        return "resolved";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    }, selected?.id ?? "");
    expect(rejection).toContain("Unknown editor");

    await harness.electronApp.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(720, 840);
    });
    await expect.poll(() => window.evaluate(() => innerWidth)).toBeLessThanOrEqual(740);
    await expect(actions.getByText("Actions", { exact: true })).toBeVisible();
  } finally {
    await harness.close();
  }
});
