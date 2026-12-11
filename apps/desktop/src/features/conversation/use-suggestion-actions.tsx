import { useCallback, useEffect, useRef, useState } from "react";
import { sessionKey, type SessionRef } from "@pi-gui/session-driver";
import type {
  PrepareTaskDraftInput,
  ProjectSuggestionSource,
} from "../../../contracts/code-suggestion";
import type { PiDesktopApi } from "../../../contracts/ipc";
import type { SuggestionAction } from "../../../contracts/suggestion-turn";
import type { TimelineTranscriptItem } from "../../../contracts/timeline-types";
import { TaskDraftDialog } from "./task-draft-dialog";

export function useSuggestionActions(
  api: PiDesktopApi | undefined,
  target: SessionRef | null,
  transcript: readonly TimelineTranscriptItem[],
  jumpToLatest: () => void,
  active: boolean,
) {
  const key = target ? sessionKey(target) : undefined;
  const pending = useRef(new Set<string>());
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const reveal = useRef<{ key: string; lastId: string | undefined } | undefined>(undefined);
  const [failure, setFailure] = useState<{ key: string; detail: string }>();
  const [taskDraft, setTaskDraft] = useState<PrepareTaskDraftInput>();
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
  }, [active, key]);

  const act = useCallback(
    (action: SuggestionAction) => {
      if (!target || !api || !key || pending.current.has(key)) return;
      pending.current.add(key);
      setPendingKeys(new Set(pending.current));
      reveal.current = { key, lastId };
      setFailure(undefined);
      api
        .sendSuggestion(target, action)
        .finally(() => {
          pending.current.delete(key);
          setPendingKeys(new Set(pending.current));
        })
        .catch((error: unknown) => {
          if (reveal.current?.key === key) reveal.current = undefined;
          setFailure({
            key,
            detail:
              error instanceof Error
                ? error.message.replace(/^Error invoking remote method .*?: Error: /, "")
                : "Couldn’t send this suggestion request.",
          });
        });
    },
    [api, key, lastId, target],
  );
  const open = useCallback(
    (source: ProjectSuggestionSource) => {
      const { intent } = source;
      if (intent === "create-task") {
        if (active && target && key && !pending.current.has(key)) {
          setTaskDraft({
            ...target,
            source: { location: source.location, passage: source.passage },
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
    open,
    pending: key !== undefined && pendingKeys.has(key),
    error: failure?.key === key ? failure?.detail : undefined,
    taskDialog:
      api &&
      active &&
      taskDraft &&
      target &&
      taskDraft.workspaceId === target.workspaceId &&
      taskDraft.sessionId === target.sessionId ? (
        <TaskDraftDialog
          api={api}
          target={taskDraft}
          onClose={() => setTaskDraft((current) => (current === taskDraft ? undefined : current))}
          onStart={(text) => {
            act({ action: "create-task", source: taskDraft.source ?? {}, text });
            return Promise.resolve();
          }}
        />
      ) : null,
  };
}
