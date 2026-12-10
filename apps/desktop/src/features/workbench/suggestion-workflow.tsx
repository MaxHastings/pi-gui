import { useEffect, useRef, useState } from "react";
import type {
  BuildCodeSuggestionRequest,
  CodeSuggestionPlanRequest,
  CodeSuggestionPlanResult,
  SuggestionBuildStep,
  SuggestionChoice,
} from "../../../contracts/code-suggestion";

type Source = Omit<CodeSuggestionPlanRequest["source"], "workspaceId">;
type PlanRequest = Omit<CodeSuggestionPlanRequest, "source" | "sessionId"> & {
  readonly source: Source;
};
type BuildRequest = Omit<BuildCodeSuggestionRequest, "source" | "sessionId"> & {
  readonly source: Source;
};

export interface SuggestionActions {
  readonly plan: (request: PlanRequest) => Promise<CodeSuggestionPlanResult>;
  readonly build: (request: BuildRequest) => Promise<string | null>;
}

export function SuggestionWorkflow({
  source,
  suggestion,
  actions,
  onBack,
}: {
  readonly source: Source;
  readonly suggestion: CodeSuggestionPlanRequest["suggestion"];
  readonly actions: SuggestionActions;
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
    actions
      .plan({ source, suggestion, choices: nextChoices })
      .then(finish, () =>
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
    actions
      .build({ source, suggestion, choices, step })
      .then(finish, () =>
        finish("Couldn’t run this step. Check the current thread before retrying."),
      );
  }

  return (
    <section className="file-reference-card__workflow" aria-label="Plan this suggestion">
      <strong>{suggestion.title}</strong>
      {result?.state === "question" ? (
        <>
          <h3 ref={heading} tabIndex={-1}>
            {result.question}
          </h3>
          <div className="file-reference-card__choices">
            {result.options.map((answer) => (
              <button
                key={answer}
                type="button"
                className="file-reference-card__action"
                onClick={() => next([...choices, { question: result.question, answer }])}
              >
                {answer}
              </button>
            ))}
          </div>
        </>
      ) : null}
      {result?.state === "ready" ? (
        <>
          <h3 ref={heading} tabIndex={-1}>
            {result.step.outcome}
          </h3>
          <p>{result.step.work}</p>
          <p>
            <strong>Verify</strong> · {result.step.verify}
          </p>
          <div className="file-reference-card__actions">
            {build !== "finished" ? (
              <button
                type="button"
                className="file-reference-card__action file-reference-card__primary"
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
          <button
            type="button"
            className="file-reference-card__action"
            onClick={() => next(choices)}
          >
            Retry
          </button>
        </>
      ) : null}
      {!result ? <p role="status">Planning the next step…</p> : null}
      <button
        type="button"
        className="file-reference-card__goal"
        disabled={build === "pending"}
        onClick={onBack}
      >
        Back to suggestions
      </button>
    </section>
  );
}
