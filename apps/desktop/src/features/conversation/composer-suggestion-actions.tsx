import { useState } from "react";
import { WORKFLOW_ACTIONS, type ProjectSuggestionSource } from "../../../contracts/code-suggestion";
import type { latestSuggestionTurn, SuggestionAction } from "../../../contracts/suggestion-turn";
import { SparkIcon } from "../../ui/icons";

export interface ComposerSuggestionWorkflow {
  readonly suggestion: ReturnType<typeof latestSuggestionTurn>;
  readonly pending: boolean;
  readonly error?: string;
  readonly act: (action: SuggestionAction) => void;
  readonly open: (source: ProjectSuggestionSource) => void;
}

export function ComposerSuggestionActions({
  workflow,
  running,
}: {
  readonly workflow: ComposerSuggestionWorkflow;
  readonly running: boolean;
}) {
  const [choosingFor, setChoosingFor] = useState<string>();
  const [dismissedTask, setDismissedTask] = useState<string>();
  const { act } = workflow;
  const suggestion = running ? undefined : workflow.suggestion;
  const anchor = suggestion?.reply ?? suggestion?.prompt;
  const task = suggestion?.preparedTask;
  const confirmTask = task && task.id !== dismissedTask;
  const choosingMode = anchor !== undefined && anchor.id === choosingFor;
  const disabled = running || workflow.pending;

  return (
    <>
      {workflow.error && (
        <p className="composer__workflow-error" role="alert">
          {workflow.error}
        </p>
      )}
      <div className="composer__guidance" role="group" aria-label="Suggestion actions">
        {confirmTask ? (
          <>
            <button
              type="button"
              className="button button--primary composer__workflow"
              disabled={disabled}
              onClick={() => act({ action: "start", messageId: task.id })}
            >
              Start task
            </button>
            <button
              type="button"
              className="button button--secondary composer__workflow"
              disabled={disabled}
              onClick={() => {
                setDismissedTask(task.id);
                setChoosingFor(undefined);
              }}
            >
              Cancel
            </button>
          </>
        ) : suggestion && anchor && !choosingMode ? (
          <>
            <button
              type="button"
              className="button button--primary composer__workflow"
              disabled={disabled}
              onClick={() =>
                act({ action: suggestion.retry ? "another" : "prepare", messageId: anchor.id })
              }
            >
              {suggestion.retry ? "Retry" : "Try this"}
            </button>
            {!suggestion.retry && (
              <button
                type="button"
                className="button button--secondary composer__workflow"
                disabled={disabled}
                onClick={() => act({ action: "another", messageId: anchor.id })}
              >
                Give me another
              </button>
            )}
          </>
        ) : (
          WORKFLOW_ACTIONS.map(({ intent, label }) => (
            <button
              key={intent}
              type="button"
              className="button button--secondary composer__workflow"
              disabled={disabled}
              onClick={() => workflow.open({ kind: "project", intent })}
            >
              {intent === "next-step" && <SparkIcon />}
              {label}
            </button>
          ))
        )}
        {anchor && !confirmTask && (
          <button
            type="button"
            className="button composer__workflow-switch"
            disabled={disabled}
            onClick={() => setChoosingFor(choosingMode ? undefined : anchor.id)}
          >
            {choosingMode
              ? suggestion?.retry
                ? "Back to retry"
                : "Back to suggestion"
              : "Change mode"}
          </button>
        )}
      </div>
    </>
  );
}
