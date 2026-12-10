import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type {
  BuildCodeSuggestionRequest,
  CodeSuggestionPlanRequest,
  CodeSuggestionPlanResult,
  SuggestionBuildStep,
  SuggestionChoice,
} from "../../../contracts/code-suggestion";

export function numberedChoice(event: KeyboardEvent, count: number): number | undefined {
  if (
    event.defaultPrevented ||
    event.repeat ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  ) {
    return undefined;
  }
  const index = ["1", "2", "3"].indexOf(event.key);
  if (index < 0 || index >= count) return undefined;
  event.preventDefault();
  return index;
}

type PlanRequest = Omit<CodeSuggestionPlanRequest, "source" | "sessionId">;
type BuildRequest = Omit<BuildCodeSuggestionRequest, "source" | "sessionId">;

export function SuggestionWorkflow({
  suggestion,
  plan,
  run,
  onAddToDraft,
  onBack,
}: {
  readonly suggestion: CodeSuggestionPlanRequest["suggestion"];
  readonly plan: (request: PlanRequest) => Promise<CodeSuggestionPlanResult>;
  readonly run: (request: BuildRequest) => Promise<string | null>;
  readonly onAddToDraft: () => void;
  readonly onBack: () => void;
}) {
  const [choices, setChoices] = useState<readonly SuggestionChoice[]>([]);
  const [result, setResult] = useState<CodeSuggestionPlanResult>();
  const [build, setBuild] = useState<"pending" | "finished" | string>();
  const didStart = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const busy = useRef(false);

  function next(nextChoices: readonly SuggestionChoice[]) {
    if (busy.current) return;
    busy.current = true;
    setChoices(nextChoices);
    setResult(undefined);
    const finish = (nextResult: CodeSuggestionPlanResult) => {
      busy.current = false;
      setResult(nextResult);
    };
    plan({ suggestion, choices: nextChoices }).then(finish, () =>
      finish({ state: "unavailable", message: "Couldn’t get the next step. Try again." }),
    );
  }

  useEffect(() => {
    if (didStart.current) return;
    didStart.current = true;
    next([]);
  });

  useEffect(() => {
    if (result?.state === "question" || result?.state === "ready") heading.current?.focus();
  }, [result]);

  function buildStep(step: SuggestionBuildStep) {
    if (busy.current || build === "finished") return;
    busy.current = true;
    setBuild("pending");
    const finish = (error: string | null) => {
      busy.current = false;
      setBuild(error ?? "finished");
    };
    run({ suggestion, choices, step }).then(finish, () =>
      finish("Couldn’t run this step. Check the current thread before retrying."),
    );
  }

  function answer(question: string, selected: string) {
    next([...choices, { question, answer: selected }]);
  }

  return (
    <section
      className="suggestions-pane__workflow"
      aria-label="Plan this suggestion"
      onKeyDown={(event) => {
        if (result?.state !== "question") return;
        const index = numberedChoice(event, result.options.length);
        const selected = index === undefined ? undefined : result.options[index];
        if (selected) answer(result.question, selected);
      }}
    >
      <p className="suggestions-pane__idea-title">{suggestion.title}</p>
      {result?.state === "question" ? (
        <>
          <h2 ref={heading} tabIndex={-1}>
            {result.question}
          </h2>
          <p className="suggestions-pane__hint">Choose an answer to continue.</p>
          <div className="suggestions-pane__choices">
            {result.options.map((option, index) => (
              <button
                key={option}
                type="button"
                className="suggestions-pane__choice"
                aria-keyshortcuts={String(index + 1)}
                onClick={() => answer(result.question, option)}
              >
                <kbd aria-hidden="true">{index + 1}</kbd>
                <span>{option}</span>
              </button>
            ))}
          </div>
        </>
      ) : null}
      {result?.state === "ready" ? (
        <>
          <h2 ref={heading} tabIndex={-1}>
            {result.step.outcome}
          </h2>
          <p>{result.step.work}</p>
          <p>
            <strong>Verify</strong> · {result.step.verify}
          </p>
          <div className="suggestions-pane__actions">
            {build !== "finished" ? (
              <button
                type="button"
                className="button button--primary"
                disabled={build === "pending"}
                onClick={() => buildStep(result.step)}
              >
                {build === "pending" ? "Building in this thread…" : "Build this step"}
              </button>
            ) : null}
          </div>
          {build === "finished" ? (
            <p role="status">Run finished. See this thread for the result.</p>
          ) : null}
          {build && build !== "pending" && build !== "finished" ? (
            <p role="alert">{build}</p>
          ) : null}
        </>
      ) : null}
      {result?.state === "unavailable" ? (
        <>
          <p role="alert">{result.message}</p>
          <button type="button" className="button button--secondary" onClick={() => next(choices)}>
            Retry
          </button>
        </>
      ) : null}
      {!result ? <p role="status">Planning the next step…</p> : null}
      <footer className="suggestions-pane__actions">
        <button
          type="button"
          className="button button--secondary"
          disabled={!result || build === "pending"}
          onClick={onBack}
        >
          Back to suggestions
        </button>
        {build !== "finished" ? (
          <button
            type="button"
            className="button button--secondary"
            disabled={build === "pending"}
            onClick={onAddToDraft}
          >
            Add to draft
          </button>
        ) : null}
      </footer>
    </section>
  );
}
