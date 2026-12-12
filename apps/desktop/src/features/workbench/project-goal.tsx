import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type {
  DiscoveryIntent,
  ProjectSuggestionSource,
  SuggestionProjectGoal,
} from "../../../contracts/code-suggestion";
import type { PiDesktopApi } from "../../../contracts/ipc";
import { ChevronDownIcon, PencilIcon, SparkIcon } from "../../ui/icons";
import { trapDialogFocus } from "../../ui/dialog-focus";

export const suggestionGoalChanges = new EventTarget();
const GOAL_COLLAPSED = "pi-gui:goal-collapsed";

interface GoalRowProps {
  readonly api: PiDesktopApi;
  readonly workspaceId: string;
  readonly onSuggest?: (source: ProjectSuggestionSource) => void;
}

function useSuggestionProjectGoal({ api, workspaceId, onSuggest }: GoalRowProps) {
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
        setError("Couldn’t read the project direction.");
      },
    );
  }

  function save(intent?: DiscoveryIntent) {
    if (!goal || busy) return;
    setBusy(true);
    setError("");
    api.saveSuggestionProjectGoal({ workspaceId, text: draft, revision: goal.revision }).then(
      (value) => {
        setGoal(value);
        setBusy(false);
        setEditorOpen(false);
        suggestionGoalChanges.dispatchEvent(new Event("change"));
        if (intent) onSuggest?.({ kind: "project", intent });
      },
      (failure: unknown) => {
        setBusy(false);
        setError(
          failure instanceof Error
            ? failure.message.replace(/^Error invoking remote method '[^']+': Error: /, "")
            : "Couldn’t save the project direction.",
        );
      },
    );
  }

  return {
    goal: goal?.text,
    openEditor,
    dialog: editorOpen ? (
      <ProjectGoalDialog
        draft={draft}
        busy={busy}
        error={error}
        canSave={Boolean(goal) && draft.trim() !== goal?.text}
        onChange={setDraft}
        onClose={() => setEditorOpen(false)}
        onRefine={(text) => api.refineSuggestionProjectGoal({ workspaceId, text })}
        canDiscover={Boolean(onSuggest)}
        onSave={save}
      />
    ) : null,
  };
}

export function GoalRow(props: GoalRowProps) {
  return <WorkspaceGoalRow key={props.workspaceId} {...props} />;
}

function WorkspaceGoalRow(props: GoalRowProps) {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(GOAL_COLLAPSED) === "true";
    } catch {
      return false;
    }
  });
  const { goal, openEditor, dialog } = useSuggestionProjectGoal(props);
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
        aria-label={goal ? "Edit project direction" : "Set project direction"}
        title={goal || "Set a direction for Build and Maintain"}
        onClick={openEditor}
      >
        <strong>Direction</strong>
        {!collapsed && <span className="thread-goal__text">{goal || "Set a direction"}</span>}
        <PencilIcon />
      </button>
      <button
        className="icon-button thread-goal__toggle"
        type="button"
        aria-label={collapsed ? "Expand direction" : "Collapse direction"}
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
  canDiscover,
  onChange,
  onClose,
  onRefine,
  onSave,
}: {
  readonly draft: string;
  readonly busy: boolean;
  readonly error: string;
  readonly canSave: boolean;
  readonly onChange: (text: string) => void;
  readonly onClose: () => void;
  readonly onRefine: (text: string) => Promise<string>;
  readonly canDiscover: boolean;
  readonly onSave: (intent?: DiscoveryIntent) => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const dialog = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const pendingRefinement = useRef<Promise<string> | undefined>(undefined);
  const [refining, setRefining] = useState(false);
  const [previousDraft, setPreviousDraft] = useState<string>();
  const [refinementError, setRefinementError] = useState("");

  useEffect(() => {
    if (!busy) input.current?.focus();
  }, [busy]);

  useEffect(
    () => () => {
      pendingRefinement.current = undefined;
    },
    [],
  );

  function refine() {
    if (busy || pendingRefinement.current || !draft.trim()) return;
    setRefining(true);
    setRefinementError("");
    const request = Promise.resolve().then(() => onRefine(draft));
    pendingRefinement.current = request;
    request
      .then((revised) => {
        if (pendingRefinement.current !== request || revised === draft) return;
        setPreviousDraft(draft);
        onChange(revised);
      })
      .catch((failure: unknown) => {
        if (pendingRefinement.current !== request) return;
        setRefinementError(
          failure instanceof Error
            ? failure.message.replace(/^Error invoking remote method '[^']+': Error: /, "")
            : "Couldn’t refine the project direction.",
        );
      })
      .finally(() => {
        if (pendingRefinement.current !== request) return;
        pendingRefinement.current = undefined;
        setRefining(false);
        input.current?.focus();
      });
  }

  function close() {
    pendingRefinement.current = undefined;
    onClose();
  }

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
          if (canSave && !busy && !refining) onSave();
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !busy) {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
          if (event.key === "Tab") trapDialogFocus(event, dialog.current);
        }}
      >
        <header className="project-goal-dialog__header">
          <div className="project-goal-dialog__heading">
            <h2 className="extension-dialog__title" id={titleId}>
              Project direction
            </h2>
            <div className="project-goal-dialog__controls project-goal-dialog__refinement">
              <button
                className="button button--ghost"
                type="button"
                disabled={busy || refining || !draft.trim()}
                onClick={refine}
              >
                <SparkIcon />
                {refining ? "Refining…" : "Refine direction"}
              </button>
              {previousDraft !== undefined && (
                <button
                  className="button"
                  type="button"
                  disabled={busy || refining}
                  onClick={() => {
                    onChange(previousDraft);
                    setPreviousDraft(undefined);
                    setRefinementError("");
                    input.current?.focus();
                  }}
                >
                  Undo
                </button>
              )}
            </div>
          </div>
          <p className="extension-dialog__body" id={descriptionId}>
            Saving alone keeps the current suggestion. Build or Maintain gets a new one without
            changing files.
          </p>
        </header>
        <textarea
          aria-label="Project direction"
          className="extension-dialog__editor project-goal-dialog__input"
          placeholder="What should this project become?"
          value={draft}
          disabled={busy}
          readOnly={refining}
          onChange={(event) => {
            setPreviousDraft(undefined);
            setRefinementError("");
            onChange(event.target.value);
          }}
          ref={input}
        />
        {refinementError || error ? (
          <p className="settings-warning" role="alert">
            {refinementError || error}
          </p>
        ) : null}
        <div className="extension-dialog__actions">
          {canDiscover && canSave && Boolean(draft.trim()) && (
            <div className="project-goal-dialog__controls">
              <button
                className="button"
                type="button"
                disabled={busy || refining}
                onClick={() => onSave("next-step")}
              >
                Save &amp; Build
              </button>
              <button
                className="button"
                type="button"
                disabled={busy || refining}
                onClick={() => onSave("maintain")}
              >
                Save &amp; Maintain
              </button>
            </div>
          )}
          <div className="project-goal-dialog__controls project-goal-dialog__save">
            <button className="button" type="button" disabled={busy} onClick={close}>
              Cancel
            </button>
            <button
              className="button button--primary"
              type="submit"
              disabled={busy || refining || !canSave}
            >
              Save direction
            </button>
          </div>
        </div>
      </form>
    </div>,
    document.body,
  );
}
