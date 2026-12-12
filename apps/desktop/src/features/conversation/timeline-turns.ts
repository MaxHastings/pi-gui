import { CREATED_TASK_TAG } from "../../../contracts/code-suggestion";
import { approvedTaskText } from "../../../contracts/suggestion-prompts";
import type { TurnChangeSummary } from "../../../contracts/review";
import type {
  DisplayTimelineItem,
  TimelineTranscriptItem,
  TimelineTurnMarker,
} from "../../../contracts/timeline-types";

const MIN_WORKED_DURATION_MS = 1_000;

function isUserMessage(item: TimelineTranscriptItem | undefined): boolean {
  return item?.kind === "message" && item.role === "user";
}

/**
 * Insert "Worked for Ns" turn markers, derived purely from real message/tool
 * timestamps. A turn begins at a user message and runs until the next user
 * message; the marker sits directly above the turn's final assistant reply
 * (Codex-style), or at the end of the turn when it has no assistant reply, and
 * reports the elapsed time from the prompt to the last item of that turn.
 *
 * Durations are never fabricated: a marker is emitted only when the turn has
 * downstream work and both endpoints carry parseable timestamps spanning at
 * least one second. The turn still in progress gets no marker, since its final
 * reply is not known yet.
 *
 * Each captured turn that changed files gets a changes card at the end of that turn: after
 * the last transcript item of the turn and any rows that follow it, before the next user
 * message or extension message.
 *
 * While the last turn runs, a "Working" line is appended after everything else so it sits
 * where the newest output appears.
 */
export function buildDisplayTimelineItems(
  transcript: readonly TimelineTranscriptItem[],
  options: {
    readonly lastTurnRunning?: boolean;
    readonly runningLabel?: string;
    readonly turnChanges?: readonly TurnChangeSummary[];
  } = {},
): readonly DisplayTimelineItem[] {
  // Marker to emit immediately before the transcript item at that index.
  // Index `transcript.length` means "after the last item".
  const markersBefore = new Map<number, TimelineTurnMarker>();

  for (let start = 0; start < transcript.length; start += 1) {
    const prompt = transcript[start];
    if (!prompt || !isUserMessage(prompt)) {
      continue;
    }

    let end = start + 1;
    while (end < transcript.length && !isUserMessage(transcript[end])) {
      end += 1;
    }
    if (end === transcript.length && options.lastTurnRunning) {
      break;
    }

    const startMs = Date.parse(prompt.createdAt);
    if (Number.isNaN(startMs)) {
      continue;
    }

    let endMs: number | null = null;
    let finalReplyIndex: number | null = null;
    for (let index = start + 1; index < end; index += 1) {
      const item = transcript[index];
      if (!item) {
        continue;
      }
      if (item.kind === "message" && item.role === "assistant") {
        finalReplyIndex = index;
      }
      // An extension can post into the thread long after the run settled, and a keyed card
      // carries its latest write's time; a message steered into the run is already covered
      // by the reply that follows it.
      if (item.kind === "custom" || item.kind === "card") {
        continue;
      }
      const itemMs = Date.parse(item.createdAt);
      if (!Number.isNaN(itemMs)) {
        endMs = endMs == null ? itemMs : Math.max(endMs, itemMs);
      }
    }

    if (endMs == null || endMs - startMs < MIN_WORKED_DURATION_MS) {
      continue;
    }

    markersBefore.set(finalReplyIndex ?? end, {
      kind: "turn-marker",
      id: `turn-marker:${prompt.id}`,
      durationMs: endMs - startMs,
    });
  }

  const cardsAfter = turnChangeCardPositions(transcript, options.turnChanges ?? []);
  if (markersBefore.size === 0 && cardsAfter.size === 0 && !options.lastTurnRunning) {
    return transcript;
  }

  const result: DisplayTimelineItem[] = [];
  for (let index = 0; index <= transcript.length; index += 1) {
    const item = transcript[index];
    const marker = markersBefore.get(index);
    if (marker) {
      result.push(marker);
    }
    if (item) {
      result.push(item);
    }
    for (const { turn, task } of cardsAfter.get(index) ?? []) {
      result.push({ kind: "turn-changes", task, id: `turn-changes:${turn.checkpointId}`, turn });
    }
  }
  if (options.lastTurnRunning) {
    result.push({
      kind: "working",
      id: "working-indicator",
      label: options.runningLabel ?? "Working…",
    });
  }
  return result;
}

function turnChangeCardPositions(
  transcript: readonly TimelineTranscriptItem[],
  turnChanges: readonly TurnChangeSummary[],
) {
  const positions = new Map<number, { turn: TurnChangeSummary; task?: string }[]>();
  if (turnChanges.length === 0) return positions;
  const turnByEntry = new Map<string, TurnChangeSummary>();
  for (const turn of turnChanges)
    for (const entryId of turn.entryIds) turnByEntry.set(entryId, turn);
  const lastIndex = new Map<TurnChangeSummary, number>();
  const tasks = new Map<TurnChangeSummary, string>();
  // In a live transcript the user row has a local id until reload. Its assistant
  // reply already carries the persisted checkpoint id. A steer can start a separate
  // capture, but still belongs to the same task. Follow-ups start their own scope.
  let activeTask: string | undefined;
  transcript.forEach((item, index) => {
    if (item.kind === "summary" && item.freshContext) activeTask = undefined;
    if (item.kind !== "message") return;
    if (item.role === "user" && !item.steering) {
      activeTask = item.messageTag === CREATED_TASK_TAG ? approvedTaskText(item.text) : undefined;
    }
    const turn = turnByEntry.get(item.sourceMessageId ?? item.id);
    if (!turn) return;
    lastIndex.set(turn, index);
    if (activeTask) tasks.set(turn, activeTask);
  });
  // Cards keep the capture order when several turns end at the same row.
  for (const turn of turnChanges) {
    let index = lastIndex.get(turn);
    if (index === undefined) continue;
    while (index + 1 < transcript.length && !startsAnotherTurn(transcript[index + 1], turn)) {
      index += 1;
    }
    positions.set(index, [...(positions.get(index) ?? []), { turn, task: tasks.get(turn) }]);
  }
  return positions;

  function startsAnotherTurn(item: TimelineTranscriptItem | undefined, turn: TurnChangeSummary) {
    // A later extension message or card is not part of the turn's work, so the card stays above it.
    if (item?.kind === "custom" || item?.kind === "card") return true;
    if (item?.kind !== "message") return false;
    const owner = turnByEntry.get(item.sourceMessageId ?? item.id);
    return item.role === "user" || (owner !== undefined && owner !== turn);
  }
}
