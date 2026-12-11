import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sessionKey, type SessionSnapshot, type SessionRef } from "@pi-gui/session-driver";
import type {
  PrepareTaskDraftInput,
  ProjectSuggestionSource,
} from "../../../contracts/code-suggestion";
import type { PiDesktopApi } from "../../../contracts/ipc";
import {
  discoveryReference,
  latestSuggestionTurn,
  type SuggestionAction,
} from "../../../contracts/suggestion-turn";
import type { TimelineTranscriptItem } from "../../../contracts/timeline-types";
import { TaskDraftDialog } from "./task-draft-dialog";

export function useSuggestionActions(
  api: PiDesktopApi | undefined,
  target: SessionRef | null,
  transcript: readonly TimelineTranscriptItem[],
  jumpToLatest: () => void,
  active: boolean,
  session: Pick<SessionSnapshot, "status" | "lastRunOutcome"> | null | undefined,
  keepPriorContext: boolean,
  unavailable: boolean,
) {
  const running = session?.status === "running";
  const outcome = session?.lastRunOutcome;
  const suggestion = useMemo(
    () => (unavailable ? undefined : latestSuggestionTurn(transcript, outcome)),
    [unavailable, transcript, outcome],
  );
  const key = target ? sessionKey(target) : undefined;
  const pending = useRef(new Set<string>());
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const reveal = useRef<{ key: string; lastId: string | undefined } | undefined>(undefined);
  const [failure, setFailure] = useState<{ key: string; detail: string }>();
  const [taskDraft, setTaskDraft] = useState<PrepareTaskDraftInput & { initialText?: string }>();
  const lastId = transcript.at(-1)?.id;
  useEffect(() => {
    const request = reveal.current;
    if (request && request.key === key && request.lastId !== lastId) {
      reveal.current = undefined;
      jumpToLatest();
    }
  }, [jumpToLatest, key, lastId]);
  useEffect(() => {
    setTaskDraft(undefined);
  }, [active, key, running]);

  const send = useCallback(
    (action: SuggestionAction) => {
      if (!target || !api || !key || pending.current.has(key))
        return Promise.reject(new Error("Wait for the current request to finish."));
      pending.current.add(key);
      setPendingKeys(new Set(pending.current));
      reveal.current = { key, lastId };
      setFailure(undefined);
      return api
        .sendSuggestion(target, action)
        .finally(() => {
          pending.current.delete(key);
          setPendingKeys(new Set(pending.current));
        })
        .catch((error: unknown) => {
          if (reveal.current?.key === key) reveal.current = undefined;
          throw error;
        });
    },
    [api, key, lastId, target],
  );
  const act = useCallback(
    (action: SuggestionAction) => {
      if (!key) return;
      send(action).catch((error: unknown) => {
        setFailure({
          key,
          detail:
            error instanceof Error
              ? error.message.replace(/^Error invoking remote method .*?: Error: /, "")
              : "Couldn’t send this suggestion request.",
        });
      });
    },
    [send, key],
  );
  const open = useCallback(
    (source: ProjectSuggestionSource) => {
      const { intent } = source;
      if (intent === "create-task") {
        if (active && target && key && !pending.current.has(key)) {
          setTaskDraft({
            ...target,
            source: { location: source.location, passage: source.passage, quote: source.quote },
          });
        }
      } else {
        act({ action: "discover", source: { ...source, intent } });
      }
    },
    [act, active, key, target],
  );
  return {
    act,
    review: (initialText: string) => {
      if (!target) return;
      const text = discoveryReference(transcript);
      setTaskDraft({
        ...target,
        initialText,
        source: text ? { quote: { kind: "discovery", text } } : undefined,
      });
    },
    open,
    suggestion,
    pending: unavailable || (key !== undefined && pendingKeys.has(key)),
    error: failure?.key === key ? failure?.detail : undefined,
    taskDialog:
      api &&
      active &&
      !running &&
      taskDraft &&
      target &&
      taskDraft.workspaceId === target.workspaceId &&
      taskDraft.sessionId === target.sessionId ? (
        <TaskDraftDialog
          api={api}
          target={taskDraft}
          initialText={taskDraft.initialText}
          keepPriorContext={keepPriorContext}
          onClose={() => setTaskDraft((current) => (current === taskDraft ? undefined : current))}
          onStart={(text) => send({ action: "create-task", source: taskDraft.source ?? {}, text })}
        />
      ) : null,
  };
}
