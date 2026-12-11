import { useEffect, useId, useState } from "react";
import {
  WORKFLOW_ACTIONS,
  type PrepareTaskDraftInput,
  type SuggestionProjectGoal,
} from "../../../contracts/code-suggestion";
import type { StartThreadInput } from "../../../contracts/desktop-state";
import type { PiDesktopApi } from "../../../contracts/ipc";
import { SparkIcon } from "../../ui/icons";
import { suggestionGoalChanges } from "../workbench/project-goal";

export function NewThreadDirection({
  api,
  workspaceId,
  model,
  starting,
  needsModel,
  startError,
  onStart,
  onCreateTask,
  onClearError,
}: {
  readonly api: PiDesktopApi;
  readonly workspaceId: string;
  readonly model?: PrepareTaskDraftInput["model"];
  readonly starting: boolean;
  readonly needsModel: boolean;
  readonly startError?: string;
  readonly onClearError: () => void;
  readonly onStart: (suggestion: NonNullable<StartThreadInput["suggestion"]>) => void;
  readonly onCreateTask: () => void;
}) {
  const inputId = useId();
  const [direction, setDirection] = useState<SuggestionProjectGoal>();
  const [draft, setDraft] = useState("");
  const [previous, setPrevious] = useState<string>();
  const [refining, setRefining] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api.getSuggestionProjectGoal(workspaceId).then(
      (next) => {
        if (cancelled) return;
        setDirection(next);
        setDraft(next.text);
      },
      (error: unknown) => {
        if (!cancelled) setError(describeError(error));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, reload, workspaceId]);

  const text = draft.trim();
  const busy = saving || starting || refining;
  const dirty = direction && text !== direction.text;
  const canStart = Boolean(direction && !busy && !needsModel);

  function refine() {
    setRefining(true);
    setError("");
    api.refineSuggestionProjectGoal({ workspaceId, text, model }).then(
      (next) => {
        if (next !== draft) {
          setPrevious(draft);
          setDraft(next);
        }
        setRefining(false);
      },
      (failure: unknown) => {
        setError(describeError(failure));
        setRefining(false);
      },
    );
  }

  function save(afterSave?: () => void) {
    if (!direction || busy) return;
    setSaving(true);
    setError("");
    api.saveSuggestionProjectGoal({ workspaceId, text, revision: direction.revision }).then(
      (next) => {
        setDirection(next);
        setDraft(next.text);
        setSaving(false);
        setPrevious(undefined);
        afterSave?.();
        suggestionGoalChanges.dispatchEvent(new Event("change"));
      },
      (error: unknown) => {
        setSaving(false);
        setError(describeError(error));
      },
    );
  }

  return (
    <div className="new-thread__direction">
      <div className="new-thread__direction-heading">
        <label htmlFor={inputId}>Project direction</label>
        {previous !== undefined && (
          <button
            type="button"
            className="button button--ghost"
            disabled={busy}
            onClick={() => {
              setDraft(previous);
              setPrevious(undefined);
              setError("");
            }}
          >
            Undo
          </button>
        )}
        <button
          type="button"
          className="button button--ghost"
          disabled={!text || busy || needsModel}
          onClick={refine}
        >
          <SparkIcon />
          {refining ? "Refining…" : "Refine direction"}
        </button>
      </div>
      <textarea
        id={inputId}
        aria-describedby={`${inputId}-storage`}
        rows={2}
        value={draft}
        onChange={(event) => {
          setPrevious(undefined);
          setDraft(event.currentTarget.value);
        }}
        placeholder="What do you want to make possible in this project?"
        disabled={!direction || busy}
      />
      <p className="new-thread__direction-storage" id={`${inputId}-storage`}>
        {dirty
          ? "Unsaved · Build, Maintain and Create task save this direction."
          : text
            ? "Saved for this project and its worktrees."
            : "Optional · Guides suggestions across this project and its worktrees."}
      </p>
      <div className="new-thread__direction-actions">
        {WORKFLOW_ACTIONS.map(({ intent, label }) => (
          <button
            key={intent}
            className={`button button--${intent === "next-step" ? "primary" : "secondary"}`}
            type="button"
            disabled={!canStart}
            title={
              intent === "next-step"
                ? "Find a useful next capability"
                : intent === "maintain"
                  ? "Find something worth improving or fixing"
                  : "Draft a task for Pi"
            }
            onClick={() => {
              if (intent === "create-task") {
                if (dirty) save(onCreateTask);
                else onCreateTask();
              } else if (direction) onStart({ intent, direction: { ...direction, text } });
            }}
          >
            {intent === "next-step" && <SparkIcon />}
            {label}
          </button>
        ))}
        <button
          className="button button--secondary new-thread__direction-save"
          type="button"
          disabled={!direction || text === direction.text || busy}
          onClick={() => save()}
        >
          {saving ? "Saving…" : "Save direction"}
        </button>
      </div>
      {starting && <p role="status">Opening thread…</p>}
      {(error || startError) && (
        <div className="settings-warning" role="alert">
          {error || startError}
          {(!direction || (error || startError)?.includes("Project direction changed")) && (
            <button
              type="button"
              className="button button--secondary"
              onClick={() => {
                setError("");
                onClearError();
                setDirection(undefined);
                setReload((attempt) => attempt + 1);
              }}
            >
              Reload direction
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function describeError(error: unknown) {
  return error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, "")
    : "Couldn’t load or save the project direction.";
}
