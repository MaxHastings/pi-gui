import {
  createContext,
  createElement,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
} from "react";
import { createPortal } from "react-dom";
import type { Components, ExtraProps } from "react-markdown";
import {
  WORKFLOW_ACTIONS,
  type MessageSuggestionSource,
  type ProjectSuggestionSource,
  type WorkflowIntent,
} from "../../../contracts/code-suggestion";
import { SparkIcon } from "../../ui/icons";

export const MessageSuggestionActionContext = createContext<
  ((source: ProjectSuggestionSource) => void) | undefined
>(undefined);

export function messageSuggestionComponents(
  messageId: string,
  open: (source: ProjectSuggestionSource) => void,
  offset: number,
  text: string,
): Components {
  function block<Tag extends "p" | "li" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6">(tag: Tag) {
    return function MessagePassage({
      node,
      children,
      className,
      ...props
    }: ComponentPropsWithoutRef<Tag> & ExtraProps) {
      const start = node?.position?.start.offset;
      const end = node?.position?.end.offset;
      // Loose lists already render individually selectable paragraphs.
      const containsParagraph =
        tag === "li" &&
        node?.children.some((child) => child.type === "element" && child.tagName === "p");
      if (start === undefined || end === undefined || end <= start || containsParagraph) {
        return createElement(tag, { ...props, className }, children);
      }

      const passage: MessageSuggestionSource = {
        kind: "message",
        messageId,
        start: start + offset,
        end: end + offset,
        ...(tag.startsWith("h") ? { includeFollowing: true } : {}),
      };
      return createElement(
        PassageWorkflowActions,
        { tag, props, className, passage, open },
        children,
      );
    };
  }

  return {
    p: block("p"),
    li: block("li"),
    h1: block("h1"),
    h2: block("h2"),
    h3: block("h3"),
    h4: block("h4"),
    h5: block("h5"),
    h6: block("h6"),
  };
}

export function PassageWorkflowActions({
  tag,
  props,
  className,
  passage,
  open,
  children,
}: {
  readonly tag: string;
  readonly props: object;
  readonly className?: string;
  readonly passage: MessageSuggestionSource;
  readonly open: (source: ProjectSuggestionSource) => void;
  readonly children?: React.ReactNode;
}) {
  const menuRef = useRef<HTMLSpanElement>(null);
  const [point, showMenuAt] = useState<{ x: number; y: number }>();
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu || !point) return;
    if (!menu.matches(":popover-open")) menu.showPopover();
    const bounds = menu.getBoundingClientRect();
    menu.style.left = Math.max(6, Math.min(point.x, window.innerWidth - bounds.width - 6)) + "px";
    const below = point.y + 10;
    const top =
      below + bounds.height <= window.innerHeight - 6 ? below : point.y - bounds.height - 10;
    menu.style.top = Math.max(6, top) + "px";
    menu.querySelector("button")?.focus({ preventScroll: true });
  }, [point]);

  useEffect(() => {
    if (!point) return;
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      showMenuAt(undefined);
    }
    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        showMenuAt(undefined);
      }
    }
    const dismiss = () => showMenuAt(undefined);
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("pointerdown", dismissOutside, true);
    window.addEventListener("keydown", dismissOnEscape, true);
    return () => {
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("pointerdown", dismissOutside, true);
      window.removeEventListener("keydown", dismissOnEscape, true);
    };
  }, [point]);

  function choose(intent: WorkflowIntent) {
    showMenuAt(undefined);
    open({ kind: "project", intent, passage });
  }

  return createElement(
    tag,
    {
      ...props,
      "data-actions-open": point ? true : undefined,
      className: className
        ? `${className} message-suggestion-passage`
        : "message-suggestion-passage",
      onContextMenu: (event: React.MouseEvent<HTMLElement>) => {
        if (event.target instanceof Element && event.target.closest("a")) return;
        // A selected phrase has its own actions. Never substitute a whole paragraph.
        const selection = window.getSelection();
        if (
          selection &&
          !selection.isCollapsed &&
          selection.containsNode(event.currentTarget, true)
        ) {
          if (event.currentTarget.closest(".timeline-surface")?.querySelector(".annotation-add")) {
            event.preventDefault();
            event.stopPropagation();
          }
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        showMenuAt({ x: event.clientX, y: event.clientY });
      },
    },
    children,
    <button
      type="button"
      className="message-suggestion-action"
      aria-label="Actions for this passage"
      aria-expanded={!!point}
      onClick={(event) => {
        const button = event.currentTarget.getBoundingClientRect();
        showMenuAt({ x: button.right, y: button.bottom });
      }}
    >
      <SparkIcon />
    </button>,
    point &&
      createPortal(
        <span
          className="workflow-action-menu"
          data-message-workflow-menu
          popover="manual"
          ref={menuRef}
          style={{ left: point.x, top: point.y }}
        >
          <span className="workflow-action-menu__scope">
            {tag === "li"
              ? "List item"
              : passage.includeFollowing
                ? "Heading and context"
                : "Paragraph"}
          </span>
          {WORKFLOW_ACTIONS.map(({ intent, label }) => (
            <button
              key={intent}
              type="button"
              className="button button--secondary"
              onClick={() => choose(intent)}
            >
              {label}
            </button>
          ))}
        </span>,
        document.body,
      ),
  );
}
