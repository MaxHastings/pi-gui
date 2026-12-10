import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  MAX_PROJECT_GOAL_LENGTH,
  type SuggestionProjectGoal,
} from "../../../contracts/code-suggestion";
import type { PiDesktopApi } from "../../../contracts/ipc";
import { trapDialogFocus } from "../../ui/dialog-focus";

export function useSuggestionProjectGoal(
  api: PiDesktopApi,
  workspaceId: string,
  onSaved: () => void,
) {
  const [goal, setGoal] = useState<SuggestionProjectGoal>();
  const [editorOpen, setEditorOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    api.getSuggestionProjectGoal(workspaceId).then(
      (value) => {
        if (current) setGoal(value);
      },
      () => {},
    );
    return () => {
      current = false;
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
        onSaved();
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
    control: (
      <button
        type="button"
        className="file-reference-card__goal"
        title={goal?.text || "Set a goal for this project’s suggestions"}
        onClick={openEditor}
      >
        {goal?.text ? "Using project goal" : "Add project goal"}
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
          Project goal
        </h2>
        <p className="extension-dialog__body" id={descriptionId}>
          Suggestions use this goal alongside the hovered code. It’s saved in the project’s{" "}
          <code>AGENTS.md</code>.
        </p>
        <textarea
          aria-label="Project goal"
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
