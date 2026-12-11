import { memo, useContext, useMemo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  MessageSuggestionActionContext,
  messageSuggestionComponents,
  PassageWorkflowActions,
  passagePreview,
} from "./message-suggestion-action";
import {
  remarkWorkspaceFileLines,
  workspaceFileLineFromAnchorProps,
  type WorkspaceFileLine,
} from "./workspace-file-line";

const REMARK_PLUGINS = [remarkGfm];

function markdownComponents(
  onOpenWorkspaceFileLine?: (target: WorkspaceFileLine) => void,
): Components {
  return {
    code: ({ className, children }) => {
      const code = String(children).replace(/\n$/, "");
      return <code className={className}>{code}</code>;
    },
    a: ({ href, children, ...props }) => {
      const file = onOpenWorkspaceFileLine ? workspaceFileLineFromAnchorProps(props) : null;
      if (file && onOpenWorkspaceFileLine) {
        return (
          <button
            className="message__file-link"
            data-end-line={file.endLine}
            data-line={file.line}
            data-path={file.path}
            data-testid="workspace-file-link"
            type="button"
            onClick={() => onOpenWorkspaceFileLine(file)}
          >
            {children}
          </button>
        );
      }
      return (
        <a href={href} rel="noreferrer" target="_blank">
          {children}
        </a>
      );
    },
    table: ({ children }) => (
      <div className="message__table-scroll">
        <table>{children}</table>
      </div>
    ),
  };
}

const PLAIN_MARKDOWN_COMPONENTS = markdownComponents();

// Memoized: remark parsing is the dominant render cost on long threads, and the
// timeline re-renders on every streaming tick. `text` is a string, so shallow
// comparison skips the re-parse for every message except the one still growing.
export const MessageMarkdown = memo(function MessageMarkdown({
  text,
  workspacePath,
  onOpenWorkspaceFileLine,
  annotationRoot = false,
  suggestionMessageId,
  suggestionOffset = 0,
}: {
  readonly text: string;
  /** Marks this text as what transcript annotations anchor to. */
  readonly annotationRoot?: boolean;
  readonly suggestionMessageId?: string;
  readonly suggestionOffset?: number;
  readonly workspacePath?: string;
  readonly onOpenWorkspaceFileLine?: (target: WorkspaceFileLine) => void;
}) {
  const openSuggestions = useContext(MessageSuggestionActionContext);
  const components = useMemo(() => {
    const base = onOpenWorkspaceFileLine
      ? markdownComponents(onOpenWorkspaceFileLine)
      : PLAIN_MARKDOWN_COMPONENTS;
    return openSuggestions && suggestionMessageId
      ? {
          ...base,
          ...messageSuggestionComponents(
            suggestionMessageId,
            openSuggestions,
            suggestionOffset,
            text,
          ),
        }
      : base;
  }, [onOpenWorkspaceFileLine, openSuggestions, suggestionMessageId, suggestionOffset, text]);
  const remarkPlugins = useMemo(
    () =>
      onOpenWorkspaceFileLine
        ? [remarkGfm, remarkWorkspaceFileLines(workspacePath ?? null)]
        : REMARK_PLUGINS,
    [onOpenWorkspaceFileLine, workspacePath],
  );
  const annotationProps = { "data-annotation-root": annotationRoot ? "" : undefined };
  const content = (
    <ReactMarkdown components={components} remarkPlugins={remarkPlugins}>
      {text}
    </ReactMarkdown>
  );
  return openSuggestions && suggestionMessageId && text.trim() ? (
    <PassageWorkflowActions
      tag="div"
      className="message__content"
      props={annotationProps}
      open={openSuggestions}
      passage={{
        kind: "message",
        messageId: suggestionMessageId,
        start: suggestionOffset,
        end: suggestionOffset + text.length,
        preview: passagePreview(text),
      }}
    >
      {content}
    </PassageWorkflowActions>
  ) : (
    <div className="message__content" {...annotationProps}>
      {content}
    </div>
  );
});
