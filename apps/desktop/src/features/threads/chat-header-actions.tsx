import { WorkspaceOpenActions } from "./workspace-open-actions";
import type { OpenInEditorState } from "./hooks/use-open-in-editor";
import type { SessionRecord } from "../../../contracts/desktop-state";
import { ThreadActionsMenu } from "./thread-actions";
import type { ThreadAction } from "./thread-actions";
import type { ThreadMenuState } from "./hooks/use-thread-actions";
import { formatRelativeTime } from "../../lib/string-utils";

interface ChatHeaderActionsProps {
  readonly session?: SessionRecord;
  readonly openInEditor: OpenInEditorState;
  readonly onOpenFolder: () => void;
  readonly threadMenu: ThreadMenuState;
  readonly actions: readonly ThreadAction[] | undefined;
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
  openInEditor,
  onOpenFolder,
}: ChatHeaderActionsProps) {
  const menuOpen = threadMenu.openMenu?.surface === "header";
  const closeMenu = threadMenu.closeHeaderMenu;

  return (
    <>
      {session && session.status !== "running" && (
        <div className="chat-header__status">{formatRelativeTime(session.updatedAt)}</div>
      )}
      <div className="chat-header__menu-wrap" ref={menuOpen ? threadMenu.menuWrapRef : undefined}>
        <button
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label={session ? "Thread actions" : "Project actions"}
          className="icon-button topbar__icon chat-header__menu-trigger"
          data-testid="thread-header-menu"
          type="button"
          onClick={threadMenu.toggleHeaderMenu}
        >
          <span className="topbar__control-label" aria-hidden="true">
            Actions
          </span>
          <span aria-hidden="true">…</span>
        </button>
        {menuOpen && (
          <ThreadActionsMenu actions={actions ?? []} className="chat-header__menu">
            {actions && <div className="workspace-open-actions__separator" role="separator" />}
            <WorkspaceOpenActions
              state={openInEditor}
              onOpenFolder={onOpenFolder}
              onClose={closeMenu}
            />
          </ThreadActionsMenu>
        )}
      </div>
    </>
  );
}
