import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { SessionRef } from "@pi-gui/session-driver/types";
import type { PiDesktopApi } from "../../../contracts/ipc";
import type { ProjectSuggestionSource } from "../../../contracts/code-suggestion";
import { proposalPlanText, type Proposal, type ProposalAction } from "../../../contracts/proposal";

const EMPTY: readonly Proposal[] = [];

export function useProposals({
  api,
  target,
  setComposerDraft,
  composerDraftRef,
  focusComposer,
  editingQueue,
}: {
  readonly api: PiDesktopApi | undefined;
  readonly target: SessionRef | null;
  readonly setComposerDraft: (text: string) => void;
  readonly composerDraftRef: RefObject<string>;
  readonly focusComposer: () => void;
  readonly editingQueue: boolean;
}) {
  const [result, setResult] = useState<{ target: SessionRef; proposals: readonly Proposal[] }>();
  const [failure, setFailure] = useState<{ target: SessionRef; detail: string }>();
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!target || !api) return;
    let active = true;
    let receivedUpdate = false;
    const unsubscribe = api.onProposalsChanged((change) => {
      if (
        change.target.workspaceId !== target.workspaceId ||
        change.target.sessionId !== target.sessionId
      )
        return;
      receivedUpdate = true;
      setResult({ target, proposals: change.proposals });
      setFailure(undefined);
    });
    api.listProposals(target).then(
      (proposals) => {
        if (active && !receivedUpdate) {
          setResult({ target, proposals });
          setFailure(undefined);
        }
      },
      (error: unknown) => {
        if (active && !receivedUpdate) setFailure({ target, detail: describeError(error) });
      },
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [api, target, reload]);

  const current = result && result.target === target ? result.proposals : EMPTY;
  const error = failure?.target === target ? failure.detail : undefined;
  const pendingReveal = useRef<{ target: SessionRef; count: number } | null>(null);
  const act = useCallback(
    (action: ProposalAction) => {
      if (!target || !api) return;
      const createsRow =
        action.action === "discover" ||
        action.action === "another" ||
        (action.action === "retry" &&
          current.some(
            ({ id, state }) =>
              id === action.id &&
              (state.status === "stale" ||
                state.status === "start-interrupted" ||
                state.status === "work-interrupted"),
          ));
      if (createsRow) pendingReveal.current = { target, count: current.length };
      api.proposalAction(target, action).catch((error: unknown) => {
        setFailure({ target, detail: describeError(error) });
      });
    },
    [api, target, current],
  );

  const revealNewRow = useCallback(
    (jumpToLatest: () => void) => {
      const reveal = pendingReveal.current;
      if (!reveal) return;
      if (reveal.target !== target || error) pendingReveal.current = null;
      else if (current.length > reveal.count) {
        pendingReveal.current = null;
        jumpToLatest();
      }
    },
    [error, current, target],
  );

  const open = useCallback(
    (source: ProjectSuggestionSource) => act({ action: "discover", source }),
    [act],
  );
  const discuss = (proposal: Proposal) => {
    if (editingQueue) return;
    const { state, source } = proposal;
    const context =
      "plan" in state
        ? proposalPlanText(state.plan)
        : state.status === "question"
          ? state.question
          : state.status === "blocked"
            ? state.detail
            : "";
    const reference = source.location
      ? `Source: ${source.location.path}${source.location.kind === "code" ? `:${source.location.line}` : ""}\n\n`
      : "";
    const discussion = `Let’s discuss this proposal before starting work.\n\n${reference}${context}`;
    const draft = composerDraftRef.current;
    setComposerDraft(draft ? `${draft}\n\n${discussion}` : discussion);
    focusComposer();
  };

  return {
    act,
    open,
    discuss,
    editingQueue,
    revealNewRow,
    proposals: current,
    error,
    retry: () => setReload((value) => value + 1),
  };
}

function describeError(error: unknown) {
  return error instanceof Error
    ? error.message.replace(/^Error invoking remote method .*?: Error: /, "")
    : "Couldn’t load proposals.";
}
