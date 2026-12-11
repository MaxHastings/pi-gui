import { WORKFLOW_ACTIONS, type ProjectSuggestionSource } from "../../../contracts/code-suggestion";
import type { latestSuggestionTurn, SuggestionAction } from "../../../contracts/suggestion-turn";
import { SparkIcon } from "../../ui/icons";

export interface ComposerSuggestionWorkflow {
  readonly suggestion: ReturnType<typeof latestSuggestionTurn>;
  readonly pending: boolean;
  readonly error?: string;
  readonly review: (text: string) => void;
  readonly act: (action: SuggestionAction) => void;
  readonly open: (source: ProjectSuggestionSource) => void;
}

export function ComposerSuggestionActions({
  workflow,
}: {
  readonly workflow: ComposerSuggestionWorkflow;
}) {
  const { act } = workflow;
  // The optimistic prompt arrives before the session reports running. An absent
  // reply in that window is still pending, not a failed recommendation.
  const suggestion = workflow.pending ? undefined : workflow.suggestion;
  const anchor = suggestion?.reply ?? suggestion?.prompt;
  const task = suggestion?.preparedTask;

  const disabled = workflow.pending;

  return (
    <>
      {workflow.error && (
        <p className="composer__workflow-error" role="alert">
          {workflow.error}
        </p>
      )}
      <div className="composer__guidance" role="group" aria-label="Suggestion actions">
        {suggestion && anchor && (
          <div className="composer__recommendation">
            <button
              type="button"
              className="button button--primary composer__workflow"
              disabled={disabled}
              onClick={() =>
                suggestion.retry
                  ? act({ action: "another", messageId: anchor.id })
                  : workflow.review(task?.text ?? anchor.text)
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
          </div>
        )}
        <div className="composer__project-actions">
          {WORKFLOW_ACTIONS.map(({ intent, label }) => (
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
          ))}
        </div>
      </div>
    </>
  );
}
