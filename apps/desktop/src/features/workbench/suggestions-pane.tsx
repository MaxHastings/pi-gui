import { CloseIcon } from "../../ui/icons";
import {
  latestPlaytestResults,
  resumablePassedPlaytest,
  savedSuggestionSteps,
  type PlaytestResult,
  type SavedSuggestionStep,
  type SuggestionInteraction,
} from "../../../contracts/suggestion-history";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  formatSuggestionStep,
  isMessageSuggestionSource,
  isProjectSuggestionSource,
  SUGGESTION_DRAFT_INTRO,
  type CodeSuggestion,
  type CodeSuggestionRequest,
  type CodeSuggestionResult,
  type ProjectSuggestionSource,
  type SuggestionSource,
} from "../../../contracts/code-suggestion";
import type { SessionRef } from "@pi-gui/session-driver/types";
import type { WorkspaceSessionTarget } from "../../../contracts/desktop-state";
import type { TranscriptMessage } from "../../../contracts/timeline-types";
import { SuggestionHistoryPane } from "./suggestion-history-pane";
import type { PiDesktopApi } from "../../../contracts/ipc";
import { numberedChoice, SuggestionWorkflow } from "./suggestion-workflow";

const availabilityLabels = {
  "try-now": "Try now",
  parallel: "Can start now",
  after: "After this run",
} as const;

interface SuggestionBatch {
  readonly result: CodeSuggestionResult;
  readonly running: boolean;
}

export function useSuggestionsPane(
  threadKey: string,
  setDraft: Dispatch<SetStateAction<string>>,
  focusComposer: () => void,
  draft: {
    readonly api?: PiDesktopApi;
    readonly target: SessionRef | null;
    readonly editingQueuedMessageId?: string;
    readonly readText: () => string;
    readonly running: boolean;
    readonly prefetchAfter?: readonly TranscriptMessage[];
  },
) {
  const [entry, setEntry] = useState<
    | {
        readonly kind: "suggestion";
        readonly runId: string;
        readonly threadKey: string;
        readonly source: SuggestionSource;
      }
    | { readonly kind: "history"; readonly threadKey: string }
  >();
  useEffect(() => setEntry(undefined), [threadKey]);
  const latestReplyId = draft.prefetchAfter
    ?.filter((item) => item.kind === "message" && item.role === "assistant" && item.text.trim())
    .at(-1)?.id;
  const lastPrefetch = useRef("");
  const sessionId = draft.target?.sessionId;
  const api = draft.api;
  useEffect(() => {
    if (!threadKey || !api || !sessionId || !latestReplyId || entry) return;
    const key = `${threadKey}/${latestReplyId}`;
    if (lastPrefetch.current === key) return;
    const timer = window.setTimeout(() => {
      lastPrefetch.current = key;
      api
        .getCodeSuggestion({
          source: { kind: "project", intent: "next-step" },
          sessionId,
          runId: crypto.randomUUID(),
          prefetch: true,
        })
        .catch(() => {});
    }, 250);
    return () => window.clearTimeout(timer);
  }, [api, entry, latestReplyId, sessionId, threadKey]);

  function close() {
    setEntry(undefined);
    focusComposer();
  }

  const open = useCallback(
    (source: SuggestionSource) => {
      setEntry({ kind: "suggestion", runId: crypto.randomUUID(), threadKey, source });
    },
    [threadKey],
  );

  return {
    entry: entry?.threadKey === threadKey ? entry : undefined,
    running: draft.running,
    open,
    openNextStep: () => open({ kind: "project", intent: "next-step" }),
    openHistory: () => setEntry({ kind: "history", threadKey }),
    close,
    updateDraft: (next: SetStateAction<string>) => {
      const previous = draft.readText();
      const text = typeof next === "function" ? next(previous) : next;
      if (
        previous.trim() &&
        !text.trim() &&
        draft.api &&
        draft.target &&
        !draft.editingQueuedMessageId
      ) {
        void draft.api.clearSuggestionDraft(draft.target).catch((error: unknown) => {
          console.warn("[suggestion history] Could not clear draft links", error);
        });
      }
      setDraft(text);
    },
    addToDraft: (text: string) => {
      setDraft((draft) => (draft.trim() ? `${draft}\n\n${text}` : text));
      close();
    },
  };
}

export function SuggestionSurface({
  api,
  sessionId,
  state,
  onOpenSource,
  onOpenThread,
}: {
  readonly api: PiDesktopApi;
  readonly sessionId: string;
  readonly state: ReturnType<typeof useSuggestionsPane>;
  readonly onOpenSource: (source: CodeSuggestionRequest) => Promise<void>;
  readonly onOpenThread: (target: WorkspaceSessionTarget) => void;
}) {
  const { entry, close, addToDraft } = state;
  if (!entry) return null;
  if (entry.kind === "history") {
    return <SuggestionHistoryPane key={entry.threadKey} api={api} onBack={close} />;
  }
  return (
    <SuggestionsPane
      key={entry.runId}
      runId={entry.runId}
      source={entry.source}
      api={api}
      sessionId={sessionId}
      running={state.running}
      onClose={close}
      onAddToDraft={addToDraft}
      onOpenSource={onOpenSource}
      onOpenThread={onOpenThread}
      onProjectIntent={(intent) => state.open({ kind: "project", intent })}
    />
  );
}

export function SuggestionsPane({
  api,
  sessionId,
  runId,
  source,
  running,
  onClose,
  onAddToDraft,
  onOpenSource,
  onOpenThread,
  onProjectIntent,
}: {
  readonly api: PiDesktopApi;
  readonly sessionId: string;
  readonly runId: string;
  readonly source: SuggestionSource;
  readonly running: boolean;
  readonly onClose: () => void;
  readonly onAddToDraft: (text: string) => void;
  readonly onOpenSource: (source: CodeSuggestionRequest) => Promise<void>;
  readonly onOpenThread: (target: WorkspaceSessionTarget) => void;
  readonly onProjectIntent: (intent: ProjectSuggestionSource["intent"]) => void;
}) {
  const [batch, setBatch] = useState<SuggestionBatch>();
  const result = batch?.result;
  const [similarTo, setSimilarTo] = useState<CodeSuggestion>();
  const [previousSets, setPreviousSets] = useState<
    readonly {
      batch: SuggestionBatch;
      similarTo?: CodeSuggestion;
    }[]
  >([]);
  const [selected, setSelected] = useState<CodeSuggestion>();
  const [savedPlaytest, setSavedPlaytest] = useState<PlaytestResult>();
  const [passedPlaytest, setPassedPlaytest] = useState<PlaytestResult>();
  const [continuePlaytestId, setContinuePlaytestId] = useState<string>();
  const [failedPlaytests, setFailedPlaytests] = useState<readonly PlaytestResult[]>([]);
  const [savedStep, setSavedStep] = useState<SavedSuggestionStep>();
  const [savedSteps, setSavedSteps] = useState<readonly SavedSuggestionStep[]>([]);
  const [separateThread, setSeparateThread] = useState<WorkspaceSessionTarget>();
  const [sourceError, setSourceError] = useState(false);
  const [savedStepError, setSavedStepError] = useState(false);
  const started = useRef(false);
  const requestVersion = useRef(0);
  const warmedSet = useRef<CodeSuggestionResult | undefined>(undefined);
  const seen = useRef<readonly CodeSuggestion[]>([]);
  const pane = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  function track(event: SuggestionInteraction) {
    void api.recordSuggestionInteraction({ runId, sessionId, event }).catch((error: unknown) => {
      console.warn("[suggestion history] Could not record interaction", error);
    });
  }

  function pick(idea: CodeSuggestion) {
    track({ type: "picked", suggestion: idea });
    setSelected(idea);
  }

  function planPlaytestIdea(idea: CodeSuggestion, id: string) {
    setSavedStep(undefined);
    setSavedPlaytest(undefined);
    setContinuePlaytestId(id);
    pick({ title: idea.title, description: idea.description });
  }

  function close() {
    track({ type: "closed" });
    onClose();
  }

  function changeIntent(intent: ProjectSuggestionSource["intent"]) {
    track({ type: "closed" });
    onProjectIntent(intent);
  }

  function load(preference?: CodeSuggestion) {
    const version = ++requestVersion.current;
    setBatch(undefined);
    const finish = (result: CodeSuggestionResult) => {
      if (requestVersion.current === version) setBatch({ result, running });
    };
    api
      .getCodeSuggestion({
        source,
        sessionId,
        runId,
        previous: seen.current,
        similarTo: preference,
      })
      .then(finish, () =>
        finish({ state: "unavailable", message: "Couldn’t get suggestions. Try again." }),
      );
  }

  function getMore(preference?: CodeSuggestion) {
    if (!batch) return;
    track({ type: "more", similarTo: preference });
    setPreviousSets([...previousSets, { batch, similarTo }]);
    if (batch.result.state === "suggestion") {
      seen.current = [...seen.current, ...batch.result.suggestions].slice(-12);
    }
    setSimilarTo(preference);
    load(preference);
  }

  function previousSet() {
    const previous = previousSets.at(-1);
    if (!previous) return;
    requestVersion.current += 1;
    track({ type: "back" });
    setPreviousSets(previousSets.slice(0, -1));
    setSimilarTo(previous.similarTo);
    setBatch(previous.batch);
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    load();
  });

  useEffect(() => {
    if (result?.state !== "suggestion" || warmedSet.current === result) return;
    warmedSet.current = result;
    for (const suggestion of result.suggestions) {
      api
        .planCodeSuggestion({ source, sessionId, runId, suggestion, choices: [], prefetch: true })
        .catch(() => {});
    }
  }, [api, result, runId, sessionId, source]);
  useEffect(() => {
    const active = document.activeElement;
    if (
      !selected &&
      (!result || !active || active === document.body || pane.current?.contains(active))
    ) {
      heading.current?.focus();
    }
  }, [selected, result]);

  const ideas =
    result?.state === "suggestion"
      ? result.suggestions.filter(
          (idea) =>
            idea.title !== passedPlaytest?.suggestion.title &&
            !savedSteps.some(({ suggestion }) => suggestion.title === idea.title),
        )
      : [];
  const fromMessage = isMessageSuggestionSource(source);
  const fromProject = isProjectSuggestionSource(source);
  useEffect(() => {
    if (!fromProject) return;
    let active = true;
    api.suggestionHistory().then(
      (entries) => {
        if (!active) return;
        setFailedPlaytests(
          latestPlaytestResults(entries).filter(({ result }) => result === "still-broken"),
        );
        setSavedSteps(savedSuggestionSteps(entries));
        setPassedPlaytest(resumablePassedPlaytest(entries));
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [api, fromProject, sessionId]);
  const investigating = fromProject && source.intent === "investigate";
  const actionSource = savedStep?.source ?? source;
  const continuing = fromProject && source.intent === "continue";
  const pivoting = fromProject && source.intent === "pivot";
  const context = result?.context;
  const ownMessage = context && "passage" in context && context.role === "user";
  const messageLabel = ownMessage ? "Your message" : "Agent reply";

  async function dismissStep(id: string) {
    setSavedStepError(false);
    try {
      await api.recordSuggestionInteraction({
        runId,
        sessionId,
        event: { type: "dismissed-step", id },
      });
      setSavedSteps((steps) => steps.filter((step) => step.id !== id));
      setPassedPlaytest((result) => (result?.id === id ? undefined : result));
    } catch {
      setSavedStepError(true);
    }
  }

  return (
    <section
      className="suggestions-pane"
      aria-label="Suggestions"
      ref={pane}
      onKeyDown={(event) => {
        if (event.defaultPrevented) return;
        if (event.key === "Escape") {
          event.preventDefault();
          close();
        } else if (!selected) {
          const index = numberedChoice(event, ideas.length);
          if (index !== undefined) pick(ideas[index]!);
        }
      }}
    >
      <div className="suggestions-pane__content">
        <header className="suggestions-pane__header">
          <button
            type="button"
            className="icon-button"
            aria-label="Close suggestions"
            title="Close suggestions"
            onClick={close}
          >
            <CloseIcon />
          </button>
          {fromProject ? (
            !selected && (
              <button
                type="button"
                className="button button--secondary"
                disabled={!result}
                onClick={() => {
                  changeIntent(investigating ? "next-step" : "investigate");
                }}
              >
                {investigating ? "Explore next steps" : "Something feels off"}
              </button>
            )
          ) : fromMessage ? (
            <span className="suggestions-pane__source">{messageLabel}</span>
          ) : (
            <button
              type="button"
              className="suggestions-pane__source"
              title={source.path}
              onClick={() => {
                setSourceError(false);
                onOpenSource(source).then(
                  () => {},
                  () => setSourceError(true),
                );
              }}
            >
              {source.path}:{source.line}
            </button>
          )}
        </header>
        {sourceError ? <p role="alert">Couldn’t reopen the source file.</p> : null}
        {savedStepError ? <p role="alert">Couldn’t remove the saved step.</p> : null}
        {separateThread ? (
          <>
            <h1>Separate task started</h1>
            <p>{selected?.title}</p>
            <div className="suggestions-pane__actions">
              <button
                type="button"
                className="button button--primary"
                onClick={() => onOpenThread(separateThread)}
              >
                Open task
              </button>
              <button type="button" className="button button--secondary" onClick={close}>
                Stay here
              </button>
            </div>
          </>
        ) : selected ? (
          <SuggestionWorkflow
            key={continuePlaytestId ?? "suggestion"}
            suggestion={selected}
            savedStep={savedStep}
            savedPlaytest={savedPlaytest}
            onPlanBuild={(id) => planPlaytestIdea(selected, id)}
            onSaveStep={async (step) => {
              const event = {
                ...step,
                type: "saved-step" as const,
                source,
                suggestion: selected,
                continuePlaytestId,
              };
              await api.recordSuggestionInteraction({ runId, sessionId, event });
              setSavedSteps((steps) => [event, ...steps.filter(({ id }) => id !== event.id)]);
            }}
            onPlaytest={async (event) => {
              await api.recordSuggestionInteraction({ runId, sessionId, event });
              if (event.result === "works") setPassedPlaytest(event);
              setSavedSteps((steps) => steps.filter(({ id }) => id !== event.id));
              setFailedPlaytests((results) => {
                const others = results.filter(({ id }) => id !== event.id);
                return event.result === "still-broken" ? [event, ...others] : others;
              });
            }}
            running={running}
            actionLabel={
              !continuePlaytestId &&
              !savedStep?.continuePlaytestId &&
              isProjectSuggestionSource(actionSource) &&
              actionSource.intent === "investigate"
                ? "Investigate this issue"
                : undefined
            }
            plan={(request, prefetch) =>
              api.planCodeSuggestion({
                ...request,
                source,
                sessionId,
                runId,
                prefetch,
                continuePlaytestId,
              })
            }
            run={(request) => {
              const input = {
                ...request,
                source: actionSource,
                sessionId,
                runId,
                continuePlaytestId,
              };
              if (selected.availability !== "parallel") return api.buildCodeSuggestion(input);
              return api.runSuggestionSeparately(input).then((thread) => {
                setSeparateThread(thread);
                return null;
              });
            }}
            onAnswer={(choice, previousAnswer) => {
              track({ type: "answered", choice, previousAnswer });
            }}
            onBack={() => {
              track({ type: "back" });
              setSavedPlaytest(undefined);
              setSavedStep(undefined);
              setContinuePlaytestId(undefined);
              setSelected(undefined);
            }}
            onMakeSmaller={() => track({ type: "smaller" })}
            onBuildStarted={() => {
              if (selected.availability !== "parallel") close();
            }}
            onAddToDraft={(choices, plan) => {
              const origin = fromProject
                ? investigating
                  ? SUGGESTION_DRAFT_INTRO.investigate
                  : SUGGESTION_DRAFT_INTRO.project
                : fromMessage
                  ? `${SUGGESTION_DRAFT_INTRO.message}${ownMessage ? "my earlier message" : "the selected agent reply"}.`
                  : `${SUGGESTION_DRAFT_INTRO.file}${source.path}:${source.line}.`;
              const intro = `${origin}\n\n${selected.title}\n${selected.description}`;
              const passage =
                context && "passage" in context
                  ? [`Reference passage (context only): ${JSON.stringify(context.passage)}`]
                  : [];
              const details = formatSuggestionStep(
                choices,
                plan?.state === "ready" ? plan.step : undefined,
              );
              if (plan?.state === "blocked") details.push(`Prerequisite: ${plan.prerequisite}`);
              const text = [intro, ...passage, ...details].join("\n");
              track({ type: "drafted", text });
              onAddToDraft(text);
            }}
          />
        ) : (
          <>
            <h1 ref={heading} tabIndex={-1}>
              {investigating
                ? "What feels off?"
                : continuing
                  ? "How should we build on this?"
                  : pivoting
                    ? "What else should we work on?"
                    : fromProject
                      ? context && "files" in context && context.inProgressRequest
                        ? "What can you move forward?"
                        : "What should you be able to do next?"
                      : "Suggestions"}
            </h1>
            {passedPlaytest &&
              !savedSteps.some(
                ({ continuePlaytestId }) => continuePlaytestId === passedPlaytest.id,
              ) && (
                <div className="suggestions-pane__card">
                  <button
                    className="suggestions-pane__choice"
                    type="button"
                    onClick={() => planPlaytestIdea(passedPlaytest.suggestion, passedPlaytest.id)}
                  >
                    <span className="suggestions-pane__idea">
                      <span className="suggestions-pane__choice-scope">Plan a build</span>
                      <strong>{passedPlaytest.suggestion.title}</strong>
                      <span>{passedPlaytest.suggestion.description}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="suggestions-pane__refine"
                    onClick={() => {
                      dismissStep(passedPlaytest.id).catch(() => {});
                    }}
                  >
                    Dismiss
                  </button>
                </div>
              )}
            {failedPlaytests.map((playtest) => (
              <div className="suggestions-pane__card" key={playtest.id}>
                <button
                  className="suggestions-pane__choice"
                  type="button"
                  onClick={() => {
                    setSavedPlaytest(playtest);
                    pick(playtest.suggestion);
                  }}
                >
                  <span className="suggestions-pane__idea">
                    <span className="suggestions-pane__choice-scope">Playtest still broken</span>
                    <strong>{playtest.suggestion.title}</strong>
                    <span>{playtest.step.outcome}</span>
                  </span>
                </button>
              </div>
            ))}
            {savedSteps.map((step) => (
              <div className="suggestions-pane__card" key={step.id}>
                <button
                  className="suggestions-pane__choice"
                  type="button"
                  onClick={() => {
                    setSavedStep(step);
                    pick(step.suggestion);
                  }}
                >
                  <span className="suggestions-pane__idea">
                    <span className="suggestions-pane__choice-scope">
                      {step.action === "playtest"
                        ? "Resume playtest"
                        : running
                          ? "Saved for later"
                          : "Ready to start"}
                    </span>
                    <strong>{step.suggestion.title}</strong>
                    <span>{step.step.outcome}</span>
                  </span>
                </button>
                <button
                  type="button"
                  className="suggestions-pane__refine"
                  aria-description={step.suggestion.title}
                  onClick={() => {
                    dismissStep(step.id).catch(() => {});
                  }}
                >
                  Remove saved step
                </button>
              </div>
            ))}
            {fromProject && !investigating ? (
              <div
                className="suggestions-pane__actions suggestions-pane__directions"
                role="group"
                aria-label="Suggestion direction"
              >
                <button
                  type="button"
                  className="button button--secondary"
                  aria-pressed={continuing}
                  disabled={continuing}
                  onClick={() => changeIntent("continue")}
                >
                  Build on recent work
                </button>
                <button
                  type="button"
                  className="button button--secondary"
                  aria-pressed={pivoting}
                  disabled={pivoting}
                  onClick={() => changeIntent("pivot")}
                >
                  Explore other directions
                </button>
              </div>
            ) : null}
            {similarTo ? (
              <p className="suggestions-pane__hint">More like · {similarTo.title}</p>
            ) : null}
            {fromProject && batch && batch.running !== running ? (
              <div className="suggestions-pane__actions">
                <p className="suggestions-pane__hint">
                  {running ? "The agent started working." : "The active run ended."}
                </p>
                <button
                  type="button"
                  className="button button--secondary"
                  onClick={() => load(similarTo)}
                >
                  Refresh suggestions
                </button>
              </div>
            ) : null}
            {!result ? <p role="status">Getting suggestions…</p> : null}
            {result?.state === "none" ? (
              <p role="status">
                {seen.current.length
                  ? "No different suggestions came back."
                  : continuing && context && "files" in context && !context.recentReply
                    ? "There’s no completed reply to continue from yet."
                    : fromProject
                      ? "No next step was supported by the available project context."
                      : fromMessage
                        ? "No suggestion for this passage."
                        : "No suggestion for this code."}
              </p>
            ) : null}
            {result?.state === "unavailable" ? <p role="alert">{result.message}</p> : null}
            {result && result.state !== "suggestion" ? (
              <button
                type="button"
                className="button button--secondary"
                onClick={() => load(similarTo)}
              >
                Retry
              </button>
            ) : null}
            <div className="suggestions-pane__choices" aria-label="Suggested ideas">
              {ideas.map((idea, index) => (
                <div className="suggestions-pane__card" key={idea.title}>
                  <button
                    className="suggestions-pane__choice"
                    type="button"
                    aria-keyshortcuts={String(index + 1)}
                    onClick={() => pick(idea)}
                  >
                    <kbd aria-hidden="true">{index + 1}</kbd>
                    <span className="suggestions-pane__idea">
                      {idea.availability && (
                        <span className="suggestions-pane__choice-scope">
                          {availabilityLabels[idea.availability]}
                        </span>
                      )}
                      <strong>{idea.title}</strong>
                      <span>{idea.description}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="suggestions-pane__refine"
                    aria-description={idea.title}
                    onClick={() => getMore(idea)}
                  >
                    More like this
                  </button>
                </div>
              ))}
            </div>
            <div className="suggestions-pane__actions">
              {(ideas.length > 0 || (similarTo && result)) && (
                <button
                  type="button"
                  className="button button--secondary suggestions-pane__more"
                  onClick={() => getMore()}
                >
                  Get more suggestions
                </button>
              )}
              {previousSets.length > 0 && (
                <button type="button" className="button button--secondary" onClick={previousSet}>
                  Previous suggestions
                </button>
              )}
            </div>
            {context ? (
              <details className="suggestions-pane__context">
                <summary>Context used</summary>
                {context.projectGoal ? <p>Goal · {context.projectGoal}</p> : null}
                {"files" in context ? (
                  <>
                    {context.recentRequest && (
                      <>
                        <p>Recent request</p>
                        <pre>{context.recentRequest}</pre>
                      </>
                    )}
                    {context.queuedRequests?.length ? (
                      <>
                        <p>Queued work</p>
                        <pre>{context.queuedRequests.join("\n\n")}</pre>
                      </>
                    ) : null}
                    {context.inProgressRequest && (
                      <>
                        <p>Work in progress</p>
                        <pre>{context.inProgressRequest}</pre>
                      </>
                    )}
                    {context.steeringAmendments?.length ? (
                      <>
                        <p>Steering</p>
                        <pre>{context.steeringAmendments.join("\n\n")}</pre>
                      </>
                    ) : null}
                    {context.recentReply && (
                      <>
                        <p>Recent agent reply</p>
                        <pre>{context.recentReply}</pre>
                      </>
                    )}
                    {context.recentFeedback && (
                      <>
                        <p>Recent user feedback</p>
                        <pre>{context.recentFeedback}</pre>
                      </>
                    )}
                    {context.lastRunOutcome && <p>Last run · {context.lastRunOutcome}</p>}
                    {context.changedFiles?.length ? (
                      <>
                        <p>Uncommitted source changes</p>
                        <pre>
                          {context.changedFiles
                            .map(({ path, status }) => `${status}  ${path}`)
                            .join("\n")}
                        </pre>
                      </>
                    ) : null}
                    {context.files.map(({ path, excerpt, source }) => (
                      <div key={path}>
                        <p>{source === "working-tree" ? `Working tree · ${path}` : path}</p>
                        <pre>{excerpt}</pre>
                      </div>
                    ))}
                  </>
                ) : "passage" in context ? (
                  <>
                    <p>{context.truncated ? "Message passage (excerpt)" : "Message passage"}</p>
                    <pre>{context.passage}</pre>
                  </>
                ) : (
                  <>
                    {context.truncated ? (
                      <p>Showing the part of the selection sent to the model.</p>
                    ) : null}
                    <p>
                      {context.surroundingSource
                        ? "Selected code"
                        : context.fullFile
                          ? "Full file"
                          : "File excerpt"}
                    </p>
                    <pre>{context.anchor.text}</pre>
                    {context.surroundingSource ? (
                      <>
                        <p>{context.fullFile ? "Full file" : "Surrounding code"}</p>
                        <pre>{context.surroundingSource.text}</pre>
                      </>
                    ) : null}
                    {context.relatedSource ? (
                      <>
                        <p>
                          {context.relatedSource.path}:{context.relatedSource.line}
                        </p>
                        <pre>{context.relatedSource.text}</pre>
                      </>
                    ) : null}
                  </>
                )}
              </details>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
