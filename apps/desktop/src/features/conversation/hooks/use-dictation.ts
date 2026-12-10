import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent } from "react";
import type { DictationEvent } from "../../../../contracts/dictation";

type Phase = "starting" | "preparing" | "recording" | "stopping";
const BAR_COUNT = 30;
const quiet = Array<number>(BAR_COUNT).fill(0);

export function useDictation(
  draft: string,
  writeDraft: (draft: string) => void,
  sendDraft: (draft: string) => void,
) {
  const api = window.piApp;
  const [available, setAvailable] = useState(false);
  const [phase, setPhase] = useState<Phase | null>(null);
  const [transcript, setTranscript] = useState("");
  const [levels, setLevels] = useState(quiet);
  const [error, setError] = useState<string>();
  const active = useRef<{ id: string; transcript: string; finish?: "keep" | "send" } | undefined>(
    undefined,
  );

  const onEvent = useEffectEvent((event: DictationEvent) => {
    const run = active.current;
    if (!run || run.id !== event.id) return;
    switch (event.type) {
      case "preparing":
      case "recording":
        setPhase(event.type);
        break;
      case "text":
        run.transcript = event.value;
        setTranscript(event.value);
        break;
      case "level":
        setLevels((previous) => [...previous.slice(1), event.value]);
        break;
      case "done":
        active.current = undefined;
        const finalDraft = withTranscript(draft, run.transcript);
        if (finalDraft !== draft) writeDraft(finalDraft);
        if (run.finish === "send" && finalDraft.trim()) sendDraft(finalDraft);
        setTranscript("");
        setPhase(null);
        break;
      case "error":
        active.current = undefined;
        if (event.keepDraft && run.transcript.trim())
          writeDraft(withTranscript(draft, run.transcript));
        setPhase(null);
        setTranscript("");
        setError(event.message);
        break;
    }
  });

  useEffect(() => {
    if (!api) return;
    let unmounted = false;
    void api
      .dictationAvailable()
      .then((value) => {
        if (!unmounted) setAvailable(value);
      })
      .catch(() => {});
    const unsubscribe = api.subscribeDictation((event) => onEvent(event));
    return () => {
      unmounted = true;
      unsubscribe();
      const run = active.current;
      active.current = undefined;
      if (run) void api.endDictation(run.id, false).catch(() => {});
    };
  }, [api]);

  function cancel() {
    const run = active.current;
    if (!api || !run) return;
    active.current = undefined;
    setPhase(null);
    setTranscript("");
    void api.endDictation(run.id, false).catch(() => {});
  }

  function finish(action: "keep" | "send") {
    const run = active.current;
    if (!api || !run || phase !== "recording" || run.finish) return;
    run.finish = action;
    setPhase("stopping");
    void api.endDictation(run.id, true).catch(() => {
      if (active.current !== run) return;
      cancel();
      setError("Couldn’t finish dictation.");
    });
  }

  function toggle() {
    if (!available || !api) return;
    if (active.current) {
      finish("keep");
      return;
    }
    const session = { id: crypto.randomUUID(), transcript: "" };
    active.current = session;
    setLevels(quiet);
    setError(undefined);
    setTranscript("");
    setPhase("starting");
    void api.startDictation(session.id).catch((cause: unknown) => {
      if (active.current !== session) return;
      active.current = undefined;
      setPhase(null);
      setTranscript("");
      setError(cause instanceof Error ? cause.message : "Couldn’t start dictation.");
    });
  }

  // Route keys from this composer only, so a shortcut cannot capture audio from another panel.
  function handleShortcut(event: KeyboardEvent<HTMLDivElement>): void {
    if (!available || event.nativeEvent.isComposing) return;
    if (active.current && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancel();
      return;
    }
    if (
      (active.current || event.repeat) &&
      event.key === "Enter" &&
      event.metaKey &&
      !event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) finish("send");
      return;
    }
    if (
      event.metaKey &&
      event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      event.key.toLowerCase() === "d"
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) toggle();
      return;
    }
  }

  const preview = phase ? withTranscript(draft, transcript) : draft;
  return { available, phase, preview, levels, error, toggle, cancel, handleShortcut };
}

function withTranscript(draft: string, transcript: string): string {
  const speech = transcript.trim();
  if (!speech) return draft;
  return draft + (draft && !/\s$/.test(draft) ? " " : "") + speech;
}
