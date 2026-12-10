import {
  createContext,
  createElement,
  type ComponentPropsWithoutRef,
  type MouseEvent,
} from "react";
import type { Components, ExtraProps } from "react-markdown";
import type { MessageSuggestionSource } from "../../../contracts/code-suggestion";
import { SparkIcon } from "../../ui/icons";

export const MessageSuggestionActionContext = createContext<
  ((source: MessageSuggestionSource) => void) | undefined
>(undefined);

export function messageSuggestionComponents(
  messageId: string,
  open: (source: MessageSuggestionSource) => void,
  offset: number,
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

      const suggest = () =>
        open({
          kind: "message",
          messageId,
          start: start + offset,
          end: end + offset,
          ...(tag.startsWith("h") ? { includeFollowing: true } : {}),
        });

      return createElement(
        tag,
        {
          ...props,
          className: className
            ? `${className} message-suggestion-passage`
            : "message-suggestion-passage",
          onClick: (event: MouseEvent<HTMLElement>) => {
            const { target, currentTarget } = event;
            if (
              event.defaultPrevented ||
              event.altKey ||
              event.ctrlKey ||
              event.metaKey ||
              event.shiftKey ||
              !(target instanceof Element) ||
              target.closest("a, button, input, select, textarea") ||
              target.closest(".message-suggestion-passage") !== currentTarget ||
              currentTarget.ownerDocument.getSelection()?.isCollapsed === false
            ) {
              return;
            }
            suggest();
          },
        },
        children,
        <button
          type="button"
          className="message-suggestion-action"
          aria-label="Get suggestions"
          onClick={suggest}
        >
          <SparkIcon />
        </button>,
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
