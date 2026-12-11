import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type {
  BuildCodeSuggestionRequest,
  CodeSuggestionPlanRequest,
  CodeSuggestionPlanResult,
  SuggestionBuildStep,
  SuggestionChoice,
} from "../../../contracts/code-suggestion";
import type { PlaytestResult, SavedSuggestionStep } from "../../../contracts/suggestion-history";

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

export function suggestionPreview(text: string, limit = 180): string {
  const compact = text.replace(/\s+/g, " ").trim();
  if (compact.length <= limit) return compact;
  const fragment = compact.slice(0, limit);
  const boundary = fragment.lastIndexOf(" ");
  return `${boundary > limit / 2 ? fragment.slice(0, boundary) : fragment}…`;
}

export function SuggestionDetails({
  label,
  text,
}: {
  readonly label: string;
  readonly text: string;
}) {
  return (
    <details className="suggestions-pane__disclosure suggestions-pane__details">
      <summary>{label}</summary>
      <p className="suggestions-pane__plan-text">{text}</p>
    </details>
  );
}

function PlanDetails({ step }: { readonly step: SuggestionBuildStep }) {
  const text = (
    <>
      <p className="suggestions-pane__plan-text">{step.work}</p>
      <p className="suggestions-pane__plan-text">
        <strong>Verify</strong> · {step.verify}
      </p>
    </>
  );
  return step.work.length + step.verify.length > 360 ? (
    <details className="suggestions-pane__disclosure suggestions-pane__details">
      <summary>Scope and verification</summary>
      {text}
    </details>
  ) : (
    text
  );
}

type PlanRequest = Omit<CodeSuggestionPlanRequest, "source" | "sessionId">;
type BuildRequest = Omit<BuildCodeSuggestionRequest, "source" | "sessionId">;
type Question = Extract<CodeSuggestionPlanResult, { state: "question" }>;
type Decision = SuggestionChoice & { readonly options: readonly string[] };
type ReadyPlan = Extract<CodeSuggestionPlanResult, { state: "ready" }>;
interface ScopeRevision {
  readonly direction: "smaller" | "larger";
  readonly previous: ReadyPlan;
  readonly decisions: readonly Decision[];
}

export interface PlanProgress {
  readonly stepId: string;
  readonly decisions: readonly Decision[];
  readonly result?: CodeSuggestionPlanResult;
  readonly scopeRevision?: ScopeRevision;
}

function scopeRequest(revision: ScopeRevision | undefined) {
  if (!revision) return {};
  return revision.direction === "larger"
    ? { largerThan: revision.previous.step }
    : { smallerThan: revision.previous.step };
}

function selectedChoices(decisions: readonly Decision[]): SuggestionChoice[] {
  return decisions.map(({ question, answer }) => ({ question, answer }));
}

export function SuggestionWorkflow({
  suggestion,
  initialPlan,
  savedStep,
  savedPlaytest,
  progress,
  onProgress,
  onSaveStep,
  onPlaytest,
  onPlanBuild,
  running,
  actionLabel = "Build this step",
  plan,
  run,
  onAddToDraft,
  onAnswer,
  onMoreLike,
  onMakeSmaller,
  onExpandScope,
  onBuildStarted,
  onBack,
}: {
  readonly suggestion: CodeSuggestionPlanRequest["suggestion"];
  readonly initialPlan?: CodeSuggestionPlanResult;
  readonly savedStep?: SavedSuggestionStep;
  readonly savedPlaytest?: PlaytestResult;
  readonly progress?: PlanProgress;
  readonly onProgress: (progress: PlanProgress) => void;
  readonly onSaveStep: (
    input: Omit<SavedSuggestionStep, "type" | "source" | "suggestion">,
  ) => Promise<void>;
  readonly onPlaytest: (result: PlaytestResult) => Promise<void>;
  readonly onPlanBuild: (id: string) => void;
  readonly running: boolean;
  readonly actionLabel?: string;
  readonly plan: (request: PlanRequest) => Promise<CodeSuggestionPlanResult>;
  readonly run: (request: BuildRequest, separate?: boolean) => Promise<string | null>;
  readonly onAddToDraft?: (
    choices: readonly SuggestionChoice[],
    result: CodeSuggestionPlanResult | undefined,
    stepId: string,
  ) => void;
  readonly onAnswer: (choice: SuggestionChoice, previousAnswer?: string) => void;
  readonly onMoreLike?: (discardStepId?: string) => void;
  readonly onMakeSmaller: () => void;
  readonly onExpandScope?: () => void;
  readonly onBuildStarted: (stepId: string) => void;
  readonly onBack: () => void;
}) {
  const [decisions, setDecisions] = useState<readonly Decision[]>(progress?.decisions ?? []);
  const [editIndex, setEditIndex] = useState<number>();
  const [customAnswer, setCustomAnswer] = useState("");
  const editing = editIndex === undefined ? undefined : decisions[editIndex];
  const [result, setResult] = useState<CodeSuggestionPlanResult | undefined>(
    savedStep || savedPlaytest
      ? { state: "ready", step: (savedStep ?? savedPlaytest)!.step }
      : progress
        ? progress.result
        : initialPlan,
  );
  const [stepId] = useState(
    () => savedStep?.id ?? savedPlaytest?.id ?? progress?.stepId ?? crypto.randomUUID(),
  );
  const [failedPlaytest, setFailedPlaytest] = useState(Boolean(savedPlaytest));
  const [playtestPassed, setPlaytestPassed] = useState(false);
  const [starting, setStarting] = useState(false);
  const [buildError, setBuildError] = useState<string>();
  const [observation, setObservation] = useState<PlaytestResult["result"]>();
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const didStart = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const busy = useRef(false);
  const scopeRevision = useRef(progress?.scopeRevision);

  function remember(nextDecisions: readonly Decision[], nextResult: CodeSuggestionPlanResult) {
    onProgress({
      stepId,
      decisions: nextDecisions,
      result: nextResult,
      scopeRevision: scopeRevision.current,
    });
  }

  function reviseScope(direction: ScopeRevision["direction"], previous: ReadyPlan) {
    if (busy.current) return;
    scopeRevision.current = { direction, previous, decisions };
    if (direction === "larger") onExpandScope?.();
    else onMakeSmaller();
    next(decisions);
  }

  function restoreScope() {
    const revision = scopeRevision.current;
    if (!revision || busy.current) return;
    scopeRevision.current = undefined;
    setDecisions(revision.decisions);
    setBuildError(undefined);
    setResult(revision.previous);
    remember(revision.decisions, revision.previous);
  }

  function next(nextDecisions: readonly Decision[]) {
    if (busy.current) return;
    busy.current = true;
    setDecisions(nextDecisions);
    setEditIndex(undefined);
    setBuildError(undefined);
    setResult(undefined);
    onProgress({ stepId, decisions: nextDecisions, scopeRevision: scopeRevision.current });
    const finish = (nextResult: CodeSuggestionPlanResult) => {
      busy.current = false;
      if (!active.current) return;
      remember(nextDecisions, nextResult);
      setResult(nextResult);
    };
    plan({
      suggestion,
      choices: selectedChoices(nextDecisions),
      ...scopeRequest(scopeRevision.current),
    }).then(finish, () =>
      finish({ state: "unavailable", message: "Couldn’t get the next step. Try again." }),
    );
  }

  useEffect(() => {
    if (didStart.current) return;
    didStart.current = true;
    if (savedPlaytest || savedStep) return;
    if (!result) next(decisions);
    else if (!progress) remember(decisions, result);
  });

  useEffect(() => {
    if (
      editing ||
      result?.state === "question" ||
      result?.state === "ready" ||
      result?.state === "blocked"
    ) {
      const active = document.activeElement;
      if (!active || active === document.body || active.closest(".suggestions-pane")) {
        heading.current?.focus();
      }
    }
  }, [editing, playtestPassed, result]);

  async function act(
    step: SuggestionBuildStep,
    playtest?: PlaytestResult["result"],
    separate = false,
  ) {
    if (busy.current) return;
    busy.current = true;
    setStarting(true);
    setBuildError(undefined);
    try {
      if (playtest) {
        if (playtest === "works" || !failedPlaytest) {
          await onPlaytest({
            type: "playtest",
            id: stepId,
            suggestion,
            step,
            result: playtest,
          });
        }
        if (!active.current) return;
        if (playtest === "works") {
          setPlaytestPassed(true);
          return;
        }
        setFailedPlaytest(true);
        if (running) return;
      }
      const error = await run(
        {
          suggestion,
          choices: savedStep?.choices ?? selectedChoices(decisions),
          step,
          ...(savedStep?.action === "build" ? { savedStepId: stepId } : {}),
          ...(result?.state === "ready" ? { parallelBasis: result.parallelBasis } : {}),
          ...(playtest === "still-broken" ? { repairPlaytestId: stepId } : {}),
        },
        separate,
      );
      if (!active.current) return;
      if (error === null) {
        if (!separate) onBuildStarted(stepId);
      } else setBuildError(error);
    } finally {
      busy.current = false;
      if (active.current) setStarting(false);
    }
  }

  async function save(step: SuggestionBuildStep) {
    if (busy.current) return;
    busy.current = true;
    setStarting(true);
    setBuildError(undefined);
    try {
      await onSaveStep({ id: stepId, action: "build", step, choices: selectedChoices(decisions) });
      if (active.current) onBack();
    } finally {
      busy.current = false;
      if (active.current) setStarting(false);
    }
  }

  async function recordObservation(step: SuggestionBuildStep, result: PlaytestResult["result"]) {
    await onPlaytest({ type: "playtest", id: stepId, suggestion, step, result });
    if (active.current) setObservation(result);
  }

  function showActionError(error: unknown) {
    if (!active.current) return;
    setBuildError(
      error instanceof Error
        ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, "")
        : "Couldn’t complete the action. Try again.",
    );
  }

  const saveForLater = running;
  const question = editing ?? (result?.state === "question" ? result : undefined);
  const canShrink = result?.state === "ready" && !savedStep;
  const canExpand = canShrink && Boolean(onExpandScope);
  const canRestoreScope = Boolean(result && scopeRevision.current?.direction === "larger");
  const discuss = !savedStep ? onAddToDraft : undefined;
  const readyCleanup = result?.state === "ready" && Boolean(onExpandScope);
  const showMoreOptions = Boolean(canShrink || onMoreLike || (!readyCleanup && discuss));

  function answer(current: Pick<Question, "question" | "options">, selected: string) {
    if (busy.current) return;
    const { question, options } = current;
    onAnswer(
      { question, answer: selected },
      editIndex === undefined ? undefined : decisions[editIndex]?.answer,
    );
    setCustomAnswer("");
    next([
      ...decisions.slice(0, editIndex ?? decisions.length),
      { question, options, answer: selected },
    ]);
  }

  return (
    <section
      className="suggestions-pane__workflow"
      aria-label="Plan this suggestion"
      onKeyDown={(event) => {
        if (!question) return;
        if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
          return;
        const index = numberedChoice(event, question.options.length);
        const selected = index === undefined ? undefined : question.options[index];
        if (selected) answer(question, selected);
      }}
    >
      <p className="suggestions-pane__idea-title">{suggestionPreview(suggestion.title, 140)}</p>
      {suggestion.title.length > 140 && (
        <SuggestionDetails label="Full suggestion title" text={suggestion.title} />
      )}
      {playtestPassed && result?.state === "ready" ? (
        <>
          <h2 ref={heading} tabIndex={-1}>
            Playtest passed
          </h2>
          <p>{result.step.outcome}</p>
          <div className="suggestions-pane__actions">
            <button
              type="button"
              className="button button--primary"
              onClick={() => onPlanBuild(stepId)}
            >
              Plan a build for this idea
            </button>
          </div>
        </>
      ) : null}
      {question ? (
        <>
          <h2 ref={heading} tabIndex={-1}>
            {suggestionPreview(question.question, 240)}
          </h2>
          {question.question.length > 240 && (
            <SuggestionDetails label="Full question" text={question.question} />
          )}
          <p className="suggestions-pane__hint">Choose an answer to continue.</p>
          <div className="suggestions-pane__choices">
            {question.options.map((option, index) => (
              <div key={option} className="suggestions-pane__card">
                <button
                  type="button"
                  className="suggestions-pane__choice"
                  aria-keyshortcuts={String(index + 1)}
                  aria-label={option}
                  aria-description={index === 0 ? "Recommended" : undefined}
                  onClick={() => answer(question, option)}
                >
                  <kbd aria-hidden="true">{index + 1}</kbd>
                  <span className="suggestions-pane__idea">
                    {index === 0 && (
                      <span className="suggestions-pane__recommended">Recommended</span>
                    )}
                    <span>{suggestionPreview(option)}</span>
                  </span>
                </button>
                {option.length > 180 && (
                  <SuggestionDetails label={`Details for option ${index + 1}`} text={option} />
                )}
              </div>
            ))}
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (customAnswer.trim()) answer(question, customAnswer.trim());
            }}
          >
            <label>
              Your answer
              <input
                value={customAnswer}
                onChange={(event) => setCustomAnswer(event.target.value)}
              />
            </label>
            <button
              type="submit"
              className="button button--secondary"
              disabled={!customAnswer.trim()}
            >
              Continue
            </button>
          </form>
        </>
      ) : null}
      {!question && !playtestPassed && result?.state === "ready" ? (
        <>
          <h2 ref={heading} tabIndex={-1}>
            {suggestionPreview(result.step.outcome, 240)}
          </h2>
          {result.step.outcome.length > 240 && (
            <SuggestionDetails label="Full outcome" text={result.step.outcome} />
          )}
          {result.step.assumption &&
            (result.step.assumption.length > 180 ? (
              <SuggestionDetails label="Assumption" text={result.step.assumption} />
            ) : (
              <p>
                <strong>Assumption</strong> · {result.step.assumption}
              </p>
            ))}
          <PlanDetails step={result.step} />
          <details className="suggestions-pane__disclosure">
            <summary>Record an observation</summary>
            <p>Record what you observed for this outcome.</p>
            <div className="suggestions-pane__actions">
              {(
                [
                  ["works", "Works"],
                  ["still-broken", "Still broken"],
                  ["inconclusive", "Inconclusive"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className="button button--secondary"
                  onClick={() => {
                    recordObservation(result.step, value).catch(showActionError);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            {observation && (
              <p role="status">
                Observation saved: {observation === "still-broken" ? "still broken" : observation}.
              </p>
            )}
          </details>
          {result.parallelBasis && (
            <p className="suggestions-pane__hint">
              Separate work starts at commit {result.parallelBasis.commit.slice(0, 12)}. Uncommitted
              changes are not included.
            </p>
          )}
          {!running ? (
            <p className="suggestions-pane__hint">Starts with fresh context in this checkout.</p>
          ) : null}
          <div className="suggestions-pane__actions">
            <button
              type="button"
              className="button button--primary"
              disabled={starting || (Boolean(savedStep?.action === "build") && running)}
              onClick={() => {
                if (saveForLater) save(result.step).catch(showActionError);
                else act(result.step).catch(showActionError);
              }}
            >
              {starting
                ? "Starting…"
                : saveForLater
                  ? savedStep
                    ? "Waiting for current run"
                    : "Save for later"
                  : actionLabel}
            </button>
            {result.parallelBasis && !savedStep && !savedPlaytest && (
              <button
                type="button"
                className="button button--secondary"
                disabled={starting}
                onClick={() => {
                  act(result.step, undefined, true).catch(showActionError);
                }}
              >
                Start in separate worktree
              </button>
            )}
            {canExpand && (
              <button
                type="button"
                className="button button--secondary"
                disabled={starting}
                onClick={() => reviseScope("larger", result)}
              >
                Expand scope
              </button>
            )}
            {readyCleanup && discuss && (
              <button
                type="button"
                className="button button--secondary"
                disabled={starting}
                onClick={() => discuss(selectedChoices(decisions), result, stepId)}
              >
                Discuss
              </button>
            )}
          </div>
          {failedPlaytest && running ? (
            <p role="status">Failure saved. You can start the repair when the current run ends.</p>
          ) : null}
          {buildError ? <p role="alert">{buildError}</p> : null}
          {buildError && result.parallelBasis ? (
            <button
              type="button"
              className="button button--secondary"
              onClick={() => next(decisions)}
            >
              Refresh plan
            </button>
          ) : null}
        </>
      ) : null}
      {!question && result?.state === "blocked" ? (
        <>
          <h2 ref={heading} tabIndex={-1}>
            This step needs a prerequisite
          </h2>
          <p>{suggestionPreview(result.prerequisite, 240)}</p>
          {result.prerequisite.length > 240 && (
            <SuggestionDetails label="Prerequisite details" text={result.prerequisite} />
          )}
        </>
      ) : null}
      {!question && result?.state === "unavailable" ? (
        <>
          <p role="alert">{result.message}</p>
          <div className="suggestions-pane__actions">
            <button
              type="button"
              className="button button--secondary"
              onClick={() => next(decisions)}
            >
              Retry
            </button>
          </div>
        </>
      ) : null}
      {!result ? (
        <>
          <div className="suggestions-pane__planning" role="status">
            <span className="suggestions-pane__planning-spinner" aria-hidden="true" />
            <h2>
              {scopeRevision.current?.direction === "larger"
                ? "Planning a broader cleanup…"
                : "Planning the next step…"}
            </h2>
          </div>
          <p>{suggestionPreview(suggestion.description)}</p>
          {suggestion.description.length > 180 && (
            <SuggestionDetails label="Suggestion details" text={suggestion.description} />
          )}
        </>
      ) : null}
      {savedStep?.choices.length ? (
        <details className="suggestions-pane__decisions">
          <summary>Your choices ({savedStep.choices.length})</summary>
          <ol>
            {savedStep.choices.map(({ question, answer }) => (
              <li key={question}>
                <div>
                  <p>{question}</p>
                  <strong>{answer}</strong>
                </div>
              </li>
            ))}
          </ol>
        </details>
      ) : null}
      {decisions.length > 0 ? (
        <details className="suggestions-pane__decisions" open={!question || undefined}>
          <summary>Your choices ({decisions.length})</summary>
          <ol>
            {decisions.map((decision, index) => (
              <li key={decision.question}>
                <div>
                  <p>{decision.question}</p>
                  <strong>{decision.answer}</strong>
                </div>
                <button
                  type="button"
                  className="button button--secondary"
                  aria-label={`Change answer ${index + 1}`}
                  disabled={!result || starting}
                  onClick={() => setEditIndex(index)}
                >
                  Change
                </button>
              </li>
            ))}
          </ol>
        </details>
      ) : null}
      {(editing || canRestoreScope || showMoreOptions) && (
        <footer className="suggestions-pane__actions">
          {editing ? (
            <button
              type="button"
              className="button button--secondary"
              onClick={() => setEditIndex(undefined)}
            >
              Cancel edit
            </button>
          ) : (
            <>
              {canRestoreScope && (
                <button
                  type="button"
                  className="button button--secondary"
                  disabled={starting}
                  onClick={restoreScope}
                >
                  Use previous plan
                </button>
              )}
              {showMoreOptions && (
                <details className="suggestions-pane__context">
                  <summary>More options</summary>
                  <div className="suggestions-pane__actions">
                    {canShrink && (
                      <button
                        type="button"
                        className="button button--secondary"
                        disabled={starting}
                        onClick={() => reviseScope("smaller", result)}
                      >
                        Make it smaller
                      </button>
                    )}
                    {onMoreLike && (
                      <button
                        type="button"
                        className="button button--secondary"
                        disabled={starting}
                        onClick={() =>
                          onMoreLike(
                            result === initialPlan && !decisions.length ? stepId : undefined,
                          )
                        }
                      >
                        More like this
                      </button>
                    )}
                    {discuss && !readyCleanup && (
                      <button
                        type="button"
                        className="button button--secondary"
                        disabled={starting}
                        onClick={() => discuss(selectedChoices(decisions), result, stepId)}
                      >
                        Discuss this idea in chat
                      </button>
                    )}
                  </div>
                </details>
              )}
            </>
          )}
        </footer>
      )}
    </section>
  );
}
