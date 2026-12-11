import {
  WORKFLOW_ACTIONS,
  type CodeSuggestionRequest,
  type WorkflowIntent,
} from "../../../contracts/code-suggestion";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import type { WorkspaceRecord, WorktreeRecord } from "../../../contracts/desktop-state";
import {
  platformShortcutModifier,
  type FilePreviewMenuResult,
  type PiDesktopApi,
  type WorkspaceFilePreview,
} from "../../../contracts/ipc";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { CheckIcon, CloseIcon, CopyIcon, WorktreeIcon } from "../../ui/icons";
import { useCopyText } from "../../ui/use-copy-text";
import type { FindRustReferences, RustReference } from "../../../contracts/rust-references";
import { CodeHoverCard, suggestionSource, useCodeHover, type CodeHoverTarget } from "./code-hover";
import { readSelectedCode, sourceLineFromNode } from "./code-selection";
import { HighlightedLine } from "../../ui/highlighted-line";
import { MAX_HIGHLIGHTED_LINES, extensionToLanguage } from "../../ui/syntax-highlight";
import {
  breadcrumbSegments,
  fileNameFromPath,
  isMarkdownPath,
  type FileLineMark,
  type FileWorkbenchTabs,
} from "./file-workbench-state";

interface FileEditorPaneProps {
  readonly api: PiDesktopApi;
  readonly workspace: WorkspaceRecord;
  readonly worktree: WorktreeRecord | undefined;
  readonly tabs: FileWorkbenchTabs;
  readonly onActivate: (path: string) => void;
  readonly onClose: (path: string) => void;
  readonly onRevealDirectory: (path: string) => void;
  readonly onSuggest: (
    source: Omit<CodeSuggestionRequest, "workspaceId">,
    intent: WorkflowIntent,
  ) => void;
  readonly onOpenReference: (reference: RustReference) => void;
}

const FILE_MARKDOWN_COMPONENTS = {
  code: ({ className, children }: { className?: string; children?: ReactNode }) => {
    const code = String(children).replace(/\n$/, "");
    return <code className={className}>{code}</code>;
  },
  a: ({ href, children }: { href?: string; children?: ReactNode }) => (
    <a href={href} rel="noreferrer" target="_blank">
      {children}
    </a>
  ),
  table: ({ children }: { children?: ReactNode }) => (
    <div className="message__table-scroll">
      <table>{children}</table>
    </div>
  ),
  img: ({ alt }: { alt?: string }) => (
    <span className="file-editor__blocked-image">{alt ? `[image: ${alt}]` : "[image]"}</span>
  ),
};

const FILE_MARKDOWN_PLUGINS = [remarkGfm];

type ShowFilePreviewMenu = (
  path: string,
  selectionText: string,
  lineWrap: boolean,
) => Promise<FilePreviewMenuResult>;

export function FileEditorPane({
  api,
  workspace,
  worktree,
  tabs,
  onActivate,
  onClose,
  onRevealDirectory,
  onSuggest,
  onOpenReference,
}: FileEditorPaneProps) {
  const findReferences = useCallback<FindRustReferences>(
    (path, symbol, kind) => api.findRustReferences(workspace.id, path, symbol, kind),
    [api, workspace.id],
  );
  const activePath = tabs.active;
  const lineMark = tabs.line;
  const [preview, setPreview] = useState<WorkspaceFilePreview | null>(null);
  const [viewerError, setViewerError] = useState<string | null>(null);
  const [viewerLoading, setViewerLoading] = useState(false);
  const [sourceMode, setSourceMode] = useState(() => tabs.line !== null);
  const [sourceKey, setSourceKey] = useState(() => `${tabs.active ?? ""}:${tabs.lineNonce}`);
  const nextSourceKey = `${activePath ?? ""}:${tabs.lineNonce}`;
  if (sourceKey !== nextSourceKey) {
    setSourceKey(nextSourceKey);
    setSourceMode(lineMark !== null);
  }
  const markdown = activePath ? isMarkdownPath(activePath) : false;
  const worktreeLabel =
    workspace.kind === "worktree"
      ? (worktree?.name ?? workspace.branchName ?? workspace.name)
      : null;

  useEffect(() => {
    let cancelled = false;
    if (!activePath) {
      setPreview(null);
      setViewerError(null);
      setViewerLoading(false);
      return;
    }
    setViewerLoading(true);
    setViewerError(null);
    void api
      .readWorkspaceFile(workspace.id, activePath)
      .then((result) => {
        if (!cancelled) {
          setPreview(result);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setPreview(null);
          setViewerError(error instanceof Error ? error.message : String(error));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setViewerLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activePath, api, workspace.id]);

  const tabListRef = useRef<HTMLDivElement>(null);
  const activeTabRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const list = tabListRef.current;
    const tab = activeTabRef.current;
    if (!list || !tab) return;

    const revealActiveTab = () => {
      const visible = list.getBoundingClientRect();
      const active = tab.getBoundingClientRect();
      if (active.left < visible.left) list.scrollLeft += active.left - visible.left;
      else if (active.right > visible.right) list.scrollLeft += active.right - visible.right;
    };
    revealActiveTab();
    const resize = new ResizeObserver(revealActiveTab);
    resize.observe(list);
    return () => resize.disconnect();
  }, [activePath, tabs.tabs]);

  const showSource = !markdown || sourceMode;
  const requestSuggestion = useRef<(intent?: WorkflowIntent) => void>(null);
  const canSuggest = Boolean(
    showSource &&
    activePath &&
    preview?.path === activePath &&
    !preview.binary &&
    preview.content.trim() &&
    !viewerLoading &&
    !viewerError,
  );

  return (
    <section
      className="file-editor"
      data-testid="file-editor"
      aria-label="Open file"
      onKeyDown={(event) => {
        if (
          !canSuggest ||
          event.defaultPrevented ||
          event.repeat ||
          !event.shiftKey ||
          event.altKey ||
          (event.code !== "KeyK" && event.key.toLowerCase() !== "k") ||
          !platformShortcutModifier(api.platform, {
            meta: event.metaKey,
            control: event.ctrlKey,
          }) ||
          (event.target instanceof Element &&
            event.target.closest("input, textarea, [role=dialog]"))
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        requestSuggestion.current?.();
      }}
    >
      <div className="file-editor__tab-strip">
        {worktreeLabel ? (
          <span className="file-editor__worktree-chip" data-testid="file-editor-worktree-chip">
            <WorktreeIcon />
            <span>{worktreeLabel}</span>
          </span>
        ) : null}
        <div className="file-editor__tabs" ref={tabListRef}>
          {tabs.tabs.map((path) => {
            const selected = path === activePath;
            return (
              <div
                className={`file-editor__tab ${selected ? "file-editor__tab--active" : ""}`}
                data-testid="file-workbench-tab"
                ref={selected ? activeTabRef : undefined}
                key={path}
              >
                <button
                  aria-current={selected ? "page" : undefined}
                  className="file-editor__tab-button"
                  title={path}
                  type="button"
                  onClick={() => onActivate(path)}
                >
                  {fileNameFromPath(path)}
                </button>
                <button
                  aria-label={`Close ${fileNameFromPath(path)}`}
                  className="file-editor__tab-close"
                  type="button"
                  onClick={() => onClose(path)}
                >
                  <CloseIcon />
                </button>
              </div>
            );
          })}
        </div>
      </div>
      {activePath ? (
        <div className="file-editor__file-bar">
          <nav
            aria-label="File path"
            className="file-editor__breadcrumb"
            data-testid="file-editor-breadcrumb"
          >
            {breadcrumbSegments(activePath).map((segment, index, segments) => (
              <span key={`${segment}-${index}`}>
                {index > 0 ? (
                  <span className="file-editor__breadcrumb-sep" aria-hidden="true">
                    ›
                  </span>
                ) : null}
                {index === segments.length - 1 ? (
                  <span aria-current="page" className="file-editor__breadcrumb-file">
                    {segment}
                  </span>
                ) : (
                  <button
                    aria-label={`Reveal ${segment} in Files`}
                    className="file-editor__breadcrumb-directory"
                    type="button"
                    onClick={() => onRevealDirectory(segments.slice(0, index + 1).join("/"))}
                  >
                    {segment}
                  </button>
                )}
              </span>
            ))}
          </nav>
          <div className="file-editor__actions">
            {markdown ? (
              <button
                aria-pressed={showSource}
                className={
                  showSource
                    ? "file-workbench__mode file-workbench__mode--active"
                    : "file-workbench__mode"
                }
                type="button"
                onClick={() => setSourceMode((current) => !current)}
              >
                View source
              </button>
            ) : null}
            {showSource &&
              WORKFLOW_ACTIONS.map(({ intent, label }) => (
                <button
                  key={intent}
                  className="file-workbench__mode"
                  type="button"
                  aria-label={`${label} from this code`}
                  title={`${label} from this code`}
                  disabled={!canSuggest}
                  onMouseDown={(event) => {
                    if (event.button === 0) event.preventDefault();
                  }}
                  onClick={() => requestSuggestion.current?.(intent)}
                >
                  {label}
                </button>
              ))}
            <FileCopyButton
              key={activePath}
              preview={
                preview?.path === activePath && !preview.binary && !viewerLoading && !viewerError
                  ? preview
                  : null
              }
            />
            <button
              className="file-workbench__mode"
              type="button"
              title="Reveal in file manager"
              onClick={() => {
                void api.revealWorkspaceFile(workspace.id, activePath).catch((error: unknown) => {
                  setViewerError(error instanceof Error ? error.message : String(error));
                });
              }}
            >
              Reveal file
            </button>
          </div>
        </div>
      ) : null}
      <div className="file-editor__body">
        {renderEditorBody({
          activePath,
          lineMark: showSource ? lineMark : null,
          markdown,
          preview,
          showSource,
          findReferences,
          requestSuggestion,
          onSuggest,
          onOpenReference,
          showFilePreviewMenu: (path, selectionText, lineWrap) =>
            api.showFilePreviewMenu(workspace.id, path, selectionText, lineWrap),
          viewerError,
          viewerLoading,
        })}
      </div>
    </section>
  );
}

function FileCopyButton({ preview }: { readonly preview: WorkspaceFilePreview | null }) {
  const { status, copy } = useCopyText(preview?.content);
  const copyLabel = preview?.truncated ? "Copy file preview" : "Copy file";
  const copied = status === "copied";
  const feedback = copied
    ? preview?.truncated
      ? "Preview copied"
      : "Copied"
    : status === "failed"
      ? "Couldn’t copy"
      : "";

  return (
    <span className="file-editor__copy">
      <button
        aria-label={copyLabel}
        aria-disabled={status === "copying" || undefined}
        className="icon-button"
        disabled={!preview}
        title={copyLabel}
        type="button"
        onClick={copy}
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
      </button>
      <span className="file-editor__copy-status" role="status">
        {feedback}
      </span>
    </span>
  );
}

function renderEditorBody({
  activePath,
  lineMark,
  markdown,
  preview,
  showSource,
  findReferences,
  requestSuggestion,
  onSuggest,
  onOpenReference,
  showFilePreviewMenu,
  viewerError,
  viewerLoading,
}: {
  readonly activePath: string | null;
  readonly lineMark: FileLineMark | null;
  readonly markdown: boolean;
  readonly preview: WorkspaceFilePreview | null;
  readonly showSource: boolean;
  readonly findReferences: FindRustReferences;
  readonly requestSuggestion: Ref<(intent?: WorkflowIntent) => void>;
  readonly onSuggest: (
    source: Omit<CodeSuggestionRequest, "workspaceId">,
    intent: WorkflowIntent,
  ) => void;
  readonly onOpenReference: (reference: RustReference) => void;
  readonly showFilePreviewMenu: ShowFilePreviewMenu;
  readonly viewerError: string | null;
  readonly viewerLoading: boolean;
}): ReactNode {
  if (!activePath) {
    return <div className="diff-panel__empty">Select a file from the explorer.</div>;
  }
  if (viewerLoading) {
    return <div className="diff-panel__empty">Loading file...</div>;
  }
  if (viewerError) {
    return <div className="diff-panel__empty">{viewerError}</div>;
  }
  if (!preview) {
    return <div className="diff-panel__empty">No preview available.</div>;
  }
  if (preview.binary) {
    return <div className="diff-panel__empty">Binary or directory preview is not available.</div>;
  }
  return (
    <>
      {markdown && !showSource ? (
        <FileMarkdown text={preview.content} />
      ) : (
        <SourceView
          key={activePath}
          content={preview.content}
          lineMark={lineMark}
          path={activePath}
          findReferences={findReferences}
          requestSuggestion={requestSuggestion}
          onSuggest={onSuggest}
          onOpenReference={onOpenReference}
          showFilePreviewMenu={showFilePreviewMenu}
        />
      )}
      {preview.truncated ? (
        <div className="file-editor__truncated" role="status">
          Preview truncated
        </div>
      ) : null}
    </>
  );
}

function FileMarkdown({ text }: { readonly text: string }) {
  return (
    <div className="file-editor__markdown message__content" data-testid="file-workbench-preview">
      <ReactMarkdown remarkPlugins={FILE_MARKDOWN_PLUGINS} components={FILE_MARKDOWN_COMPONENTS}>
        {text}
      </ReactMarkdown>
    </div>
  );
}

const LINE_WRAP_KEY = "pi-gui.file-preview-line-wrap";

function SourceView({
  path,
  content,
  lineMark,
  findReferences,
  requestSuggestion,
  onSuggest,
  onOpenReference,
  showFilePreviewMenu,
}: {
  readonly path: string;
  readonly content: string;
  readonly lineMark: FileLineMark | null;
  readonly findReferences: FindRustReferences;
  readonly requestSuggestion: Ref<(intent?: WorkflowIntent) => void>;
  readonly onSuggest: (
    source: Omit<CodeSuggestionRequest, "workspaceId">,
    intent: WorkflowIntent,
  ) => void;
  readonly onOpenReference: (reference: RustReference) => void;
  readonly showFilePreviewMenu: ShowFilePreviewMenu;
}) {
  const [lineWrap, setLineWrap] = useState(() => {
    try {
      return localStorage.getItem(LINE_WRAP_KEY) !== "false";
    } catch {
      return true;
    }
  });
  const hover = useCodeHover(path, content, findReferences);
  const { sourceRef } = hover;
  const [menuError, setMenuError] = useState<string | null>(null);
  const language = extensionToLanguage(path);
  const lines = useMemo(() => content.split("\n"), [content]);
  const highlightOnScroll = language !== undefined && lines.length > MAX_HIGHLIGHTED_LINES;
  const [highlighted, setHighlighted] = useState<{
    readonly content: string;
    readonly lines: ReadonlySet<string>;
  }>();
  const highlightedLines = highlighted?.content === content ? highlighted.lines : undefined;

  useEffect(() => {
    const source = sourceRef.current;
    if (!highlightOnScroll || !source) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter(({ isIntersecting }) => isIntersecting);
        if (!visible.length) return;
        const lineNumbers = visible.map(({ target }) => {
          observer.unobserve(target);
          return target.getAttribute("data-line") ?? "";
        });
        // Keep already coloured rows stable as they scroll out of view.
        setHighlighted((previous) => ({
          content,
          lines: new Set([
            ...(previous?.content === content ? previous.lines : []),
            ...lineNumbers,
          ]),
        }));
      },
      { root: source.closest(".file-editor__body"), rootMargin: "160px 0px" },
    );
    for (const row of source.children) observer.observe(row);
    return () => observer.disconnect();
  }, [content, highlightOnScroll, sourceRef]);

  const firstMarkedRef = useRef<HTMLDivElement | null>(null);
  const activeLine = useRef<number | undefined>(undefined);

  useImperativeHandle(requestSuggestion, () => (intent) => {
    const source = hover.sourceRef.current;
    if (!source) return;

    const selection = readSelectedCode(source, lines);
    const currentLine =
      selection?.line ??
      activeLine.current ??
      lineMark?.start ??
      lines.findIndex((line) => line.trim()) + 1;
    if (currentLine < 1 || currentLine > lines.length) return;
    const target: CodeHoverTarget = selection ??
      hover.declarations.get(currentLine) ?? {
        kind: "code",
        name: "",
        line: currentLine,
        endLine: currentLine,
      };
    if (intent) {
      hover.dismiss();
      onSuggest(suggestionSource(path, lines, target), intent);
      return;
    }
    const row = source.querySelector<HTMLElement>(`[data-line="${currentLine}"]`);
    if (row) {
      hover.showActions(target, row);
      window.requestAnimationFrame(() => hover.cardRef.current?.querySelector("button")?.focus());
    }
  });
  useEffect(() => {
    const line = firstMarkedRef.current;
    if (line) {
      scrollIntoContainer(line, ".file-editor__body");
    }
  }, [content, lineMark, path]);
  return (
    <>
      <pre
        className={`file-editor__source file-workbench__preview${lineWrap ? "" : " file-editor__source--no-wrap"}`}
        ref={hover.sourceRef}
        tabIndex={0}
        onPointerMove={hover.onPointerMove}
        onPointerUp={(event) => {
          if (event.button === 0) hover.onSelection();
        }}
        onKeyUp={(event) => {
          if (event.shiftKey) hover.onSelection();
        }}
        onPointerLeave={hover.leave}
        onPointerDown={(event) => {
          const line = sourceLineFromNode(event.target instanceof Node ? event.target : null);
          if (line?.dataset.line) activeLine.current = Number(line.dataset.line);
          hover.dismiss();
        }}
        onFocus={(event) => {
          const line = sourceLineFromNode(event.target);
          if (line?.dataset.line) activeLine.current = Number(line.dataset.line);
          hover.onFocus(event);
        }}
        onBlur={hover.leave}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && hover.cardRef.current?.querySelector("button")) {
            event.preventDefault();
            hover.cardRef.current.querySelector("button")?.focus();
          }
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          hover.dismiss();
          setMenuError(null);
          const selection = readSelectedCode(event.currentTarget, lines);
          const row = sourceLineFromNode(event.target instanceof Node ? event.target : null);
          const line = row?.dataset.line ? Number(row.dataset.line) : (activeLine.current ?? 1);
          const target: CodeHoverTarget = selection ??
            hover.declarations.get(line) ?? {
              kind: "code",
              name: "",
              line,
              endLine: line,
            };
          const source = suggestionSource(path, lines, target);
          const selectionText = selection ? (window.getSelection()?.toString() ?? "") : "";
          void showFilePreviewMenu(path, selectionText, lineWrap)
            .then((action) => {
              if (!action) return;
              if (action !== "toggle-wrap") {
                onSuggest(source, action);
                return;
              }
              const next = !lineWrap;
              setLineWrap(next);
              try {
                localStorage.setItem(LINE_WRAP_KEY, String(next));
              } catch {
                // The preference still applies to this preview when storage is unavailable.
              }
            })
            .catch((error: unknown) => {
              setMenuError(
                error instanceof Error ? error.message : "Couldn’t complete the file action.",
              );
            });
        }}
        data-testid="file-workbench-preview"
      >
        {lines.map((line, index) => {
          const lineNumber = index + 1;
          const declaration = hover.declarations.get(lineNumber);
          const marked =
            lineMark !== null && lineNumber >= lineMark.start && lineNumber <= lineMark.end;
          return (
            <div
              className={
                marked ? "file-editor__line file-editor__line--marked" : "file-editor__line"
              }
              data-reference-hover={
                (hover.hovered === declaration && declaration !== undefined) ||
                (hover.hovered &&
                  hover.hovered.kind !== "references" &&
                  lineNumber >= hover.hovered.line &&
                  lineNumber <= hover.hovered.endLine)
                  ? ""
                  : undefined
              }
              tabIndex={declaration?.line === lineNumber ? 0 : undefined}
              data-line={lineNumber}
              data-testid={marked ? "file-line-mark" : undefined}
              key={lineNumber}
              ref={marked && lineNumber === lineMark?.start ? firstMarkedRef : undefined}
            >
              {language && (!highlightOnScroll || highlightedLines?.has(String(lineNumber))) ? (
                <HighlightedLine content={line} language={language} />
              ) : (
                line || " "
              )}
            </div>
          );
        })}
      </pre>
      <CodeHoverCard
        hover={hover}
        openReference={onOpenReference}
        path={path}
        lines={lines}
        onSuggest={onSuggest}
      />
      {menuError ? (
        <p className="file-editor__truncated" role="status">
          {menuError}
        </p>
      ) : null}
    </>
  );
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
