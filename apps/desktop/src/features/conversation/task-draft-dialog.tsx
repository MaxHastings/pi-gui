import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  MAX_TASK_DRAFT_LENGTH,
  type PrepareTaskDraftInput,
} from "../../../contracts/code-suggestion";
import type { PiDesktopApi } from "../../../contracts/ipc";
import { trapDialogFocus } from "../../ui/dialog-focus";
import { CheckIcon, SparkIcon } from "../../ui/icons";

export function TaskDraftDialog({
  api,
  target,
  initialText = "",
  keepPriorContext = false,
  onStart,
  onClose,
}: {
  readonly api: PiDesktopApi;
  readonly initialText?: string;
  readonly keepPriorContext?: boolean;
  readonly target: PrepareTaskDraftInput;
  readonly onStart: (text: string) => Promise<void>;
  readonly onClose: () => void;
}) {
  const quote = target.source?.quote;
  const fixing = quote?.kind === "fix";
  const title = useId();
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const seed = quote?.kind === "selection" ? quote.text : initialText;
  const reviewing = Boolean(initialText);
  const oversized = initialText.length > MAX_TASK_DRAFT_LENGTH;
  // Keep a recommendation separate until a rewrite succeeds or the user chooses it.
  const [awaitingTask, setAwaitingTask] = useState(reviewing);
  const [draft, setDraft] = useState(reviewing ? "" : seed);
  const [previous, setPrevious] = useState<string>();
  const revision = useRef(0);
  const [reference, setReference] = useState(quote?.text);
  const [loading, setLoading] = useState(
    Boolean(target.source?.location || target.source?.passage),
  );
  const [referenceError, setReferenceError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"refine" | "start">();

  function refine(original: string) {
    const id = ++revision.current;
    setBusy("refine");
    setError("");
    api.prepareTaskDraft({ ...target, text: original }).then(
      (result) => {
        if (id !== revision.current) return;
        if (
          awaitingTask &&
          (!result.text ||
            result.text.trim().replace(/\s+/g, " ") === original.trim().replace(/\s+/g, " "))
        ) {
          setError(
            "Pi returned the original recommendation. Retry or use the original and edit it.",
          );
        } else if (result.text && result.text !== original) {
          setAwaitingTask(false);
          setPrevious(original);
          setDraft(result.text);
        }
        setBusy(undefined);
      },
      (failure: unknown) => {
        if (id !== revision.current) return;
        setError(describeError(failure));
        setBusy(undefined);
      },
    );
  }

  useEffect(() => {
    input.current?.focus();
    let active = true;
    if (target.source?.location || target.source?.passage) {
      api.prepareTaskDraft(target).then(
        (result) => {
          if (!active) return;
          setReference(result.reference);
          setLoading(false);
          if (target.source?.passage && result.reference) {
            setDraft(result.reference);
            refine(result.reference);
          }
        },
        (failure: unknown) => {
          if (!active) return;
          setReferenceError(describeError(failure));
          setLoading(false);
        },
      );
    } else if (oversized) {
      setError("This recommendation is too long to refine. Use the original and shorten it first.");
    } else if (seed && seed.length <= MAX_TASK_DRAFT_LENGTH) {
      refine(seed);
    }
    return () => {
      active = false;
      revision.current++;
    };
  }, [api, target, seed, oversized]);

  const instruction = fixing ? "Fix the reported problem and verify the correction.\n\n" : "";
  const limit = MAX_TASK_DRAFT_LENGTH - instruction.length;
  const tooLong = draft.length > limit;
  const preparing = awaitingTask && !error;
  const refining = preparing || busy === "refine";
  const canSubmit =
    !awaitingTask &&
    !refining &&
    !!draft.trim() &&
    !tooLong &&
    busy !== "start" &&
    !loading &&
    !referenceError;

  function start() {
    if (!canSubmit) return;
    revision.current++;
    setBusy("start");
    setError("");
    onStart(instruction + draft.trim()).then(onClose, (failure: unknown) => {
      setError(describeError(failure));
      setBusy(undefined);
      input.current?.focus();
    });
  }

  return createPortal(
    <div className="extension-dialog-backdrop">
      <form
        className="extension-dialog task-draft-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={title}
        ref={form}
        onSubmit={(event) => {
          event.preventDefault();
          start();
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && busy !== "start") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
          if (event.key === "Tab") trapDialogFocus(event, form.current);
        }}
      >
        <div className="task-draft-dialog__heading">
          <h2 id={title} className="extension-dialog__title">
            {fixing ? "Request a fix" : initialText ? "Review task" : "Create task"}
          </h2>
          <span className="task-draft-dialog__status" role="status">
            {refining ? (
              <>
                <span className="task-draft-dialog__spinner" aria-hidden="true" />
                Refining task…
              </>
            ) : previous !== undefined && !error ? (
              <>
                <CheckIcon />
                Task refined
              </>
            ) : null}
          </span>
        </div>
        <p className="extension-dialog__body">
          {keepPriorContext ? "Uses this conversation" : "Starts with fresh context"} ·{" "}
          {refining
            ? reviewing
              ? "You can review the task before it starts."
              : "Edit now to keep your own wording."
            : awaitingTask
              ? "Choose how to continue."
              : "Review the scope before starting."}
        </p>
        {fixing && <p className="extension-dialog__body">{instruction}</p>}
        {reviewing && (
          <details className="task-draft-dialog__reference">
            <summary>Original recommendation</summary>
            <pre>{initialText}</pre>
          </details>
        )}
        <textarea
          ref={input}
          className="extension-dialog__editor"
          aria-label="Task"
          placeholder={
            awaitingTask
              ? preparing
                ? "The editable task will appear here."
                : "No task prepared yet."
              : fixing
                ? "What went wrong? Describe what you expected instead."
                : "What do you want Pi to do?"
          }
          value={draft}
          maxLength={limit}
          readOnly={loading || busy === "start" || awaitingTask || (reviewing && busy === "refine")}
          onChange={(event) => {
            revision.current++;
            setBusy(undefined);
            setPrevious(undefined);
            setDraft(event.currentTarget.value);
            setError("");
          }}
        />
        {loading && (
          <p className="extension-dialog__body" role="status">
            Loading reference…
          </p>
        )}
        {reference && (
          <details className="task-draft-dialog__reference" open={!reviewing}>
            <summary>
              {reviewing
                ? "Discovery context included with task"
                : fixing
                  ? "Previous change included for context"
                  : target.source?.passage || quote
                    ? "Selected text included with task"
                    : "Reference"}
            </summary>
            <pre>{reference}</pre>
          </details>
        )}
        {tooLong && <p role="alert">Shorten this task to {limit} characters before starting.</p>}
        {(referenceError || error) && (
          <p className="settings-warning" role="alert">
            {referenceError || error}
          </p>
        )}
        <div className="extension-dialog__actions">
          {awaitingTask && error ? (
            <>
              {!oversized && (
                <button
                  type="button"
                  className="button button--secondary"
                  onClick={() => refine(initialText)}
                >
                  Retry
                </button>
              )}
              <button
                type="button"
                className="button button--ghost task-draft-dialog__refine"
                onClick={() => {
                  setAwaitingTask(false);
                  setDraft(initialText);
                  setError("");
                  input.current?.focus();
                }}
              >
                Use original
              </button>
            </>
          ) : (
            <button
              className="button button--ghost task-draft-dialog__refine"
              type="button"
              disabled={!canSubmit}
              onClick={() => refine(draft.trim())}
            >
              <SparkIcon />
              Refine
            </button>
          )}
          {previous !== undefined && (
            <button
              type="button"
              className="button"
              disabled={!!busy}
              onClick={() => {
                setDraft(previous);
                setPrevious(undefined);
                setError("");
                input.current?.focus();
              }}
            >
              {reviewing && previous === initialText ? "Use original" : "Undo"}
            </button>
          )}
          <button className="button" type="button" disabled={busy === "start"} onClick={onClose}>
            Cancel
          </button>
          <button className="button button--primary" type="submit" disabled={!canSubmit}>
            {busy === "start" ? "Starting…" : "Start task"}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}

function describeError(error: unknown): string {
  return error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, "")
    : "Couldn’t prepare the task.";
}
