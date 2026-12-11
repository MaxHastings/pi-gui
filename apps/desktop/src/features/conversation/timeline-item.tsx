import { MessageSuggestionActionContext } from "./message-suggestion-action";
import { useContext, useMemo, useRef } from "react";
import type {
  SessionTranscriptCustomMessage,
  SessionTranscriptMessage,
} from "@pi-gui/session-driver";
import type {
  DisplayTimelineItem,
  TimelineActivity,
  TimelineToolCall,
  TimelineSummary,
  TimelineTurnMarker,
  TimelineWorkingIndicator,
} from "../../../contracts/timeline-types";
import { printedToolCall } from "../../../contracts/suggestion-turn";
import type { ScheduledTaskOrigin } from "../../../contracts/scheduled-tasks";
import { parseCrossProjectMessage } from "../../../contracts/thread-message";
import { extensionToolRowLabel } from "../../../contracts/tool-labels";
import { useExtensionToolLabel } from "../extensions/extension-tool-labels";
import {
  AnnotationMarkers,
  type AnnotationMarker,
  type OpenAnnotation,
} from "./annotations/annotation-markers";
import { parseAnnotatedPrompt } from "./annotations/annotation-prompt";
import { SentAnnotations } from "./annotations/sent-annotations";
import { ExtensionCardItem, type RunExtensionAction } from "./extension-card";
import { ImageAttachmentThumb } from "./image-attachment-thumb";
import { MessageMarkdown } from "./message-markdown";
import { stringifyToolValue, toolOutputImages } from "./tool-output-images";
import { TurnChangesCard, type OpenTurnChange } from "./turn-changes-card";
import type { WorkspaceFileLine } from "./workspace-file-line";
import { writeToolContent } from "../../../contracts/timeline-types";
import {
  InlineDiff,
  InlineWrite,
  extractDiffFromOutput,
  inlineDiffStats,
} from "../../ui/diff-inline";
import {
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  DiffIcon,
  FileIcon,
  ForkIcon,
  SparkIcon,
  TerminalIcon,
} from "../../ui/icons";
import { useCopyText } from "../../ui/use-copy-text";
import { extensionToLanguage } from "../../ui/syntax-highlight";

export function TimelineItem({
  item,
  expandedToolCallIds,
  onToggleToolCall,
  onViewFileInDiff,
  sourceMessageIndex,
  onForkFromMessage,
  onOpenTurnChange,
  scheduledOrigin,
  workspacePath,
  onOpenWorkspaceFileLine,
  onExtensionAction,
  annotationMarkers,
  onOpenAnnotation,
}: {
  readonly item: DisplayTimelineItem;
  readonly expandedToolCallIds?: ReadonlySet<string>;
  readonly onToggleToolCall?: (callId: string) => void;
  readonly onViewFileInDiff?: (path: string) => void;
  readonly sourceMessageIndex?: number;
  readonly onForkFromMessage?: (messageIndex: number, preview?: string) => void;
  readonly onOpenTurnChange?: OpenTurnChange;
  readonly scheduledOrigin?: ScheduledTaskOrigin;
  readonly workspacePath?: string;
  readonly onOpenWorkspaceFileLine?: (target: WorkspaceFileLine) => void;
  readonly onExtensionAction?: RunExtensionAction;
  readonly annotationMarkers?: readonly AnnotationMarker[];
  readonly onOpenAnnotation?: OpenAnnotation;
}) {
  switch (item.kind) {
    case "turn-marker":
      return <TimelineTurnMarkerItem item={item} />;
    case "working":
      return <TimelineWorkingItem item={item} />;
    case "turn-changes":
      return <TurnChangesCard turn={item.turn} task={item.task} onOpen={onOpenTurnChange} />;
    case "message":
      return (
        <TimelineMessage
          item={item}
          sourceMessageIndex={sourceMessageIndex}
          onForkFromMessage={onForkFromMessage}
          onOpenWorkspaceFileLine={onOpenWorkspaceFileLine}
          scheduledOrigin={scheduledOrigin}
          workspacePath={workspacePath}
          annotationMarkers={annotationMarkers}
          onOpenAnnotation={onOpenAnnotation}
        />
      );
    case "activity":
      return <TimelineActivityItem item={item} />;
    case "tool":
      return (
        <TimelineToolCallItem
          item={item}
          expanded={expandedToolCallIds?.has(item.callId) ?? false}
          onToggle={onToggleToolCall}
          onViewFileInDiff={onViewFileInDiff}
        />
      );
    case "summary":
      return <TimelineSummaryItem item={item} />;
    case "custom":
      return <TimelineCustomMessage item={item} />;
    case "card":
      return <ExtensionCardItem card={item.card} onAction={onExtensionAction} />;
    default:
      return unhandledTimelineItem(item);
  }
}

function unhandledTimelineItem(item: never): null {
  console.warn("[timeline] unhandled item kind", item);
  return null;
}

/** An extension message, drawn like terminal pi: its customType labels the markdown. */
function TimelineCustomMessage({ item }: { readonly item: SessionTranscriptCustomMessage }) {
  return (
    <article className="timeline-item timeline-item--custom" data-testid="timeline-custom-message">
      <div className="timeline-item__custom-type">{item.customType}</div>
      <MessageMarkdown text={item.text} />
    </article>
  );
}

function TimelineMessage({
  item,
  sourceMessageIndex,
  onForkFromMessage,
  scheduledOrigin,
  workspacePath,
  onOpenWorkspaceFileLine,
  annotationMarkers,
  onOpenAnnotation,
}: {
  readonly item: SessionTranscriptMessage;
  readonly sourceMessageIndex?: number;
  readonly onForkFromMessage?: (messageIndex: number, preview?: string) => void;
  readonly scheduledOrigin?: ScheduledTaskOrigin;
  readonly workspacePath?: string;
  readonly onOpenWorkspaceFileLine?: (target: WorkspaceFileLine) => void;
  readonly annotationMarkers?: readonly AnnotationMarker[];
  readonly onOpenAnnotation?: OpenAnnotation;
}) {
  const articleRef = useRef<HTMLElement | null>(null);
  const crossProject = useMemo(
    () => (item.role === "user" ? parseCrossProjectMessage(item.text) : null),
    [item.role, item.text],
  );
  const annotated = useMemo(
    () => (item.role === "user" ? parseAnnotatedPrompt(item.text) : null),
    [item.role, item.text],
  );
  const markers =
    annotationMarkers?.length && onOpenAnnotation ? (
      <AnnotationMarkers
        articleRef={articleRef}
        markers={annotationMarkers}
        messageId={item.id}
        onOpen={onOpenAnnotation}
      />
    ) : null;

  if (item.role === "user") {
    const copyText = crossProject?.body ?? item.text;
    const body = annotated ? annotated.body : copyText;
    return (
      <article className="timeline-item timeline-item--user" ref={articleRef}>
        <div className="timeline-item__user-stack">
          {scheduledOrigin ? (
            <div className="timeline-item__scheduled-origin" data-testid="sent-by-scheduled-task">
              Sent by scheduled task
            </div>
          ) : null}
          {crossProject ? (
            <div className="timeline-item__project-origin" data-testid="message-project-origin">
              From project {crossProject.project}
            </div>
          ) : null}
          <div className="timeline-item__bubble">
            {item.attachments?.length ? (
              <div className="timeline-item__attachments">
                {item.attachments.map((attachment, index) =>
                  attachment.kind === "image" ? (
                    <ImageAttachmentThumb
                      className="timeline-item__attachment timeline-item__attachment--image"
                      key={`${item.id}:${index}`}
                      name={attachment.name ?? `Attachment ${index + 1}`}
                      src={`data:${attachment.mimeType};base64,${attachment.data}`}
                    />
                  ) : (
                    <div
                      className="timeline-item__attachment timeline-item__attachment--file"
                      key={`${item.id}:${index}`}
                      title={attachment.fsPath}
                    >
                      <span className="timeline-item__attachment-icon" aria-hidden="true">
                        <FileIcon />
                      </span>
                      <span className="timeline-item__attachment-name">{attachment.name}</span>
                    </div>
                  ),
                )}
              </div>
            ) : null}
            {annotated ? <SentAnnotations annotations={annotated.annotations} /> : null}
            {annotated && !body.trim() ? null : (
              <MessageMarkdown
                annotationRoot
                text={body}
                suggestionMessageId={item.sourceMessageId ?? item.id}
                suggestionOffset={item.text.length - body.length}
              />
            )}
          </div>
          {copyText.trim() ? (
            <div className="timeline-item__actions">
              <MessageCopyButton text={copyText} />
            </div>
          ) : null}
        </div>
        {markers}
      </article>
    );
  }

  if (item.role === "branchSummary" || item.role === "compactionSummary") {
    return (
      <article className="timeline-item timeline-item--summary-card">
        <div className="timeline-item__summary-eyebrow">
          {item.role === "branchSummary" ? "Branch summary" : "Compaction summary"}
        </div>
        <MessageMarkdown text={item.text} />
      </article>
    );
  }

  // The row stays while a run streams (Fork is disabled then), so the transcript never
  // shifts by the row's height when a run starts or ends.
  if (printedToolCall(item.text)) {
    return (
      <article className="timeline-item timeline-item--assistant" ref={articleRef}>
        <details className="message__content">
          <summary>The model printed a tool request instead of running it. Show details</summary>
          <pre>{item.text}</pre>
        </details>
        {markers}
      </article>
    );
  }
  const forkable = sourceMessageIndex !== undefined;
  return (
    <article className="timeline-item timeline-item--assistant" ref={articleRef}>
      <MessageMarkdown
        annotationRoot
        suggestionMessageId={item.sourceMessageId ?? item.id}
        onOpenWorkspaceFileLine={onOpenWorkspaceFileLine}
        text={item.text}
        workspacePath={workspacePath}
      />
      {forkable || item.text.trim() ? (
        <div className="timeline-item__actions">
          {forkable ? (
            <button
              type="button"
              className="timeline-item__action"
              title={
                onForkFromMessage
                  ? "Fork conversation from this point"
                  : "Fork is available when the run finishes"
              }
              aria-label="Fork conversation from this point"
              data-testid="fork-from-message"
              disabled={!onForkFromMessage}
              onClick={() => onForkFromMessage?.(sourceMessageIndex, item.text)}
            >
              <ForkIcon />
              <span className="timeline-item__action-label">Fork</span>
            </button>
          ) : null}
          {item.text.trim() ? <MessageCopyButton text={item.text} /> : null}
          {item.text.trim() && !item.incomplete && <ReplyTaskButton message={item} />}
        </div>
      ) : null}
      {markers}
    </article>
  );
}

function ReplyTaskButton({ message }: { readonly message: SessionTranscriptMessage }) {
  const open = useContext(MessageSuggestionActionContext);
  if (!open) return null;
  return (
    <button
      type="button"
      className="timeline-item__action"
      aria-label="Create task from entire reply"
      title="Create task from entire reply"
      onClick={() =>
        open({
          kind: "project",
          intent: "create-task",
          passage: {
            kind: "message",
            messageId: message.sourceMessageId ?? message.id,
            start: 0,
            end: message.text.length,
          },
        })
      }
    >
      <SparkIcon />
      <span className="timeline-item__action-label">Task from reply</span>
    </button>
  );
}

function MessageCopyButton({ text }: { readonly text: string }) {
  const { status, copy } = useCopyText(text);
  const feedback = status === "copied" ? "Copied" : status === "failed" ? "Couldn’t copy" : "";
  return (
    <>
      <button
        aria-label="Copy message"
        aria-disabled={status === "copying" || undefined}
        className="timeline-item__action"
        data-copy-feedback={feedback ? "" : undefined}
        onClick={copy}
        title="Copy message"
        type="button"
      >
        {status === "copied" ? <CheckIcon /> : <CopyIcon />}
        <span className="timeline-item__action-label">{feedback || "Copy"}</span>
      </button>
      <span className="sr-only" role="status">
        {feedback}
      </span>
    </>
  );
}

function TimelineActivityItem({ item }: { readonly item: TimelineActivity }) {
  return (
    <div className={`timeline-activity timeline-activity--${item.tone ?? "neutral"}`}>
      <span className="timeline-activity__label">{item.label}</span>
      {item.detail ? <span className="timeline-activity__detail">{item.detail}</span> : null}
      {item.metadata ? <span className="timeline-activity__meta">{item.metadata}</span> : null}
    </div>
  );
}

function TimelineToolCallItem({
  item,
  expanded,
  onToggle,
  onViewFileInDiff,
}: {
  readonly item: TimelineToolCall;
  readonly expanded: boolean;
  readonly onToggle?: (callId: string) => void;
  readonly onViewFileInDiff?: (path: string) => void;
}) {
  const hasContent = item.input !== undefined || item.output !== undefined;
  // An extension's tool shows the label it registered instead of a guess from its name.
  const extensionLabel = useExtensionToolLabel(item.toolName);
  const writeTool = isWriteTool(item.toolName);
  const diffText = useMemo(
    () =>
      item.status === "success"
        ? extractDiffFromOutput(item.output, item.toolName, writeTool)
        : undefined,
    [item.output, item.status, item.toolName, writeTool],
  );
  const writeContent = item.status === "error" ? undefined : writeToolContent(item);
  const showFile = diffText !== undefined || writeContent !== undefined;
  // Keep live writes and short patches in view. Reopen large, settled edits on demand.
  const preview = diffText ?? writeContent;
  const compactFile =
    item.status === "success" &&
    preview !== undefined &&
    (preview.length > 1800 || preview.split("\n", 14).length > 13);
  const diffStats = useMemo(() => (diffText ? inlineDiffStats(diffText) : undefined), [diffText]);
  const compactLabel =
    extensionLabel === undefined || diffText
      ? buildCompactLabel(item, writeTool || Boolean(diffText))
      : extensionToolRowLabel(extensionLabel, item.input);
  const filePath = writeTool || diffText ? extractFilename(item.input) || undefined : undefined;
  const diffLanguage = showFile && filePath ? extensionToLanguage(filePath) : undefined;
  const inlineDetail = item.status === "error" ? item.detail : undefined;
  const images = toolOutputImages(item.output);

  const handleCopy = () => {
    const text = diffText ?? writeContent ?? formatToolContent(item.input, item.output);
    void navigator.clipboard.writeText(text).catch((error: unknown) => {
      console.error("[renderer] navigator.clipboard.writeText failed", error);
    });
  };

  const summary = (
    <>
      <span className="timeline-tool__label" title={filePath}>
        {compactLabel}
      </span>
      {inlineDetail ? <span className="timeline-tool__detail">{inlineDetail}</span> : null}
      {diffStats ? (
        <span className="timeline-tool__diff-stats">
          <span className="timeline-tool__stat-add" aria-label={`${diffStats.added} added`}>
            +{diffStats.added}
          </span>{" "}
          <span className="timeline-tool__stat-del" aria-label={`${diffStats.removed} removed`}>
            -{diffStats.removed}
          </span>
        </span>
      ) : (
        <span className="timeline-tool__meta-inline">
          <span className="timeline-tool__status-pip" aria-hidden="true" />
          {`${item.toolName} \u00b7 ${statusLabel(item.status)}`}
        </span>
      )}
    </>
  );

  return (
    <article className={`timeline-tool timeline-tool--${item.status}`}>
      <div className="timeline-tool__header-row">
        <span className="timeline-tool__glyph" aria-hidden="true">
          {diffText ? (
            <DiffIcon />
          ) : extensionLabel === undefined ? (
            toolGlyph(item.toolName)
          ) : (
            <SparkIcon />
          )}
        </span>
        {showFile && !compactFile ? (
          <div className="timeline-tool__header timeline-tool__header--edit">{summary}</div>
        ) : (
          <button
            className="timeline-tool__header"
            type="button"
            aria-expanded={expanded}
            disabled={!hasContent}
            onClick={() => onToggle?.(item.callId)}
          >
            {hasContent ? (
              <span
                className={`timeline-tool__chevron ${expanded ? "timeline-tool__chevron--expanded" : ""}`}
              >
                <ChevronRightIcon />
              </span>
            ) : null}
            {summary}
          </button>
        )}
        {showFile && item.status === "success" && (
          <button
            className="icon-button timeline-tool__copy"
            type="button"
            onClick={handleCopy}
            aria-label={diffText ? "Copy diff" : "Copy file contents"}
            title={diffText ? "Copy diff" : "Copy file contents"}
          >
            <CopyIcon />
          </button>
        )}
        {filePath && onViewFileInDiff ? (
          <button
            aria-label={`View ${filePath} in changes`}
            className="icon-button timeline-tool__view-in-diff"
            data-testid="timeline-tool-view-in-diff"
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onViewFileInDiff(filePath);
            }}
          >
            <DiffIcon />
          </button>
        ) : null}
      </div>
      {images.length > 0 ? (
        // Shown while collapsed too: an image a tool made is a result in itself.
        <div className="timeline-tool__images" data-testid="timeline-tool-images">
          {images.map((image, index) => (
            <ImageAttachmentThumb
              className="timeline-tool__image"
              key={`${item.callId}:${index}`}
              name={`${item.toolName} image ${index + 1}`}
              src={image.src}
            />
          ))}
        </div>
      ) : null}
      {showFile && (!compactFile || expanded) ? (
        <div
          className="timeline-tool__body timeline-tool__body--diff"
          data-testid={diffText ? "timeline-tool-diff" : "timeline-tool-write"}
          role="region"
          aria-label={
            diffText ? (filePath ? `Changes to ${filePath}` : "File changes") : "File contents"
          }
          tabIndex={0}
        >
          {diffText ? (
            <InlineDiff diff={diffText} language={diffLanguage} showChangeMarkers />
          ) : (
            <InlineWrite content={writeContent ?? ""} language={diffLanguage} />
          )}
        </div>
      ) : expanded && hasContent ? (
        <div className="timeline-tool__body">
          <div className="timeline-tool__body-actions">
            <button
              className="icon-button timeline-tool__copy"
              type="button"
              onClick={handleCopy}
              aria-label="Copy"
            >
              <CopyIcon />
            </button>
          </div>
          <pre className="timeline-tool__pre">{formatToolContent(item.input, item.output)}</pre>
        </div>
      ) : null}
    </article>
  );
}

function isWriteTool(toolName: string): boolean {
  return /write|edit|patch|apply|^(?:replace|insert)$/i.test(toolName);
}

function toolGlyph(toolName: string) {
  if (isWriteTool(toolName)) {
    return <DiffIcon />;
  }
  if (/bash|shell|exec|terminal|command|run/i.test(toolName)) {
    return <TerminalIcon />;
  }
  if (/read|view|cat|open|file|glob|grep|search|ls/i.test(toolName)) {
    return <FileIcon />;
  }
  return <SparkIcon />;
}

function buildCompactLabel(item: TimelineToolCall, fileEdit: boolean): string {
  if (fileEdit) {
    const filename = extractFilename(item.input);
    if (filename) {
      if (item.toolName === "write") {
        const action = item.inputStreaming
          ? "Preparing to write"
          : item.status === "running"
            ? "Writing"
            : item.status === "success"
              ? "Wrote"
              : "Couldn’t write";
        return `${action} ${shortenPath(filename)}`;
      }
      return `Edited ${shortenPath(filename)}`;
    }
  }
  return item.label;
}

function extractFilename(input: unknown): string {
  if (typeof input === "object" && input !== null) {
    const record = input as Record<string, unknown>;
    const path = record.file_path ?? record.filePath ?? record.path ?? record.filename;
    if (typeof path === "string") {
      return path;
    }
  }
  return "";
}

function shortenPath(filePath: string): string {
  // Show last 2-3 path segments for readability
  const parts = filePath.split("/");
  if (parts.length <= 3) {
    return filePath;
  }
  return parts.slice(-3).join("/");
}

function formatToolContent(input: unknown, output: unknown): string {
  const parts: string[] = [];
  if (input !== undefined) {
    parts.push(typeof input === "string" ? input : stringifyToolValue(input));
  }
  if (output !== undefined) {
    parts.push(typeof output === "string" ? output : stringifyToolValue(output));
  }
  return parts.join("\n\n");
}

function statusLabel(status: "running" | "success" | "error") {
  if (status === "running") return "running";
  if (status === "success") return "done";
  return "failed";
}

function TimelineTurnMarkerItem({ item }: { readonly item: TimelineTurnMarker }) {
  return (
    <div className="timeline-turn-marker" data-testid="timeline-turn-marker">
      <span className="timeline-turn-marker__label">{`Worked for ${formatWorkedDuration(item.durationMs)}`}</span>
    </div>
  );
}

function TimelineWorkingItem({ item }: { readonly item: TimelineWorkingIndicator }) {
  return (
    <div className="timeline-working" data-testid="timeline-working" role="status">
      <span className="timeline-working__label">{item.label}</span>
    </div>
  );
}

function formatWorkedDuration(durationMs: number): string {
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) {
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

function TimelineSummaryItem({ item }: { readonly item: TimelineSummary }) {
  if (item.presentation === "divider") {
    return (
      <div className="timeline-summary">
        <span>{item.label}</span>
        {item.metadata ? <span className="timeline-summary__meta">{item.metadata}</span> : null}
      </div>
    );
  }

  return (
    <div className="timeline-activity timeline-activity--summary">
      <span className="timeline-activity__label">{item.label}</span>
      {item.metadata ? <span className="timeline-activity__meta">{item.metadata}</span> : null}
    </div>
  );
}
