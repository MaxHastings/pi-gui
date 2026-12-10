import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import {
  formatSuggestionStep,
  type CodeSuggestion,
  type CodeSuggestionRequest,
  type CodeSuggestionResult,
  type CodeSuggestionScope,
} from "../../../contracts/code-suggestion";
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
) {
  const [entry, setEntry] = useState<{
    readonly key: number;
    readonly threadKey: string;
    readonly source: CodeSuggestionRequest;
  }>();
  useEffect(() => setEntry(undefined), [threadKey]);

  function close() {
    setEntry(undefined);
    focusComposer();
  }

  return {
    entry: entry?.threadKey === threadKey ? entry : undefined,
    open: (source: CodeSuggestionRequest) => {
      setEntry((current) => ({ key: (current?.key ?? 0) + 1, threadKey, source }));
    },
    close,
    addToDraft: (text: string) => {
      setDraft((draft) => (draft.trim() ? `${draft}\n\n${text}` : text));
      close();
    },
  };
}

export function SuggestionsPane({
  api,
  sessionId,
  source,
  onClose,
  onAddToDraft,
  onOpenSource,
}: {
  readonly api: PiDesktopApi;
  readonly sessionId: string;
  readonly source: CodeSuggestionRequest;
  readonly onClose: () => void;
  readonly onAddToDraft: (text: string) => void;
  readonly onOpenSource: (source: CodeSuggestionRequest) => Promise<void>;
}) {
  const [result, setResult] = useState<CodeSuggestionResult>();
  const [selected, setSelected] = useState<CodeSuggestion>();
  const [sourceError, setSourceError] = useState(false);
  const started = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  function load() {
    setResult(undefined);
    api
      .getCodeSuggestion(source)
      .then(setResult, () =>
        setResult({ state: "unavailable", message: "Couldn’t get suggestions. Try again." }),
      );
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    load();
  });
  useEffect(() => {
    if (!selected) heading.current?.focus();
  }, [selected, result]);

  const ideas = result?.state === "suggestion" ? result.suggestions : [];

  return (
    <section
      className="suggestions-pane"
      aria-label="Suggestions"
      onKeyDown={(event) => {
        if (event.defaultPrevented) return;
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        } else if (!selected) {
          const index = numberedChoice(event, ideas.length);
          if (index !== undefined) setSelected(ideas[index]);
        }
      }}
    >
      <div className="suggestions-pane__content">
        <header className="suggestions-pane__header">
          <button type="button" className="button button--secondary" onClick={onClose}>
            Back to thread
          </button>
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
        </header>
        {sourceError ? <p role="alert">Couldn’t reopen the source file.</p> : null}
        {selected ? (
          <SuggestionWorkflow
            suggestion={selected}
            plan={(request) => api.planCodeSuggestion({ ...request, source, sessionId })}
            run={(request) => api.buildCodeSuggestion({ ...request, source, sessionId })}
            onBack={() => setSelected(undefined)}
            onBuildStarted={onClose}
            onAddToDraft={(choices, plan) => {
              const intro = `Explore this suggestion at ${source.path}:${source.line}.\n\n${selected.title}\n${selected.description}`;
              const details = formatSuggestionStep(
                choices,
                plan?.state === "ready" ? plan.step : undefined,
              );
              if (plan?.state === "blocked") details.push(`Prerequisite: ${plan.prerequisite}`);
              onAddToDraft([intro, ...details].join("\n"));
            }}
          />
        ) : (
          <>
            <h1 ref={heading} tabIndex={-1}>
              Suggestions
            </h1>
            {!result ? <p role="status">Getting suggestions…</p> : null}
            {result?.state === "none" ? <p role="status">No suggestion for this code.</p> : null}
            {result?.state === "unavailable" ? <p role="alert">{result.message}</p> : null}
            {result && result.state !== "suggestion" ? (
              <button type="button" className="button button--secondary" onClick={load}>
                Retry
              </button>
            ) : null}
            <div className="suggestions-pane__choices" aria-label="Suggested ideas">
              {ideas.map((idea, index) => (
                <button
                  className="suggestions-pane__choice"
                  type="button"
                  key={idea.scope}
                  aria-keyshortcuts={String(index + 1)}
                  onClick={() => setSelected(idea)}
                >
                  <kbd aria-hidden="true">{index + 1}</kbd>
                  <span className="suggestions-pane__idea">
                    <span className="suggestions-pane__choice-scope">
                      {scopeLabels[idea.scope]}
                    </span>
                    <strong>{idea.title}</strong>
                    <span>{idea.description}</span>
                  </span>
                </button>
              ))}
            </div>
            {result?.context ? (
              <details className="suggestions-pane__context">
                <summary>Context used</summary>
                {result.context.projectGoal ? (
                  <p>Project goal · {result.context.projectGoal}</p>
                ) : null}
                {result.context.truncated ? (
                  <p>Showing the part of the selection sent to the model.</p>
                ) : null}
                <p>
                  {result.context.surroundingSource
                    ? "Selected code"
                    : result.context.fullFile
                      ? "Full file"
                      : "File excerpt"}
                </p>
                <pre>{result.context.anchor.text}</pre>
                {result.context.surroundingSource ? (
                  <>
                    <p>{result.context.fullFile ? "Full file" : "Surrounding code"}</p>
                    <pre>{result.context.surroundingSource.text}</pre>
                  </>
                ) : null}
                {result.context.relatedSource ? (
                  <>
                    <p>
                      {result.context.relatedSource.path}:{result.context.relatedSource.line}
                    </p>
                    <pre>{result.context.relatedSource.text}</pre>
                  </>
                ) : null}
              </details>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
