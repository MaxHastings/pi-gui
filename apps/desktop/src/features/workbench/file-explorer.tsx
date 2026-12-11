import {
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type Ref,
} from "react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FileIcon,
  FolderIcon,
  RefreshIcon,
} from "../../ui/icons";
import { WORKFLOW_ACTIONS, type WorkflowIntent } from "../../../contracts/code-suggestion";
import { ancestorDirectoryPaths } from "./file-workbench-state";
import { useFileLineCounts } from "./use-file-line-counts";
import { buildFileTree, filterWorkspaceFiles, type FileTreeNode } from "./file-tree";

export interface FileExplorerHandle {
  revealDirectory(path: string): void;
}

interface FileExplorerProps {
  readonly ref: Ref<FileExplorerHandle>;
  readonly files: readonly string[] | null;
  readonly loading: boolean;
  readonly loadLineCounts: (paths: readonly string[]) => Promise<readonly (number | null)[]>;
  readonly error: string | null;
  readonly selectedPath: string | null;
  readonly onSelect: (path: string) => void;
  readonly onSuggest: (path: string, kind: FileTreeNode["kind"], intent: WorkflowIntent) => void;
  readonly onRefresh: () => void;
}

export function FileExplorer({
  ref,
  files,
  loading,
  loadLineCounts,
  error,
  selectedPath,
  onSelect,
  onRefresh,
  onSuggest,
}: FileExplorerProps) {
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [directoryToReveal, setDirectoryToReveal] = useState<string | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuTarget, setMenuTarget] = useState<{ path: string; kind: FileTreeNode["kind"] }>();

  function openMenu(
    path: string,
    kind: FileTreeNode["kind"],
    event: MouseEvent<HTMLButtonElement>,
  ) {
    const menu = menuRef.current;
    if (!menu) return;
    event.preventDefault();
    const row = event.currentTarget.getBoundingClientRect();
    menu.style.left = `${Math.max(4, Math.min(event.clientX || row.left, window.innerWidth - 152))}px`;
    menu.style.top = `${Math.max(4, Math.min(event.clientY || row.bottom, window.innerHeight - 90))}px`;
    setMenuTarget({ path, kind });
    if (!menu.matches(":popover-open")) menu.showPopover();
    menu.querySelector("button")?.focus();
  }
  const filterActive = filter.trim().length > 0;
  const visibleFiles = useMemo(
    () => (files ? filterWorkspaceFiles(files, filter) : []),
    [files, filter],
  );
  const tree = useMemo(() => buildFileTree(visibleFiles), [visibleFiles]);
  const lineCounts = useFileLineCounts(treeRef, files, tree, expanded, loadLineCounts);

  useEffect(() => {
    if (!selectedPath) {
      return;
    }
    setExpanded((current) => {
      const next = new Set(current);
      let changed = false;
      for (const directory of ancestorDirectoryPaths(selectedPath)) {
        if (!next.has(directory)) {
          next.add(directory);
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [selectedPath]);

  useImperativeHandle(
    ref,
    () => ({
      revealDirectory(path) {
        setFilter("");
        setExpanded((current) => new Set([...current, ...ancestorDirectoryPaths(path), path]));
        setDirectoryToReveal(path);
      },
    }),
    [],
  );

  useEffect(() => {
    if (!directoryToReveal || (files === null && !error)) return;
    const row = treeRef.current?.querySelector<HTMLButtonElement>(
      `[data-directory-path="${CSS.escape(directoryToReveal)}"]`,
    );
    if (row) {
      scrollIntoContainer(row, ".file-workbench__tree");
      row.focus({ preventScroll: true });
    }
    setDirectoryToReveal(null);
  }, [directoryToReveal, error, files]);

  const emptyCopy = error
    ? error
    : files === null
      ? "Loading files..."
      : files.length === 0
        ? "No indexed files"
        : visibleFiles.length === 0
          ? "No matching files"
          : null;

  return (
    <section className="file-explorer" data-testid="file-explorer" aria-label="File explorer">
      <div className="file-explorer__toolbar">
        <input
          aria-label="Filter files"
          className="file-explorer__filter"
          data-testid="file-workbench-filter"
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Filter files…"
          type="search"
          value={filter}
        />
        <button
          aria-label="Refresh"
          className="icon-button"
          disabled={loading}
          onClick={onRefresh}
          type="button"
        >
          <RefreshIcon />
        </button>
      </div>
      {emptyCopy ? (
        <div className="diff-panel__empty">{emptyCopy}</div>
      ) : (
        <div className="file-workbench__tree" data-testid="file-workbench-tree" ref={treeRef}>
          {tree.map((node) => (
            <FileTreeRow
              key={node.path || node.name}
              expandAll={filterActive}
              expanded={expanded}
              lineCounts={lineCounts}
              node={node}
              selectedPath={selectedPath}
              onSelect={onSelect}
              onMenu={openMenu}
              onToggleDirectory={(path) => {
                setExpanded((current) => {
                  const next = new Set(current);
                  if (next.has(path)) {
                    next.delete(path);
                  } else {
                    next.add(path);
                  }
                  return next;
                });
              }}
            />
          ))}
        </div>
      )}
      <div className="workflow-action-menu" popover="auto" ref={menuRef}>
        {WORKFLOW_ACTIONS.map(({ intent, label }) => (
          <button
            key={intent}
            type="button"
            className="button button--secondary"
            onClick={() => {
              menuRef.current?.hidePopover();
              if (menuTarget) onSuggest(menuTarget.path, menuTarget.kind, intent);
            }}
          >
            {label}
          </button>
        ))}
      </div>
    </section>
  );
}

function FileTreeRow({
  node,
  expandAll,
  expanded,
  lineCounts,
  selectedPath,
  onSelect,
  onMenu,
  onToggleDirectory,
}: {
  readonly node: FileTreeNode;
  readonly expandAll: boolean;
  readonly expanded: ReadonlySet<string>;
  readonly lineCounts: ReadonlyMap<string, number | null>;
  readonly selectedPath: string | null;
  readonly onSelect: (path: string) => void;
  readonly onMenu: (
    path: string,
    kind: FileTreeNode["kind"],
    event: MouseEvent<HTMLButtonElement>,
  ) => void;
  readonly onToggleDirectory: (path: string) => void;
}) {
  if (node.kind === "directory") {
    const isExpanded = expandAll || expanded.has(node.path);
    return (
      <div>
        <button
          aria-expanded={isExpanded}
          className="file-workbench__tree-row file-workbench__tree-row--dir"
          data-directory-path={node.path}
          style={{ "--depth": depthFromPath(node.path) } as CSSProperties}
          type="button"
          onClick={() => onToggleDirectory(node.path)}
          onContextMenu={(event) => onMenu(node.path, "directory", event)}
        >
          <span className="file-workbench__tree-icon">
            {isExpanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
          </span>
          <span className="file-workbench__tree-icon">
            <FolderIcon />
          </span>
          <span>{node.name}</span>
        </button>
        {isExpanded
          ? node.children.map((child) => (
              <FileTreeRow
                key={child.path || child.name}
                expandAll={expandAll}
                expanded={expanded}
                lineCounts={lineCounts}
                node={child}
                selectedPath={selectedPath}
                onSelect={onSelect}
                onMenu={onMenu}
                onToggleDirectory={onToggleDirectory}
              />
            ))
          : null}
      </div>
    );
  }

  return (
    <FileTreeFileRow
      name={node.name}
      lineCount={lineCounts.get(node.path)}
      path={node.path}
      selected={selectedPath === node.path}
      onSelect={onSelect}
      onMenu={onMenu}
    />
  );
}

function FileTreeFileRow({
  name,
  lineCount,
  path,
  selected,
  onSelect,
  onMenu,
}: {
  readonly name: string;
  readonly lineCount: number | null | undefined;
  readonly path: string;
  readonly selected: boolean;
  readonly onSelect: (path: string) => void;
  readonly onMenu: (
    path: string,
    kind: FileTreeNode["kind"],
    event: MouseEvent<HTMLButtonElement>,
  ) => void;
}) {
  const rowRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (selected && rowRef.current) {
      scrollIntoContainer(rowRef.current, ".file-workbench__tree");
    }
  }, [selected]);
  return (
    <button
      className={`file-workbench__tree-row file-workbench__tree-row--file ${selected ? "file-workbench__tree-row--selected" : ""}`}
      data-file-path={path}
      aria-label={name}
      aria-description={
        lineCount == null
          ? undefined
          : `${lineCount.toLocaleString()} ${lineCount === 1 ? "line" : "lines"}`
      }
      title={path}
      ref={rowRef}
      style={{ "--depth": depthFromPath(path) } as CSSProperties}
      type="button"
      onClick={() => onSelect(path)}
      onContextMenu={(event) => onMenu(path, "file", event)}
    >
      <span className="file-workbench__tree-icon">
        <FileIcon />
      </span>
      <span className="file-workbench__tree-name">{name}</span>
      {lineCount != null && (
        <span
          className="file-workbench__line-count"
          aria-hidden="true"
          title={`${lineCount.toLocaleString()} ${lineCount === 1 ? "line" : "lines"}`}
        >
          {lineCount.toLocaleString()}
        </span>
      )}
    </button>
  );
}

function depthFromPath(path: string): number {
  return path.split("/").filter(Boolean).length - 1;
}

function scrollIntoContainer(element: HTMLElement, containerSelector: string): void {
  const container = element.closest(containerSelector);
  if (!(container instanceof HTMLElement)) {
    return;
  }
  const elementRect = element.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();
  if (elementRect.top >= containerRect.top && elementRect.bottom <= containerRect.bottom) {
    return;
  }
  const top =
    container.scrollTop +
    (elementRect.top - containerRect.top) -
    container.clientHeight / 2 +
    elementRect.height / 2;
  container.scrollTop = Math.max(0, top);
}
