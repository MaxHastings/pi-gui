import { SparkIcon } from "../../ui/icons";
import type { SessionRecord } from "../../../contracts/desktop-state";
import { ThreadActionsMenu } from "./thread-actions";
import type { ThreadAction } from "./thread-actions";
import type { ThreadMenuState } from "./hooks/use-thread-actions";
import { formatRelativeTime } from "../../lib/string-utils";

interface ChatHeaderActionsProps {
  readonly session: SessionRecord;
  readonly threadMenu: ThreadMenuState;
  readonly actions: readonly ThreadAction[] | undefined;
  readonly onOpenSuggestionHistory: () => void;
}

/**
 * The status text and actions button the topbar shows for an open thread. The
 * menu list itself comes from the shared thread actions, so every surface
 * offers the same set.
 */
export function ChatHeaderActions({
  session,
  threadMenu,
  actions,
  onOpenSuggestionHistory,
}: ChatHeaderActionsProps) {
  return (
    <>
      {session.status !== "running" && (
        <div className="chat-header__status">{formatRelativeTime(session.updatedAt)}</div>
      )}
      <div
        className="chat-header__menu-wrap"
        ref={threadMenu.openMenu?.surface === "header" ? threadMenu.menuWrapRef : undefined}
      >
        <button
          aria-haspopup="menu"
          aria-expanded={threadMenu.openMenu?.surface === "header"}
          aria-label="Thread actions"
          className="icon-button topbar__icon"
          data-testid="thread-header-menu"
          type="button"
          onClick={threadMenu.toggleHeaderMenu}
        >
          <span className="topbar__control-label" aria-hidden="true">
            Actions
          </span>
          <span aria-hidden="true">…</span>
        </button>
        {threadMenu.openMenu?.surface === "header" && actions ? (
          <ThreadActionsMenu
            actions={[
              ...actions,
              {
                id: "suggestion-history",
                title: "Suggestion history",
                icon: <SparkIcon />,
                run: () => {
                  threadMenu.toggleHeaderMenu();
                  onOpenSuggestionHistory();
                },
              },
            ]}
            className="chat-header__menu"
          />
        ) : null}
      </div>
    </>
  );
}
