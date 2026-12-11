import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  MAX_TASK_DRAFT_LENGTH,
  type PrepareTaskDraftInput,
} from "../../../contracts/code-suggestion";
import type { PiDesktopApi } from "../../../contracts/ipc";
import { trapDialogFocus } from "../../ui/dialog-focus";
import { SparkIcon } from "../../ui/icons";

export function TaskDraftDialog({
  api,
  target,
  onStart,
  onClose,
}: {
  readonly api: PiDesktopApi;
  readonly target: PrepareTaskDraftInput;
  readonly onStart: (text: string) => Promise<void>;
  readonly onClose: () => void;
}) {
  const title = useId();
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState("");
  const [reference, setReference] = useState<string>();
  const [loading, setLoading] = useState(
    Boolean(target.source?.location || target.source?.passage),
  );
  const [referenceError, setReferenceError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"refine" | "start">();

  useEffect(() => {
    input.current?.focus();
  }, []);

  useEffect(() => {
    if (!target.source?.location && !target.source?.passage) return;
    let active = true;
    api.prepareTaskDraft(target).then(
      (result) => {
        if (!active) return;
        setReference(result.reference);
        setLoading(false);
      },
      (failure: unknown) => {
        if (!active) return;
        setReferenceError(describeError(failure));
        setLoading(false);
      },
    );
    return () => {
      active = false;
    };
  }, [api, target]);

  const canSubmit = !!draft.trim() && !busy && !loading && !referenceError;

  function run(action: "refine" | "start") {
    if (!canSubmit) return;
    setBusy(action);
    setError("");
    const text = draft.trim();
    const request =
      action === "start"
        ? Promise.resolve()
            .then(() => onStart(text))
            .then(onClose)
        : api.prepareTaskDraft({ ...target, text }).then((result) => {
            if (result.text) setDraft(result.text);
            setReference(result.reference);
          });
    request
      .catch((failure: unknown) => setError(describeError(failure)))
      .finally(() => {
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
          run("start");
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
        <h2 id={title} className="extension-dialog__title">
          Create task
        </h2>
        <textarea
          ref={input}
          className="extension-dialog__editor"
          aria-label="Task"
          placeholder="What do you want Pi to do?"
          value={draft}
          maxLength={MAX_TASK_DRAFT_LENGTH}
          readOnly={!!busy}
          onChange={(event) => {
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
          <details className="task-draft-dialog__reference" open>
            <summary>Reference</summary>
            <pre>{reference}</pre>
          </details>
        )}
        {(referenceError || error) && (
          <p className="settings-warning" role="alert">
            {referenceError || error}
          </p>
        )}
        <div className="extension-dialog__actions">
          <button
            className="button button--ghost task-draft-dialog__refine"
            type="button"
            disabled={!canSubmit}
            onClick={() => run("refine")}
          >
            <SparkIcon />
            {busy === "refine" ? "Refining…" : "Refine"}
          </button>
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
