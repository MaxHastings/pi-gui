import { CloseIcon } from "../../ui/icons";
import type { SuggestionInteraction } from "../../../contracts/suggestion-history";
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
  type CodeSuggestion,
  type CodeSuggestionRequest,
  type CodeSuggestionResult,
  type CodeSuggestionScope,
  type ProjectSuggestionSource,
  type SuggestionSource,
} from "../../../contracts/code-suggestion";
import type { SessionRef } from "@pi-gui/session-driver/types";
import { SuggestionHistoryPane } from "./suggestion-history-pane";
import type { PiDesktopApi } from "../../../contracts/ipc";
import { numberedChoice, SuggestionWorkflow } from "./suggestion-workflow";

const scopeLabels: Readonly<Record<CodeSuggestionScope, string>> = {
  small: "Small",
  medium: "Medium",
  big: "Big",
};

export function useSuggestionsPane(
  threadKey: string,
  setDraft: Dispatch<SetStateAction<string>>,
  focusComposer: () => void,
  draft: {
    readonly api?: PiDesktopApi;
    readonly target: SessionRef | null;
    readonly editingQueuedMessageId?: string;
    readonly readText: () => string;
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
}: {
  readonly api: PiDesktopApi;
  readonly sessionId: string;
  readonly state: ReturnType<typeof useSuggestionsPane>;
  readonly onOpenSource: (source: CodeSuggestionRequest) => Promise<void>;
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
      onClose={close}
      onAddToDraft={addToDraft}
      onOpenSource={onOpenSource}
      onProjectIntent={(intent) => state.open({ kind: "project", intent })}
    />
  );
}

export function SuggestionsPane({
  api,
  sessionId,
  runId,
  source,
  onClose,
  onAddToDraft,
  onOpenSource,
  onProjectIntent,
}: {
  readonly api: PiDesktopApi;
  readonly sessionId: string;
  readonly runId: string;
  readonly source: SuggestionSource;
  readonly onClose: () => void;
  readonly onAddToDraft: (text: string) => void;
  readonly onOpenSource: (source: CodeSuggestionRequest) => Promise<void>;
  readonly onProjectIntent: (intent: ProjectSuggestionSource["intent"]) => void;
}) {
  const [result, setResult] = useState<CodeSuggestionResult>();
  const [selected, setSelected] = useState<CodeSuggestion>();
  const [sourceError, setSourceError] = useState(false);
  const started = useRef(false);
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

  function close() {
    track({ type: "closed" });
    onClose();
  }

  function load() {
    setResult(undefined);
    api
      .getCodeSuggestion({ source, sessionId, runId, previous: seen.current })
      .then(setResult, () =>
        setResult({ state: "unavailable", message: "Couldn’t get suggestions. Try again." }),
      );
  }

  function getMore() {
    if (result?.state !== "suggestion") return;
    track({ type: "more" });
    seen.current = [...seen.current, ...result.suggestions].slice(-12);
    load();
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    load();
  });
  useEffect(() => {
    const active = document.activeElement;
    if (
      !selected &&
      (!result || !active || active === document.body || pane.current?.contains(active))
    ) {
      heading.current?.focus();
    }
  }, [selected, result]);

  const ideas = result?.state === "suggestion" ? result.suggestions : [];
  const fromMessage = isMessageSuggestionSource(source);
  const fromProject = isProjectSuggestionSource(source);
  const investigating = fromProject && source.intent === "investigate";
  const context = result?.context;
  const ownMessage = context && "passage" in context && context.role === "user";
  const messageLabel = ownMessage ? "Your message" : "Agent reply";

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
                  track({ type: "closed" });
                  onProjectIntent(investigating ? "next-step" : "investigate");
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
        {selected ? (
          <SuggestionWorkflow
            suggestion={selected}
            actionLabel={investigating ? "Investigate this issue" : undefined}
            plan={(request) => api.planCodeSuggestion({ ...request, source, sessionId, runId })}
            run={(request) => api.buildCodeSuggestion({ ...request, source, sessionId, runId })}
            onAnswer={(choice, previousAnswer) => {
              track({ type: "answered", choice, previousAnswer });
            }}
            onBack={() => {
              track({ type: "back" });
              setSelected(undefined);
            }}
            onBuildStarted={onClose}
            onAddToDraft={(choices, plan) => {
              const origin = fromProject
                ? investigating
                  ? "Investigate this issue in the current project."
                  : "Explore this next step for the current project."
                : fromMessage
                  ? `Explore this suggestion from ${ownMessage ? "my earlier message" : "the selected agent reply"}.`
                  : `Explore this suggestion at ${source.path}:${source.line}.`;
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
                : fromProject
                  ? "What should you be able to do next?"
                  : "Suggestions"}
            </h1>
            {!result ? <p role="status">Getting suggestions…</p> : null}
            {result?.state === "none" ? (
              <p role="status">
                {seen.current.length
                  ? "No different suggestions came back."
                  : fromProject
                    ? "No next step was supported by the available project context."
                    : fromMessage
                      ? "No suggestion for this passage."
                      : "No suggestion for this code."}
              </p>
            ) : null}
            {result?.state === "unavailable" ? <p role="alert">{result.message}</p> : null}
            {result && result.state !== "suggestion" ? (
              <button type="button" className="button button--secondary" onClick={load}>
                {seen.current.length ? "Get more suggestions" : "Retry"}
              </button>
            ) : null}
            <div className="suggestions-pane__choices" aria-label="Suggested ideas">
              {ideas.map((idea, index) => (
                <button
                  className="suggestions-pane__choice"
                  type="button"
                  key={fromProject ? idea.title : idea.scope}
                  aria-keyshortcuts={String(index + 1)}
                  onClick={() => pick(idea)}
                >
                  <kbd aria-hidden="true">{index + 1}</kbd>
                  <span className="suggestions-pane__idea">
                    {!fromProject && (
                      <span className="suggestions-pane__choice-scope">
                        {scopeLabels[idea.scope]}
                      </span>
                    )}
                    <strong>{idea.title}</strong>
                    <span>{idea.description}</span>
                  </span>
                </button>
              ))}
            </div>
            {ideas.length > 0 && (
              <button
                type="button"
                className="button button--secondary suggestions-pane__more"
                onClick={getMore}
              >
                Get more suggestions
              </button>
            )}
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
                    {context.recentReply && (
                      <>
                        <p>Recent agent reply</p>
                        <pre>{context.recentReply}</pre>
                      </>
                    )}
                    {context.files.map(({ path, excerpt }) => (
                      <div key={path}>
                        <p>{path}</p>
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
