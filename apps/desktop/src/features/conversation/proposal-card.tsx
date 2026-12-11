import type { SessionRef } from "@pi-gui/session-driver/types";
import { createContext, useContext } from "react";
import type { Proposal, ProposalAction, ProposalState } from "../../../contracts/proposal";
import { SparkIcon } from "../../ui/icons";

export interface ProposalControls {
  readonly act: (action: ProposalAction) => void;
  readonly discuss: (proposal: Proposal) => void;
  readonly running: boolean;
  readonly archived: boolean;
  readonly editingQueue: boolean;
  readonly openThread?: (target: SessionRef) => void;
}

export const ProposalControlsContext = createContext<ProposalControls | null>(null);

const statusText: Record<ProposalState["status"], string> = {
  discovering: "Looking for a proposal…",
  ready: "Ready to start",
  question: "Needs your input",
  blocked: "Blocked",
  none: "No useful proposal found",
  failed: "Discovery failed",
  cancelled: "Discovery cancelled",
  interrupted: "Discovery interrupted",
  starting: "Checking the proposal and starting work…",
  stale: "Proposal needs a refresh",
  "start-failed": "Work couldn’t start",
  "start-interrupted": "Start interrupted",
  running: "Work in progress",
  completed: "Run completed",
  stopped: "Run stopped",
  "work-failed": "Run failed",
  "work-interrupted": "Run interrupted",
};

export function ProposalCard({
  proposal,
  openRun,
}: {
  readonly proposal: Proposal;
  readonly openRun?: () => void;
}) {
  const controls = useContext(ProposalControlsContext);
  const { id, source, state } = proposal;
  const kind = source.intent === "maintain" ? "Maintain" : "Build";
  const plan = "plan" in state ? state.plan : undefined;
  const finding = plan?.finding;
  const start = state.status === "ready" || state.status === "start-failed";
  const pending = state.status === "discovering" || state.status === "starting";
  const retry = [
    "blocked",
    "cancelled",
    "failed",
    "interrupted",
    "start-interrupted",
    "work-interrupted",
    "stale",
  ].includes(state.status);
  const discuss = Boolean(plan) || state.status === "question" || state.status === "blocked";
  const another = !pending && state.status !== "cancelled" && state.status !== "interrupted";
  const detail = "detail" in state ? state.detail : undefined;
  const location = source.location;
  const worktree = "worktree" in state ? state.worktree : undefined;

  return (
    <article className="proposal-card" aria-label={`${kind} proposal`} data-status={state.status}>
      <header className="proposal-card__header">
        <SparkIcon />
        <strong>{kind}</strong>
        {location ? (
          <span className="proposal-card__source" title={location.path}>
            {location.path}
            {location.kind === "code" ? `:${location.line}` : ""}
          </span>
        ) : source.passage ? (
          <span>From conversation</span>
        ) : null}
      </header>
      <div className="proposal-card__status" role="status">
        {statusText[state.status]}
      </div>
      {plan && (
        <>
          <h3>{plan.title}</h3>
          <p>{plan.rationale}</p>
          {finding && (
            <div className="proposal-card__evidence">
              <strong>
                {finding.confidence === "confirmed" ? "Confirmed finding" : "Hypothesis"}
              </strong>
              <ul>
                {finding.evidence.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            </div>
          )}
          <details open={start ? true : undefined}>
            <summary>Plan</summary>
            <ol>
              {plan.steps.map((step, index) => (
                <li key={index}>{step}</li>
              ))}
            </ol>
            <p>
              <strong>Verify</strong> {plan.verification}
            </p>
          </details>
        </>
      )}
      {detail && <p>{detail}</p>}
      {state.status === "question" && <p>{state.question}</p>}
      {state.status === "start-interrupted" && (
        <p>The app closed while Pi was starting. Check the conversation before retrying.</p>
      )}
      {state.status === "work-interrupted" && (
        <p>The app closed before the run finished. Review any partial work before retrying.</p>
      )}
      {worktree && controls?.openThread && (
        <button
          type="button"
          className="button button--secondary proposal-card__run"
          onClick={() => controls.openThread?.(worktree)}
        >
          Open worktree thread
        </button>
      )}
      {openRun && (
        <button
          type="button"
          className="button button--secondary proposal-card__run"
          onClick={openRun}
        >
          Jump to run
        </button>
      )}
      {controls && !controls.archived && (
        <>
          {start && controls.running && (
            <p className="proposal-card__status">
              Start is available when the current run finishes.
            </p>
          )}
          <footer className="proposal-card__actions">
            {state.status === "discovering" && (
              <button
                type="button"
                className="button button--secondary"
                onClick={() => controls.act({ action: "cancel", id })}
              >
                Cancel
              </button>
            )}
            {state.status === "question" &&
              state.options.map((answer) => (
                <button
                  type="button"
                  className="button button--secondary"
                  key={answer}
                  onClick={() => controls.act({ action: "answer", id, answer })}
                >
                  {answer}
                </button>
              ))}
            {start && (
              <button
                type="button"
                className="button button--primary"
                disabled={controls.running}
                onClick={() => controls.act({ action: "start", id })}
              >
                Start
              </button>
            )}
            {retry && (
              <button
                type="button"
                className="button button--secondary"
                onClick={() => controls.act({ action: "retry", id })}
              >
                {state.status === "stale" ? "Refresh proposal" : "Retry"}
              </button>
            )}
            {another && (
              <button
                type="button"
                className="button button--secondary"
                onClick={() => controls.act({ action: "another", id })}
              >
                Suggest another
              </button>
            )}
            {discuss && (
              <button
                type="button"
                className="button button--secondary"
                onClick={() => controls.discuss(proposal)}
                disabled={controls.editingQueue}
                title={
                  controls.editingQueue
                    ? "Finish editing the queued message first"
                    : "Add the proposal to the composer"
                }
              >
                Discuss
              </button>
            )}
          </footer>
          {start && proposal.worktreeCommit && !worktree && (
            <details className="proposal-card__worktree">
              <summary>Separate worktree</summary>
              <p>
                Starts a new thread from commit{" "}
                <code title={proposal.worktreeCommit}>{proposal.worktreeCommit.slice(0, 12)}</code>.
                The new worktree contains committed files only.
              </p>
              <button
                type="button"
                className="button button--secondary"
                onClick={() => controls.act({ action: "start-worktree", id })}
              >
                Start in separate worktree
              </button>
            </details>
          )}
        </>
      )}
    </article>
  );
}
