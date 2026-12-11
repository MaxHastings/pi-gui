import { ArrowLeftIcon, CloseIcon } from "../../ui/icons";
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
  MAINTENANCE_TOPICS,
  MAX_SUGGESTION_FOCUS_LENGTH,
  isMessageSuggestionSource,
  isProjectSuggestionSource,
  SUGGESTION_DRAFT_INTRO,
  type CodeSuggestion,
  type CodeSuggestionRequest,
  type CodeSuggestionResult,
  type ProjectSuggestionSource,
  type ProjectWorkflowRecommendation,
  type SuggestionSource,
  type SuggestionCard,
} from "../../../contracts/code-suggestion";
import type { SessionRef } from "@pi-gui/session-driver/types";
import type { WorkspaceSessionTarget } from "../../../contracts/desktop-state";
import type { TranscriptMessage } from "../../../contracts/timeline-types";
import { SuggestionHistoryPane } from "./suggestion-history-pane";
import type { PiDesktopApi } from "../../../contracts/ipc";
import {
  numberedChoice,
  SuggestionDetails,
  suggestionPreview,
  SuggestionWorkflow,
  type PlanProgress,
} from "./suggestion-workflow";

const availabilityLabels = {
  "try-now": "Try now",
  parallel: "Can start now",
  after: "After this run",
} as const;

interface SuggestionBatch {
  readonly result: CodeSuggestionResult;
  readonly running: boolean;
}

interface SuggestionSet {
  readonly batch: SuggestionBatch;
  readonly similarTo?: CodeSuggestion;
}

interface SuggestionFetch {
  readonly preference?: CodeSuggestion;
  readonly paginate: boolean;
}

interface DirectionSnapshot {
  readonly runId: string;
  readonly batch?: SuggestionBatch;
  readonly similarTo?: CodeSuggestion;
  readonly previousSets: readonly SuggestionSet[];
  readonly seen: readonly CodeSuggestion[];
}

interface UnfinishedPlan {
  readonly runId: string;
  readonly source: SuggestionSource;
  readonly suggestion: CodeSuggestion;
  readonly progress: PlanProgress;
  readonly batch?: SuggestionBatch;
  readonly continuePlaytestId?: string;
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
        readonly direction?: DirectionSnapshot;
        readonly resume?: UnfinishedPlan;
      }
    | { readonly kind: "history"; readonly threadKey: string }
  >();
  const directionCache = useRef(new Map<string, DirectionSnapshot>());
  const maintenanceByThread = useRef(new Map<string, ProjectSuggestionSource>());
  const [unfinishedPlans, setUnfinishedPlans] = useState<
    ReadonlyMap<string, readonly UnfinishedPlan[]>
  >(() => new Map());
  useEffect(() => setEntry(undefined), [threadKey]);
  const latestReplyId = draft.prefetchAfter
    ?.filter((item) => item.kind === "message" && item.role === "assistant" && item.text.trim())
    .at(-1)?.id;
  const prefetchKey = latestReplyId ? `${threadKey}/${latestReplyId}` : "";
  const lastPrefetch = useRef("");
  const [prefetchedWorkflow, setPrefetchedWorkflow] = useState<{
    readonly key: string;
    readonly recommendation: ProjectWorkflowRecommendation;
  }>();
  const sessionId = draft.target?.sessionId;
  const api = draft.api;
  useEffect(() => {
    if (!threadKey || !api || !sessionId || !prefetchKey || entry) return;
    const key = prefetchKey;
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
        .then(({ workflowRecommendation }) => {
          if (lastPrefetch.current === key && workflowRecommendation) {
            setPrefetchedWorkflow({ key, recommendation: workflowRecommendation });
          }
        })
        .catch(() => {});
    }, 250);
    return () => window.clearTimeout(timer);
  }, [api, entry, prefetchKey, sessionId, threadKey]);

  function close() {
    setEntry(undefined);
    focusComposer();
  }

  const open = useCallback(
    (source: SuggestionSource) => {
      directionCache.current.clear();
      if (isProjectSuggestionSource(source) && source.intent === "maintain") {
        maintenanceByThread.current.set(threadKey, source);
      }
      setEntry({ kind: "suggestion", runId: crypto.randomUUID(), threadKey, source });
    },
    [threadKey],
  );

  return {
    entry: entry?.threadKey === threadKey ? entry : undefined,
    running: draft.running,
    open,
    changeDirection: (
      previous: ProjectSuggestionSource,
      next: ProjectSuggestionSource,
      snapshot: DirectionSnapshot,
    ) => {
      if (next.intent === "maintain") maintenanceByThread.current.set(threadKey, next);
      directionCache.current.set(
        JSON.stringify([previous.intent, previous.focus, previous.location, previous.passage]),
        snapshot,
      );
      const direction = directionCache.current.get(
        JSON.stringify([next.intent, next.focus, next.location, next.passage]),
      );
      setEntry({
        kind: "suggestion",
        runId: direction?.runId ?? crypto.randomUUID(),
        threadKey,
        source: next,
        direction,
      });
    },
    unfinishedPlans: unfinishedPlans.get(threadKey) ?? [],
    updateUnfinishedPlan: (stepId: string, plan?: UnfinishedPlan) => {
      setUnfinishedPlans((plans) => {
        const current = plans.get(threadKey) ?? [];
        const remaining = current.filter(({ progress }) => progress.stepId !== stepId);
        if (!plan && remaining.length === current.length) return plans;
        const updated = new Map(plans);
        if (plan) updated.set(threadKey, [plan, ...remaining]);
        else if (remaining.length) updated.set(threadKey, remaining);
        else updated.delete(threadKey);
        return updated;
      });
    },
    resumePlan: (resume: UnfinishedPlan) => {
      setEntry({
        kind: "suggestion",
        runId: resume.runId,
        threadKey,
        source: resume.source,
        resume,
      });
    },
    workflow: {
      openBuild: () => open({ kind: "project", intent: "next-step" }),
      openMaintain: () =>
        open(maintenanceByThread.current.get(threadKey) ?? { kind: "project", intent: "maintain" }),
      recommendation:
        prefetchKey && prefetchedWorkflow?.key === prefetchKey
          ? prefetchedWorkflow.recommendation
          : undefined,
    },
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
    addToDraft: draft.editingQueuedMessageId
      ? undefined
      : (text: string) => {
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
      key={entry.resume ? `${entry.runId}/${entry.resume.progress.stepId}` : entry.runId}
      runId={entry.runId}
      source={entry.source}
      api={api}
      sessionId={sessionId}
      running={state.running}
      onClose={close}
      onAddToDraft={addToDraft}
      onOpenSource={onOpenSource}
      onOpenThread={onOpenThread}
      direction={entry.direction}
      resume={entry.resume}
      unfinishedPlans={state.unfinishedPlans}
      onProgress={state.updateUnfinishedPlan}
      onResume={state.resumePlan}
      onProjectDirection={state.changeDirection}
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
  direction,
  resume,
  unfinishedPlans,
  onProgress,
  onResume,
  onProjectDirection,
}: {
  readonly api: PiDesktopApi;
  readonly sessionId: string;
  readonly runId: string;
  readonly source: SuggestionSource;
  readonly running: boolean;
  readonly onClose: () => void;
  readonly onAddToDraft?: (text: string) => void;
  readonly onOpenSource: (source: CodeSuggestionRequest) => Promise<void>;
  readonly onOpenThread: (target: WorkspaceSessionTarget) => void;
  readonly direction?: DirectionSnapshot;
  readonly resume?: UnfinishedPlan;
  readonly unfinishedPlans: readonly UnfinishedPlan[];
  readonly onProgress: (stepId: string, plan?: UnfinishedPlan) => void;
  readonly onResume: (plan: UnfinishedPlan) => void;
  readonly onProjectDirection: (
    previous: ProjectSuggestionSource,
    next: ProjectSuggestionSource,
    snapshot: DirectionSnapshot,
  ) => void;
}) {
  const [batch, setBatch] = useState(direction?.batch ?? resume?.batch);
  const result = batch?.result;
  const [similarTo, setSimilarTo] = useState(direction?.similarTo);
  const [loading, setLoading] = useState<SuggestionFetch>();
  const [failedRefresh, setFailedRefresh] = useState<SuggestionFetch & { message: string }>();
  const [previousSets, setPreviousSets] = useState<readonly SuggestionSet[]>(
    direction?.previousSets ?? [],
  );
  const [focusDraft, setFocusDraft] = useState(
    isProjectSuggestionSource(source) &&
      !(source.intent === "maintain" && MAINTENANCE_TOPICS.some((topic) => topic === source.focus))
      ? (source.focus ?? "")
      : "",
  );
  const [selected, setSelected] = useState<SuggestionCard | undefined>(resume?.suggestion);
  const [resuming, setResuming] = useState(Boolean(resume));
  const [savedPlaytest, setSavedPlaytest] = useState<PlaytestResult>();
  const [passedPlaytest, setPassedPlaytest] = useState<PlaytestResult>();
  const [continuePlaytestId, setContinuePlaytestId] = useState(resume?.continuePlaytestId);
  const [failedPlaytests, setFailedPlaytests] = useState<readonly PlaytestResult[]>([]);
  const [savedStep, setSavedStep] = useState<SavedSuggestionStep>();
  const [savedSteps, setSavedSteps] = useState<readonly SavedSuggestionStep[]>([]);
  const [separateThread, setSeparateThread] = useState<WorkspaceSessionTarget>();
  const [sourceError, setSourceError] = useState(false);
  const [savedStepError, setSavedStepError] = useState(false);
  const started = useRef(false);
  const requestVersion = useRef(0);
  const seen = useRef<readonly CodeSuggestion[]>(direction?.seen ?? []);
  const pane = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusInput = useRef<HTMLInputElement>(null);

  function track(event: SuggestionInteraction) {
    void api.recordSuggestionInteraction({ runId, sessionId, event }).catch((error: unknown) => {
      console.warn("[suggestion history] Could not record interaction", error);
    });
  }

  function pick(idea: SuggestionCard) {
    if (loading || failedRefresh) {
      requestVersion.current += 1;
      setLoading(undefined);
      setFailedRefresh(undefined);
    }
    track({ type: "picked", suggestion: idea });
    setSelected(idea);
  }

  function planPlaytestIdea(idea: CodeSuggestion, id: string) {
    setResuming(false);
    setSavedStep(undefined);
    setSavedPlaytest(undefined);
    setContinuePlaytestId(id);
    pick({ title: idea.title, description: idea.description });
  }

  function close() {
    track({ type: "closed" });
    onClose();
  }

  function returnToSuggestions() {
    track({ type: "back" });
    setSavedPlaytest(undefined);
    setSavedStep(undefined);
    setResuming(false);
    setContinuePlaytestId(undefined);
    setSelected(undefined);
  }

  function changeDirection(
    intent: ProjectSuggestionSource["intent"],
    focus?: string,
    clearTarget = false,
  ) {
    if (
      !isProjectSuggestionSource(source) ||
      (!clearTarget && source.intent === intent && source.focus === focus)
    )
      return;
    onProjectDirection(
      source,
      {
        kind: "project",
        intent,
        ...(!clearTarget && source.location ? { location: source.location } : {}),
        ...(!clearTarget && source.passage ? { passage: source.passage } : {}),
        ...(focus ? { focus } : {}),
      },
      {
        runId,
        batch,
        similarTo,
        previousSets,
        seen: seen.current,
      },
    );
  }

  function load(preference?: CodeSuggestion, paginate = false) {
    const version = ++requestVersion.current;
    const fetch = { preference, paginate };
    setLoading(fetch);
    setFailedRefresh(undefined);
    const previousBatch = batch?.result.state === "suggestion" ? batch : undefined;
    const finish = (result: CodeSuggestionResult) => {
      if (requestVersion.current !== version) return;
      setLoading(undefined);
      if (previousBatch && result.state !== "suggestion") {
        setFailedRefresh({
          ...fetch,
          message:
            result.state === "unavailable" ? result.message : "No different suggestions came back.",
        });
        return;
      }
      if (paginate && previousBatch) {
        setPreviousSets((sets) => [...sets, { batch: previousBatch, similarTo }]);
      }
      setSimilarTo(preference);
      setBatch({ result, running });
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
    if (!batch || loading) return;
    track({ type: "more", similarTo: preference });
    if (batch.result.state === "suggestion") {
      const previous = new Map(
        [...seen.current, ...batch.result.suggestions].map((idea) => [idea.title, idea]),
      );
      seen.current = [...previous.values()].slice(-12);
    }
    load(preference, true);
  }

  function previousSet() {
    if (loading?.paginate) {
      requestVersion.current += 1;
      setLoading(undefined);
      track({ type: "back" });
      return;
    }
    const previous = previousSets.at(-1);
    if (!previous) return;
    requestVersion.current += 1;
    setLoading(undefined);
    setFailedRefresh(undefined);
    track({ type: "back" });
    setPreviousSets(previousSets.slice(0, -1));
    setSimilarTo(previous.similarTo);
    setBatch(previous.batch);
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (!batch) load(similarTo);
  });

  useEffect(() => {
    const active = document.activeElement;
    if (
      !selected &&
      active !== focusInput.current &&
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
            !savedSteps.some(({ suggestion }) => suggestion.title === idea.title) &&
            !unfinishedPlans.some(
              ({ batch: plannedFrom, suggestion }) =>
                plannedFrom === batch && suggestion.title === idea.title,
            ),
        )
      : [];
  const fromMessage = isMessageSuggestionSource(source);
  const fromProject = isProjectSuggestionSource(source);
  const location = fromProject ? source.location : undefined;
  const messagePassage = fromProject ? source.passage : undefined;
  useEffect(() => {
    if (!fromProject || location || messagePassage) return;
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
  }, [api, location, messagePassage, fromProject, sessionId]);
  const investigating = fromProject && source.intent === "investigate";
  const cleaning = fromProject && source.intent === "cleanup";
  const maintaining = fromProject && source.intent === "maintain";
  const canFocus =
    fromProject && ["maintain", "next-step", "continue", "pivot"].includes(source.intent);
  const actionSource =
    savedStep?.source ??
    (maintaining && selected?.maintenance
      ? {
          ...source,
          intent:
            selected.maintenance === "repair" ? ("investigate" as const) : ("cleanup" as const),
        }
      : source);
  const focus = fromProject ? source.focus : undefined;
  const customFocus =
    focus && !(maintaining && MAINTENANCE_TOPICS.some((topic) => topic === focus))
      ? focus
      : undefined;
  const resumablePlans = unfinishedPlans.filter((plan) =>
    location
      ? isProjectSuggestionSource(plan.source) &&
        plan.source.location?.path === location.path &&
        plan.source.location.workspaceId === location.workspaceId
      : fromProject || plan.batch === batch,
  );
  const resumablePlaytest =
    passedPlaytest &&
    !savedSteps.some(({ continuePlaytestId }) => continuePlaytestId === passedPlaytest.id)
      ? passedPlaytest
      : undefined;
  const hasEarlierWork = Boolean(
    resumablePlans.length || resumablePlaytest || failedPlaytests.length || savedSteps.length,
  );
  const continuing = fromProject && source.intent === "continue";
  const pivoting = fromProject && source.intent === "pivot";
  const context = result?.context;
  const passageContext =
    context &&
    ("files" in context ? context.referencePassage : "passage" in context ? context : undefined);
  const ownMessage = passageContext?.role === "user";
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
      setFailedPlaytests((playtests) => playtests.filter((playtest) => playtest.id !== id));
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
          <div className="suggestions-pane__navigation">
            {selected && !separateThread && (
              <button
                type="button"
                className="icon-button"
                aria-label="Back to suggestions"
                title="Back to suggestions"
                onClick={returnToSuggestions}
              >
                <ArrowLeftIcon />
              </button>
            )}
            <button
              type="button"
              className="icon-button"
              aria-label="Close suggestions"
              title="Close suggestions"
              onClick={close}
            >
              <CloseIcon />
            </button>
          </div>
          {location ? (
            <span className="suggestions-pane__source" title={location.path}>
              {location.path}
              {location.kind === "code"
                ? `:${location.line}`
                : location.kind === "directory"
                  ? "/"
                  : ""}
            </span>
          ) : fromProject ? (
            messagePassage ? (
              <span className="suggestions-pane__source">
                {messageLabel}
                {messagePassage.preview ? ` · ${messagePassage.preview}` : ""}
              </span>
            ) : null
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
              {source.endLine > source.line ? `–${source.endLine}` : ""}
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
            initialPlan={selected.plan}
            savedStep={savedStep}
            savedPlaytest={savedPlaytest}
            progress={resuming ? resume?.progress : undefined}
            onProgress={(progress) => {
              onProgress(progress.stepId, {
                runId,
                source,
                suggestion: selected,
                progress,
                batch,
                continuePlaytestId,
              });
            }}
            onPlanBuild={(id) => planPlaytestIdea(selected, id)}
            onSaveStep={async (step) => {
              const event = {
                ...step,
                type: "saved-step" as const,
                source: actionSource,
                suggestion: selected,
                continuePlaytestId,
              };
              await api.recordSuggestionInteraction({ runId, sessionId, event });
              onProgress(step.id);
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
              isProjectSuggestionSource(actionSource)
                ? actionSource.intent === "investigate"
                  ? "Investigate this issue"
                  : actionSource.intent === "cleanup"
                    ? "Do this cleanup"
                    : undefined
                : undefined
            }
            plan={(request, prefetch) =>
              api.planCodeSuggestion({
                ...request,
                source: actionSource,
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
            onBack={returnToSuggestions}
            onMoreLike={
              batch && !savedStep && !savedPlaytest
                ? (discardStepId) => {
                    if (discardStepId) onProgress(discardStepId);
                    setResuming(false);
                    setContinuePlaytestId(undefined);
                    setSelected(undefined);
                    getMore(selected);
                  }
                : undefined
            }
            onMakeSmaller={() => track({ type: "smaller" })}
            onExpandScope={
              isProjectSuggestionSource(actionSource) && actionSource.intent === "cleanup"
                ? () => track({ type: "larger" })
                : undefined
            }
            onBuildStarted={(stepId) => {
              onProgress(stepId);
              if (selected.availability !== "parallel") close();
            }}
            onAddToDraft={
              onAddToDraft &&
              ((choices, plan, stepId) => {
                const origin = passageContext
                  ? `${SUGGESTION_DRAFT_INTRO.message}${ownMessage ? "my earlier message" : "the selected agent reply"}.`
                  : location?.kind === "code" && !maintaining
                    ? `${SUGGESTION_DRAFT_INTRO.file}${location.path}:${location.line}.`
                    : fromProject
                      ? isProjectSuggestionSource(actionSource) &&
                        actionSource.intent === "investigate"
                        ? SUGGESTION_DRAFT_INTRO.investigate
                        : isProjectSuggestionSource(actionSource) &&
                            actionSource.intent === "cleanup"
                          ? SUGGESTION_DRAFT_INTRO.cleanup
                          : SUGGESTION_DRAFT_INTRO.project
                      : fromMessage
                        ? `${SUGGESTION_DRAFT_INTRO.message}${ownMessage ? "my earlier message" : "the selected agent reply"}.`
                        : `${SUGGESTION_DRAFT_INTRO.file}${source.path}:${source.line}.`;
                const intro = `${origin}\n\n${selected.title}\n${selected.description}`;
                const passage = passageContext
                  ? [`Reference passage (context only): ${JSON.stringify(passageContext.passage)}`]
                  : [];
                const details = formatSuggestionStep(
                  choices,
                  plan?.state === "ready" ? plan.step : undefined,
                );
                if (plan?.state === "blocked") details.push(`Prerequisite: ${plan.prerequisite}`);
                if (plan?.state === "question") {
                  details.push(
                    `Open planning question: ${plan.question}`,
                    ...plan.options.map((option) => `- ${option}`),
                  );
                }
                const text = [intro, ...passage, ...details].join("\n");
                track({ type: "drafted", text });
                onAddToDraft(text);
                onProgress(stepId);
              })
            }
          />
        ) : (
          <>
            <h1 ref={heading} tabIndex={-1}>
              {maintaining
                ? "What needs attention?"
                : investigating
                  ? "What feels off?"
                  : cleaning
                    ? "What would make the next change safer?"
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
            {fromProject && !maintaining && (
              <div
                className="suggestions-pane__actions suggestions-pane__directions"
                role="group"
                aria-label="Suggestion direction"
              >
                {source.intent === "next-step" ? (
                  <button
                    className="button button--secondary"
                    type="button"
                    onClick={() => changeDirection("pivot", source.focus)}
                  >
                    Explore other directions
                  </button>
                ) : (
                  <button
                    className="button button--secondary"
                    type="button"
                    onClick={() => changeDirection("next-step", source.focus)}
                  >
                    Back to next steps
                  </button>
                )}
              </div>
            )}
            {maintaining && (location || messagePassage) && (
              <button
                className="button button--secondary"
                type="button"
                onClick={() => changeDirection("maintain", source.focus, true)}
              >
                Maintain whole project
              </button>
            )}
            {canFocus && (
              <div className="suggestions-pane__focus">
                {(maintaining || source.focus) && (
                  <div className="suggestions-pane__actions" role="group" aria-label="Focus topics">
                    {[undefined, ...(maintaining ? MAINTENANCE_TOPICS : [])].map((topic) => (
                      <button
                        key={topic ?? "any-topic"}
                        type="button"
                        className="button button--secondary"
                        aria-pressed={source.focus === topic}
                        onClick={() => changeDirection(source.intent, topic)}
                      >
                        {topic ?? "Any topic"}
                      </button>
                    ))}
                  </div>
                )}
                <details className="suggestions-pane__disclosure" open={Boolean(customFocus)}>
                  <summary>{customFocus ? `Focus · ${customFocus}` : "Custom focus"}</summary>
                  <form
                    className="suggestions-pane__focus-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const focus = focusDraft.trim();
                      if (focus) changeDirection(source.intent, focus);
                    }}
                  >
                    <input
                      ref={focusInput}
                      aria-label="Focus suggestions"
                      placeholder="Focus on a topic"
                      maxLength={MAX_SUGGESTION_FOCUS_LENGTH}
                      value={focusDraft}
                      onChange={(event) => setFocusDraft(event.target.value)}
                    />
                    <button
                      type="submit"
                      className="button button--secondary"
                      disabled={!focusDraft.trim() || focusDraft.trim() === source.focus}
                    >
                      Apply focus
                    </button>
                  </form>
                </details>
              </div>
            )}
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
                  disabled={Boolean(loading)}
                  onClick={() => load(similarTo)}
                >
                  Refresh suggestions
                </button>
              </div>
            ) : null}
            {(!result || loading) && (
              <p role="status">
                Getting {maintaining ? "Maintain" : "Build"} suggestions
                {focus ? ` for ${focus}` : ""}…
              </p>
            )}
            {!loading && result?.state === "none" && (
              <p role="status">
                {seen.current.length
                  ? "No different suggestions came back."
                  : maintaining
                    ? "No repair or preventive work was supported by the available project context."
                    : cleaning
                      ? "No focused cleanup was supported by the available project context."
                      : continuing && context && "files" in context && !context.recentReply
                        ? "There’s no completed reply to continue from yet."
                        : fromProject
                          ? "No next step was supported by the available project context."
                          : fromMessage
                            ? "No suggestion for this passage."
                            : "No suggestion for this code."}
              </p>
            )}
            {!loading && (failedRefresh || result?.state === "unavailable") && (
              <p role="alert">
                {failedRefresh?.message ?? (result?.state === "unavailable" ? result.message : "")}
              </p>
            )}
            {!loading && (failedRefresh || (result && result.state !== "suggestion")) && (
              <div className="suggestions-pane__actions">
                <button
                  type="button"
                  className="button button--secondary"
                  onClick={() =>
                    failedRefresh
                      ? load(failedRefresh.preference, failedRefresh.paginate)
                      : load(similarTo)
                  }
                >
                  Retry
                </button>
              </div>
            )}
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
                      {(idea.maintenance ||
                        idea.availability ||
                        (index === 0 && ideas.length > 1)) && (
                        <span className="suggestions-pane__idea-meta">
                          {idea.maintenance && (
                            <span className="suggestions-pane__choice-scope">
                              {idea.maintenance === "repair" ? "Repair" : "Prevent"}
                            </span>
                          )}
                          {idea.availability && (
                            <span className="suggestions-pane__choice-scope">
                              {availabilityLabels[idea.availability]}
                            </span>
                          )}
                          {index === 0 && ideas.length > 1 && (
                            <span className="suggestions-pane__recommended">Recommended</span>
                          )}
                        </span>
                      )}
                      <strong>{suggestionPreview(idea.title, 140)}</strong>
                      <span>{suggestionPreview(idea.description)}</span>
                    </span>
                  </button>
                  {(idea.title.length > 140 || idea.description.length > 180) && (
                    <SuggestionDetails
                      label={`Details for suggestion ${index + 1}`}
                      text={`${idea.title}\n\n${idea.description}`}
                    />
                  )}
                </div>
              ))}
            </div>
            <div className="suggestions-pane__actions">
              {(ideas.length > 0 || (similarTo && result)) && (
                <button
                  type="button"
                  className="button button--secondary suggestions-pane__more"
                  disabled={Boolean(loading)}
                  onClick={() => getMore()}
                >
                  Get more suggestions
                </button>
              )}
              {(previousSets.length > 0 || loading?.paginate) && (
                <button type="button" className="button button--secondary" onClick={previousSet}>
                  Previous suggestions
                </button>
              )}
            </div>
            {hasEarlierWork && (
              <details className="suggestions-pane__disclosure">
                <summary>Earlier work</summary>
                <div className="suggestions-pane__choices">
                  {resumablePlans.map((unfinishedPlan) => (
                    <div className="suggestions-pane__card" key={unfinishedPlan.progress.stepId}>
                      <button
                        className="suggestions-pane__choice"
                        type="button"
                        onClick={() => onResume(unfinishedPlan)}
                      >
                        <span className="suggestions-pane__idea">
                          <span className="suggestions-pane__choice-scope">Resume plan</span>
                          <strong>{unfinishedPlan.suggestion.title}</strong>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="suggestions-pane__refine"
                        aria-description={unfinishedPlan.suggestion.title}
                        onClick={() => onProgress(unfinishedPlan.progress.stepId)}
                      >
                        Discard plan
                      </button>
                    </div>
                  ))}
                  {resumablePlaytest && (
                    <div className="suggestions-pane__card">
                      <button
                        className="suggestions-pane__choice"
                        type="button"
                        onClick={() =>
                          planPlaytestIdea(resumablePlaytest.suggestion, resumablePlaytest.id)
                        }
                      >
                        <span className="suggestions-pane__idea">
                          <span className="suggestions-pane__choice-scope">Plan a build</span>
                          <strong>{resumablePlaytest.suggestion.title}</strong>
                          <span>{resumablePlaytest.suggestion.description}</span>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="suggestions-pane__refine"
                        onClick={() => {
                          dismissStep(resumablePlaytest.id).catch(() => {});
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
                          <span className="suggestions-pane__choice-scope">
                            Playtest still broken
                          </span>
                          <strong>{playtest.suggestion.title}</strong>
                          <span>{playtest.step.outcome}</span>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="suggestions-pane__refine"
                        aria-description={playtest.suggestion.title}
                        onClick={() => {
                          dismissStep(playtest.id).catch(() => {});
                        }}
                      >
                        Dismiss failed playtest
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
                </div>
              </details>
            )}
            {context ? (
              <details className="suggestions-pane__context">
                <summary>Context used</summary>
                {context.projectGoal ? <p>Goal · {context.projectGoal}</p> : null}
                {"files" in context ? (
                  <>
                    {context.focus && <p>Focus · {context.focus}</p>}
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
                    {context.directoryFiles?.length ? (
                      <>
                        <p>Files in selected folder</p>
                        <pre>{context.directoryFiles.join("\n")}</pre>
                      </>
                    ) : null}
                    {context.referencePassage && (
                      <>
                        <p>Selected passage</p>
                        <pre>{context.referencePassage.passage}</pre>
                      </>
                    )}
                    {context.selectedCode && (
                      <>
                        <p>Selected code</p>
                        <pre>{context.selectedCode.anchor.text}</pre>
                        {context.selectedCode.surroundingSource && (
                          <pre>{context.selectedCode.surroundingSource.text}</pre>
                        )}
                      </>
                    )}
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
