import { clipboard, Menu, shell, type BrowserWindow } from "electron";
import path from "node:path";
import type { EditorService } from "../editors/editor-service";
import { resolveExistingWorkspacePath, resolveWorkspacePath } from "./workspace-paths";

type Action = "copy-selection" | "copy-path" | "reveal" | "open" | "toggle-wrap";

export async function showFilePreviewMenu(
  window: BrowserWindow,
  editors: EditorService,
  options: {
    readonly workspacePath: string;
    readonly filePath: string;
    readonly selectionText: string;
    readonly lineWrap: boolean;
  },
): Promise<boolean> {
  const { workspacePath, filePath, selectionText, lineWrap } = options;
  const relativePath = path.relative(workspacePath, resolveWorkspacePath(workspacePath, filePath));
  const list = await editors.list().catch(() => undefined);
  const editorId = list?.preferredEditorId ?? list?.editors[0]?.id;
  if (window.isDestroyed()) return false;

  const action = await new Promise<Action | null>((resolve) => {
    Menu.buildFromTemplate([
      {
        label: "Copy selection",
        enabled: selectionText.length > 0,
        click: () => resolve("copy-selection"),
      },
      { label: "Copy relative path", click: () => resolve("copy-path") },
      { type: "separator" },
      {
        label: process.platform === "darwin" ? "Reveal in Finder" : "Reveal in File Manager",
        click: () => resolve("reveal"),
      },
      { label: "Open in Editor", enabled: editorId !== undefined, click: () => resolve("open") },
      { type: "separator" },
      {
        label: "Toggle Line Wrap",
        type: "checkbox",
        checked: lineWrap,
        click: () => resolve("toggle-wrap"),
      },
    ]).popup({ window, callback: () => resolve(null) });
  });

  if (window.isDestroyed()) return false;
  switch (action) {
    case "copy-selection":
      clipboard.writeText(selectionText);
      break;
    case "copy-path":
      clipboard.writeText(relativePath);
      break;
    case "reveal":
      shell.showItemInFolder(await resolveExistingWorkspacePath(workspacePath, filePath));
      break;
    case "open":
      if (editorId)
        await editors.open(await resolveExistingWorkspacePath(workspacePath, filePath), editorId);
      break;
    case "toggle-wrap":
      return true;
  }
  return false;
}
