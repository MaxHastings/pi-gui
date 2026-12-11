import { useEffect, useRef, useState, type ReactNode } from "react";
import { CloseIcon } from "../../ui/icons";
import type { CodeSuggestionPlanResult } from "../../../contracts/code-suggestion";
import type { PiDesktopApi } from "../../../contracts/ipc";
import type { SuggestionHistoryEntry } from "../../../contracts/suggestion-history";

export function SuggestionHistoryPane({
  api,
  onBack,
}: {
  readonly api: PiDesktopApi;
  readonly onBack: () => void;
}) {
  const [result, setResult] = useState<readonly SuggestionHistoryEntry[] | "error">();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus();
    let active = true;
    void api.suggestionHistory().then(
      (entries) => {
        if (active) setResult(entries);
      },
      () => {
        if (active) setResult("error");
      },
    );
    return () => {
      active = false;
    };
  }, [api]);

  const runs = new Map<string, SuggestionHistoryEntry[]>();
  if (result && result !== "error") {
    for (const entry of result) {
      const entries = runs.get(entry.runId);
      if (entries) {
        entries.push(entry);
        runs.delete(entry.runId);
      }
      // Groups follow the order of their latest event, including resumed plans.
      runs.set(entry.runId, entries ?? [entry]);
    }
  }

  return (
    <section
      aria-label="Suggestion history"
      className="suggestions-pane"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          onBack();
        }
      }}
    >
      <div className="suggestions-pane__content">
        <header className="suggestions-pane__header">
          <button
            type="button"
            className="icon-button"
            aria-label="Close history"
            title="Close history"
            onClick={onBack}
          >
            <CloseIcon />
          </button>
          <span className="suggestions-pane__hint">Stored on this device</span>
        </header>
        <h1 ref={title} tabIndex={-1}>
          Suggestion history
        </h1>
        {!result ? <p role="status">Loading history…</p> : null}
        {result === "error" ? <p role="alert">Couldn’t load suggestion history.</p> : null}
        {result?.length === 0 ? <p>No suggestions saved for this thread yet.</p> : null}
        {[...runs].reverse().map(([id, entries], index) => {
          const latest = entries.at(-1)!;
          const ideas = entries.find((entry) => entry.type === "ideas");
          const picked = entries.filter((entry) => entry.type === "picked").at(-1);
          const source = ideas?.source;
          const label =
            source && "path" in source
              ? `${source.path}:${source.line}`
              : source?.kind === "project"
                ? source.intent === "maintain"
                  ? "Maintain"
                  : source.intent === "investigate"
                    ? "Fix"
                    : source.intent === "cleanup"
                      ? "Clean"
                      : source.intent === "continue"
                        ? "Build on recent work"
                        : source.intent === "pivot"
                          ? "Explore other directions"
                          : "Build"
                : "Message";
          return (
            <details key={id} open={index === 0} className="suggestion-history__run">
              <summary>
                <strong>{picked?.suggestion.title ?? label}</strong>
                <time dateTime={latest.at}>{new Date(latest.at).toLocaleString()}</time>
              </summary>
              <ol className="suggestion-history__events">
                {entries.map((entry, eventIndex) => (
                  <li key={eventIndex}>
                    <HistoryEvent entry={entry} />
                  </li>
                ))}
              </ol>
            </details>
          );
        })}
      </div>
    </section>
  );
}

function HistoryEvent({ entry }: { readonly entry: SuggestionHistoryEntry }) {
  let content: ReactNode;
  switch (entry.type) {
    case "ideas":
      content = (
        <>
          <strong>Suggestions</strong>
          {entry.result.state === "suggestion" ? (
            <ul>
              {entry.result.suggestions.map(({ title, description, plan }) => (
                <li key={title}>
                  <strong>{title}</strong> · {description}
                  {plan && (
                    <details className="suggestions-pane__context">
                      <summary>Plan included</summary>
                      <RecordedPlan result={plan} />
                    </details>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p>
              {entry.result.state === "none" ? "No suggestions returned." : entry.result.message}
            </p>
          )}
          <details className="suggestions-pane__context">
            <summary>Source and context</summary>
            <pre>{JSON.stringify(entry.result.context ?? entry.source, null, 2)}</pre>
          </details>
        </>
      );
      break;
    case "plan":
      content = (
        <>
          <RecordedPlan result={entry.result} />
          {entry.context ? (
            <details className="suggestions-pane__context">
              <summary>Planning context</summary>
              <pre>{JSON.stringify(entry.context, null, 2)}</pre>
            </details>
          ) : null}
        </>
      );
      break;
    case "picked":
      content = <p>Picked · {entry.suggestion.title}</p>;
      break;
    case "answered":
      content = (
        <>
          <strong>{entry.previousAnswer === undefined ? "Answered" : "Changed answer"}</strong>
          <p>{entry.choice.question}</p>
          {entry.previousAnswer === undefined ? null : <p>Previous · {entry.previousAnswer}</p>}
          <p>{entry.choice.answer}</p>
        </>
      );
      break;
    case "drafted":
    case "queued":
    case "sent":
      content = (
        <>
          <strong>
            {entry.type === "sent"
              ? entry.route === "separate"
                ? "Sent to separate task"
                : entry.route === "repair"
                  ? "Repair sent to agent"
                  : "Sent to agent"
              : entry.type === "queued"
                ? "Queued"
                : "Added to draft"}
          </strong>
          <pre>{entry.text}</pre>
        </>
      );
      break;
    case "more":
      content = (
        <p>
          {entry.similarTo ? `More like · ${entry.similarTo.title}` : "Requested more suggestions"}
        </p>
      );
      break;
    case "larger":
      content = <p>Asked for broader cleanup scope</p>;
      break;
    case "smaller":
      content = <p>Asked for a smaller step</p>;
      break;
    case "playtest":
      content = (
        <p>
          {entry.result === "works"
            ? "Observation: works"
            : entry.result === "still-broken"
              ? "Observation: still broken"
              : "Observation: inconclusive"}{" "}
          · {entry.step.outcome}
        </p>
      );
      break;
    case "saved-step":
      content = (
        <p>
          {entry.action === "playtest" ? "Saved playtest" : "Saved step"} · {entry.step.outcome}
        </p>
      );
      break;
    case "dismissed-step":
      content = <p>Removed saved step</p>;
      break;
    case "back":
      content = <p>Returned to suggestions</p>;
      break;
    case "separate-starting":
      content = <p>Separate task requested at {entry.commit.slice(0, 12)}.</p>;
      break;
    case "closed":
      content = <p>Returned to thread</p>;
      break;
    case "draft-cleared":
      content = <p>Cleared draft</p>;
      break;
    case "queue-cancelled":
      content = <p>Removed queued message</p>;
      break;
    case "queue-failed":
      content = <p>Queue failed. The draft was restored.</p>;
      break;
    case "build-failed":
      content = <p>{entry.message}</p>;
      break;
  }
  return <>{content}</>;
}

function RecordedPlan({ result }: { readonly result: CodeSuggestionPlanResult }) {
  if (result.state === "question") {
    return (
      <>
        <strong>{result.question}</strong>
        <ol>
          {result.options.map((option) => (
            <li key={option}>{option}</li>
          ))}
        </ol>
      </>
    );
  }
  if (result.state === "ready") {
    return (
      <>
        <strong>Ready to build</strong>
        <p>{result.step.outcome}</p>
        <p className="suggestions-pane__plan-text">{result.step.work}</p>
        {result.step.assumption && <p>Assumption · {result.step.assumption}</p>}
        <p className="suggestions-pane__plan-text">Verify · {result.step.verify}</p>
      </>
    );
  }
  return <p>{result.state === "blocked" ? result.prerequisite : result.message}</p>;
}
