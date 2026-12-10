import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  MAX_PROJECT_GOAL_LENGTH,
  type SuggestionProjectGoal,
} from "../../../contracts/code-suggestion";
import type { PiDesktopApi } from "../../../contracts/ipc";
import { ChevronDownIcon, PencilIcon } from "../../ui/icons";
import { trapDialogFocus } from "../../ui/dialog-focus";

export const suggestionGoalChanges = new EventTarget();
const GOAL_COLLAPSED = "pi-gui:goal-collapsed";

export function useSuggestionProjectGoal(api: PiDesktopApi, workspaceId: string) {
  const [goal, setGoal] = useState<SuggestionProjectGoal>();
  const [editorOpen, setEditorOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    function refresh() {
      api.getSuggestionProjectGoal(workspaceId).then(
        (value) => {
          if (current) setGoal(value);
        },
        () => {},
      );
    }
    refresh();
    suggestionGoalChanges.addEventListener("change", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      current = false;
      suggestionGoalChanges.removeEventListener("change", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [api, workspaceId]);

  function openEditor() {
    setError("");
    setDraft(goal?.text ?? "");
    setEditorOpen(true);
    setBusy(true);
    api.getSuggestionProjectGoal(workspaceId).then(
      (value) => {
        setGoal(value);
        setDraft(value.text);
        setBusy(false);
      },
      () => {
        setGoal(undefined);
        setBusy(false);
        setError("Couldn’t read the project goal in AGENTS.md.");
      },
    );
  }

  function save() {
    if (!goal || busy) return;
    setBusy(true);
    setError("");
    api.saveSuggestionProjectGoal({ workspaceId, text: draft, revision: goal.revision }).then(
      (value) => {
        setGoal(value);
        setBusy(false);
        setEditorOpen(false);
        suggestionGoalChanges.dispatchEvent(new Event("change"));
      },
      (failure: unknown) => {
        setBusy(false);
        setError(
          failure instanceof Error
            ? failure.message.replace(/^Error invoking remote method '[^']+': Error: /, "")
            : "Couldn’t save the project goal.",
        );
      },
    );
  }

  return {
    goal: goal?.text,
    openEditor,
    control: (
      <button
        type="button"
        className="file-reference-card__goal"
        title={goal?.text || "Set a goal for suggestions"}
        onClick={openEditor}
      >
        {goal?.text ? "Using goal" : "Add goal"}
      </button>
    ),
    dialog: editorOpen ? (
      <ProjectGoalDialog
        draft={draft}
        busy={busy}
        error={error}
        canSave={Boolean(goal) && draft.trim() !== goal?.text}
        onChange={setDraft}
        onClose={() => setEditorOpen(false)}
        onSave={save}
      />
    ) : null,
  };
}

export function GoalRow(props: { readonly api: PiDesktopApi; readonly workspaceId: string }) {
  return <WorkspaceGoalRow key={props.workspaceId} {...props} />;
}

function WorkspaceGoalRow({ api, workspaceId }: Parameters<typeof GoalRow>[0]) {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(GOAL_COLLAPSED) === "true";
    } catch {
      return false;
    }
  });
  const { goal, openEditor, dialog } = useSuggestionProjectGoal(api, workspaceId);
  function toggle() {
    setCollapsed(!collapsed);
    try {
      localStorage.setItem(GOAL_COLLAPSED, String(!collapsed));
    } catch {
      // The row still works when storage is unavailable.
    }
  }
  return (
    <div className="thread-goal" data-collapsed={collapsed || undefined}>
      <button
        className="thread-goal__edit"
        type="button"
        aria-label={goal ? "Edit goal" : "Set goal"}
        title={goal || "Set a goal for Next step and suggestions"}
        onClick={openEditor}
      >
        <strong>Goal</strong>
        {!collapsed && <span className="thread-goal__text">{goal || "Set a direction"}</span>}
        <PencilIcon />
      </button>
      <button
        className="icon-button thread-goal__toggle"
        type="button"
        aria-label={collapsed ? "Expand goal" : "Collapse goal"}
        aria-expanded={!collapsed}
        onClick={toggle}
      >
        <ChevronDownIcon />
      </button>
      {dialog}
    </div>
  );
}

function ProjectGoalDialog({
  draft,
  busy,
  error,
  canSave,
  onChange,
  onClose,
  onSave,
}: {
  readonly draft: string;
  readonly busy: boolean;
  readonly error: string;
  readonly canSave: boolean;
  readonly onChange: (text: string) => void;
  readonly onClose: () => void;
  readonly onSave: () => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const dialog = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!busy) input.current?.focus();
  }, [busy]);

  return createPortal(
    <div className="extension-dialog-backdrop">
      <form
        className="extension-dialog project-goal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        ref={dialog}
        onSubmit={(event) => {
          event.preventDefault();
          if (canSave && !busy) onSave();
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !busy) {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
          if (event.key === "Tab") trapDialogFocus(event, dialog.current);
        }}
      >
        <h2 className="extension-dialog__title" id={titleId}>
          Goal
        </h2>
        <p className="extension-dialog__body" id={descriptionId}>
          Next step and Suggestions use this goal. Keep it to one or two sentences. Pi saves it in{" "}
          <code>AGENTS.md</code>.
        </p>
        <textarea
          aria-label="Goal"
          className="settings-search project-goal-dialog__input"
          placeholder="What should this project become?"
          maxLength={MAX_PROJECT_GOAL_LENGTH}
          value={draft}
          disabled={busy}
          onChange={(event) => onChange(event.target.value)}
          ref={input}
        />
        {error ? (
          <p className="settings-warning" role="alert">
            {error}
          </p>
        ) : null}
        <div className="extension-dialog__actions">
          <button
            className="button button--secondary"
            type="button"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </button>
          <button className="button" type="submit" disabled={busy || !canSave}>
            Save goal
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
