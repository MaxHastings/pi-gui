import { suggestionGoalChanges } from "./project-goal";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import type {
  SessionRecord,
  WorkspaceRecord,
  WorktreeRecord,
} from "../../../contracts/desktop-state";
import type { SuggestionSource } from "../../../contracts/code-suggestion";
import type { PiDesktopApi } from "../../../contracts/ipc";
import { FileEditorPane } from "./file-editor-pane";
import { FileExplorer, type FileExplorerHandle } from "./file-explorer";
import {
  activateFile,
  closeFile,
  openFile,
  openFileAtLine,
  type FileWorkbenchTabs,
} from "./file-workbench-state";

interface FileWorkbenchProps {
  readonly api: PiDesktopApi;
  readonly workspace: WorkspaceRecord;
  readonly worktree: WorktreeRecord | undefined;
  readonly sessionStatus: SessionRecord["status"];
  readonly tabs: FileWorkbenchTabs;
  readonly onSuggest: (source: SuggestionSource) => void;
  readonly onTabsChange: Dispatch<SetStateAction<FileWorkbenchTabs>>;
}

export function FileWorkbench({
  api,
  workspace,
  worktree,
  sessionStatus,
  tabs,
  onSuggest,
  onTabsChange,
}: FileWorkbenchProps) {
  const [files, setFiles] = useState<readonly string[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const requestIdRef = useRef(0);
  const explorerRef = useRef<FileExplorerHandle>(null);
  const loadLineCounts = useCallback(
    (paths: readonly string[]) => api.getWorkspaceFileLineCounts(workspace.id, paths),
    [api, workspace.id],
  );

  const refresh = useCallback(
    (options: { readonly force?: boolean } = {}) => {
      const requestId = ++requestIdRef.current;
      setLoading(true);
      setListError(null);
      void api
        .listWorkspaceFiles(workspace.id, { force: options.force ?? false })
        .then((listed) => {
          if (requestIdRef.current !== requestId) {
            return;
          }
          setFiles(listed);
        })
        .catch((error: unknown) => {
          if (requestIdRef.current !== requestId) {
            return;
          }
          console.error("[renderer] listWorkspaceFiles failed", error);
          setListError("Couldn't load files");
        })
        .finally(() => {
          if (requestIdRef.current !== requestId) {
            return;
          }
          setLoading(false);
        });
    },
    [api, workspace.id],
  );

  useEffect(() => {
    const reload = () => refresh({ force: true });
    suggestionGoalChanges.addEventListener("change", reload);
    return () => suggestionGoalChanges.removeEventListener("change", reload);
  }, [refresh]);

  const prevStatusRef = useRef(sessionStatus);
  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = sessionStatus;
    if (prev === "running" && sessionStatus !== "running") {
      refresh({ force: true });
    }
  }, [refresh, sessionStatus]);

  useEffect(() => {
    setFiles(null);
    setListError(null);
    refresh();
    return () => {
      requestIdRef.current += 1;
    };
  }, [refresh]);

  return (
    <section
      className="side-panel file-workbench file-workbench--split"
      data-testid="file-workbench"
    >
      <FileEditorPane
        key={workspace.id}
        api={api}
        tabs={tabs}
        worktree={worktree}
        workspace={workspace}
        onSuggest={(source, intent) => {
          onTabsChange((current) =>
            openFileAtLine(current, source.path, source.line, source.endLine),
          );
          const file = { ...source, workspaceId: workspace.id };
          onSuggest(
            intent ? { kind: "project", intent, location: { ...file, kind: "code" } } : file,
          );
        }}
        onActivate={(path) => onTabsChange((current) => activateFile(current, path))}
        onClose={(path) => onTabsChange((current) => closeFile(current, path))}
        onOpenReference={({ path, line }) =>
          onTabsChange((current) => openFileAtLine(current, path, line))
        }
        onRevealDirectory={(path) => explorerRef.current?.revealDirectory(path)}
      />
      <FileExplorer
        ref={explorerRef}
        error={listError}
        files={files}
        loading={loading}
        loadLineCounts={loadLineCounts}
        selectedPath={tabs.active}
        onSuggest={(path, kind, intent) =>
          onSuggest({
            kind: "project",
            intent,
            location: { kind, path, workspaceId: workspace.id },
          })
        }
        onRefresh={() => refresh({ force: true })}
        onSelect={(path) => onTabsChange((current) => openFile(current, path))}
      />
    </section>
  );
}
