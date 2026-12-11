import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { sessionKey, type SessionDriverEvent, type SessionRef } from "@pi-gui/session-driver";
import type { ProjectSuggestionSource } from "../../contracts/code-suggestion";
import {
  proposalPlanText,
  type Proposal,
  type ProposalAction,
  type ProposalChange,
  type ProposalResult,
  type ProposalPlan,
  type ProposalState,
} from "../../contracts/proposal";
import { readJsonWithBackup, writeFileAtomicQueued } from "../persistence/atomic-file-write";
import { proposalDigest, type InspectedEvidence } from "../platform/files/suggestion-agent-tools";
import { decodeProposalPlan, decodeProposalResult } from "./proposal-result";

interface Answer {
  readonly question: string;
  readonly answer: string;
}

export interface ProposalBasis {
  readonly context: string;
  readonly evidence: readonly InspectedEvidence[];
  readonly worktreeCommit?: string;
}

interface StoredProposal extends Proposal {
  readonly answers: readonly Answer[];
  readonly excludedTitles: readonly string[];
  readonly basis?: ProposalBasis;
}

interface Discovery {
  readonly state: ProposalResult | { readonly status: "failed"; readonly detail: string };
  readonly basis?: ProposalBasis;
}

interface Dependencies {
  readonly discover: (
    target: SessionRef,
    source: ProjectSuggestionSource,
    answers: readonly Answer[],
    excludedTitles: readonly string[],
    signal: AbortSignal,
  ) => Promise<Discovery>;
  readonly revalidate: (
    target: SessionRef,
    source: ProjectSuggestionSource,
    basis: ProposalBasis,
    separate: boolean,
  ) => Promise<{ readonly stale: string } | { readonly sourceContext: string }>;
  readonly canStart: (target: SessionRef, separate: boolean) => string | undefined;
  readonly createWorktree: (
    target: SessionRef,
    title: string,
    commit: string,
  ) => Promise<SessionRef>;
  readonly checkWorktreeEvidence: (
    target: SessionRef,
    evidence: readonly InspectedEvidence[],
  ) => Promise<boolean>;
  readonly send: (
    target: SessionRef,
    text: string,
    observer: {
      readonly onStarted: (runId: string) => void;
      readonly onInputPersisted: (runId: string, messageId: string) => void;
    },
  ) => Promise<void>;
}

export class ProposalOwner {
  private readonly threads = new Map<string, readonly StoredProposal[]>();
  private readonly listeners = new Set<(change: ProposalChange) => void>();
  private readonly discovery = new Map<string, AbortController>();
  private readonly runs = new Map<string, { origin: SessionRef; work: SessionRef }>();
  private pending = Promise.resolve();

  constructor(
    private readonly userDataDir: string,
    private readonly dependencies: Dependencies,
  ) {}

  subscribe(listener: (change: ProposalChange) => void) {
    this.listeners.add(listener);
  }

  list(target: SessionRef): Promise<readonly Proposal[]> {
    return this.serialize(async () => this.project(await this.load(target)));
  }

  act(target: SessionRef, request: ProposalAction): Promise<void> {
    return this.serialize(async () => {
      const records = await this.load(target);
      if (request.action === "discover") {
        await this.begin(target, records, this.create(request.source));
        return;
      }
      const record = records.find(({ id }) => request.id === id);
      if (!record) throw new Error("This proposal is no longer available in this thread.");
      const { state } = record;
      switch (request.action) {
        case "cancel":
          if (state.status !== "discovering") return;
          await this.replace(target, records, { ...record, state: { status: "cancelled" } });
          this.discovery.get(record.id)?.abort();
          return;
        case "another": {
          if (state.status === "discovering" || state.status === "starting") return;
          const titles = records.flatMap(({ state, source }) =>
            source.intent === record.source.intent && "plan" in state ? [state.plan.title] : [],
          );
          await this.begin(target, records, this.create(record.source, titles.slice(-20)));
          return;
        }
        case "retry":
          if (
            state.status === "stale" ||
            state.status === "start-interrupted" ||
            state.status === "work-interrupted"
          ) {
            await this.begin(target, records, this.create(record.source));
          } else if (
            ["failed", "cancelled", "interrupted", "blocked", "none"].includes(state.status)
          ) {
            await this.begin(target, records, record);
          }
          return;
        case "answer":
          if (state.status !== "question" || !state.options.includes(request.answer)) return;
          await this.begin(target, records, {
            ...record,
            answers: [
              ...record.answers,
              { question: state.question, answer: request.answer },
            ].slice(-8),
          });
          return;
        case "start":
        case "start-worktree": {
          if ((state.status !== "ready" && state.status !== "start-failed") || !record.basis)
            return;
          const separate = request.action === "start-worktree";
          if (separate && (!record.basis.worktreeCommit || ("worktree" in state && state.worktree)))
            return;
          await this.replace(target, records, {
            ...record,
            state: { status: "starting", plan: state.plan },
          });
          this.startWork(target, record, state.plan, record.basis, separate).catch(
            reportWriteError,
          );
          return;
        }
      }
    });
  }

  handleSessionEvent(event: SessionDriverEvent) {
    const runId = event.runId;
    if (!runId) return;
    let status: "completed" | "work-failed" | "stopped";
    if (event.type === "runCompleted") status = "completed";
    else if (event.type === "runFailed") status = "work-failed";
    else if (
      event.type === "sessionUpdated" &&
      event.snapshot.lastRunOutcome === "stopped" &&
      !event.snapshot.runningRunId
    )
      status = "stopped";
    else return;

    const run = this.runs.get(runId);
    if (!run || sessionKey(run.work) !== sessionKey(event.sessionRef)) return;
    this.runs.delete(runId);
    const target = run.origin;
    return this.update(target, (record) =>
      record.state.status === "running" && record.state.runId === runId
        ? {
            ...record,
            state: {
              ...record.state,
              status,
              ...(event.type === "runFailed" ? { detail: event.error.message } : {}),
            },
          }
        : undefined,
    );
  }

  private create(
    source: ProjectSuggestionSource,
    excludedTitles: readonly string[] = [],
  ): StoredProposal {
    return {
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      source,
      state: { status: "discovering" },
      answers: [],
      excludedTitles,
    };
  }

  private async begin(
    target: SessionRef,
    records: readonly StoredProposal[],
    record: StoredProposal,
  ) {
    const controller = new AbortController();
    const next = { ...record, state: { status: "discovering" as const }, basis: undefined };
    await this.replace(target, records, next);
    this.discovery.set(record.id, controller);
    this.discover(target, next, controller).catch(reportWriteError);
  }

  private async discover(target: SessionRef, record: StoredProposal, controller: AbortController) {
    let result: Discovery;
    try {
      result = await this.dependencies.discover(
        target,
        record.source,
        record.answers,
        record.excludedTitles,
        controller.signal,
      );
      const { state } = result;
      if (
        state.status === "question" &&
        record.answers.some(
          ({ question }) => question.toLowerCase() === state.question.toLowerCase(),
        )
      ) {
        result = {
          state: { status: "failed", detail: "Pi repeated a question that already had an answer." },
        };
      }
      if (
        state.status === "ready" &&
        record.excludedTitles.some(
          (title) => title.toLowerCase() === state.plan.title.toLowerCase(),
        )
      )
        result = { state: { status: "none" } };
    } catch (error) {
      result = { state: { status: "failed", detail: errorMessage(error) } };
    }
    try {
      await this.update(target, (current) =>
        current.id === record.id &&
        current.state.status === "discovering" &&
        this.discovery.get(record.id) === controller &&
        !controller.signal.aborted
          ? { ...current, ...result }
          : undefined,
      );
    } finally {
      if (this.discovery.get(record.id) === controller) this.discovery.delete(record.id);
    }
  }

  private async startWork(
    target: SessionRef,
    record: StoredProposal,
    plan: ProposalPlan,
    basis: ProposalBasis,
    separate: boolean,
  ) {
    let worktree: SessionRef | undefined;
    const updateStarting = (state: ProposalState) =>
      this.update(target, (current) =>
        current.id === record.id && current.state.status === "starting"
          ? { ...current, state: { ...state, ...(worktree ? { worktree } : {}) } }
          : undefined,
      );
    let started = false;
    try {
      const busy = this.dependencies.canStart(target, separate);
      if (busy) {
        await updateStarting({ status: "start-failed", plan, detail: busy });
        return;
      }
      const validation = await this.dependencies.revalidate(target, record.source, basis, separate);
      if ("stale" in validation) {
        await updateStarting({ status: "stale", plan, detail: validation.stale });
        return;
      }
      const unavailable = this.dependencies.canStart(target, separate);
      if (unavailable) {
        await updateStarting({ status: "start-failed", plan, detail: unavailable });
        return;
      }
      if (separate && basis.worktreeCommit) {
        worktree = await this.dependencies.createWorktree(target, plan.title, basis.worktreeCommit);
        await updateStarting({ status: "starting", plan });
        if (!(await this.dependencies.checkWorktreeEvidence(worktree, basis.evidence))) {
          await updateStarting({
            status: "stale",
            plan,
            detail:
              "The new worktree does not contain the original supporting evidence. Refresh the proposal before starting.",
          });
          return;
        }
      }
      const work = worktree ?? target;
      const text = [
        "Implement this approved proposal.",
        proposalPlanText(plan),
        validation.sourceContext,
        ...record.answers.map(({ question, answer }) => `${question} ${answer}`),
        worktree
          ? `Work in this separate checkout created from ${basis.worktreeCommit}. Follow the approved scope and report what you verified.`
          : "Use the existing conversation and current checkout. Follow the approved scope and report what you verified.",
      ]
        .filter(Boolean)
        .join("\n\n");
      await this.dependencies.send(work, text, {
        onStarted: (runId) => {
          started = true;
          this.runs.set(runId, { origin: target, work });
          updateStarting({ status: "running", plan, runId }).catch(reportWriteError);
        },
        onInputPersisted: (runId, messageId) => {
          this.update(target, (current) =>
            current.id === record.id && "runId" in current.state && current.state.runId === runId
              ? { ...current, state: { ...current.state, messageId } }
              : undefined,
          ).catch(reportWriteError);
        },
      });
      if (!started) throw new Error("Pi did not start a run.");
    } catch (error) {
      if (!started)
        await updateStarting({ status: "start-failed", plan, detail: errorMessage(error) });
    }
  }

  private update(
    target: SessionRef,
    transform: (record: StoredProposal) => StoredProposal | undefined,
  ) {
    return this.serialize(async () => {
      const records = await this.load(target);
      for (const record of records) {
        const next = transform(record);
        if (next) {
          await this.replace(target, records, next);
          break;
        }
      }
    });
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation);
    this.pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async load(target: SessionRef): Promise<readonly StoredProposal[]> {
    const key = sessionKey(target);
    const cached = this.threads.get(key);
    if (cached) return cached;
    const result = await readJsonWithBackup(this.file(target));
    if (result.corrupted && !result.recovered) throw new Error("Proposal history is unreadable.");
    const records = result.value === undefined ? [] : decodeRecords(result.value).map(interrupt);
    this.threads.set(key, records);
    return records;
  }

  private async replace(
    target: SessionRef,
    records: readonly StoredProposal[],
    next: StoredProposal,
  ) {
    const updated = records.some(({ id }) => id === next.id)
      ? records.map((record) => (record.id === next.id ? next : record))
      : [...records, next];
    await writeFileAtomicQueued(
      this.file(target),
      `${JSON.stringify({ version: 1, records: updated })}\n`,
      decodeRecords,
    );
    this.threads.set(sessionKey(target), updated);
    const change = { target, proposals: this.project(updated) };
    for (const listener of this.listeners) {
      try {
        listener(change);
      } catch (error) {
        console.error("[proposals] Could not publish proposal update", error);
      }
    }
  }

  private project(records: readonly StoredProposal[]): readonly Proposal[] {
    return records.map(({ id, createdAt, source, state, basis }) => ({
      id,
      createdAt,
      source,
      state,
      ...(basis?.worktreeCommit ? { worktreeCommit: basis.worktreeCommit } : {}),
    }));
  }

  private file(target: SessionRef) {
    return join(this.userDataDir, "proposals", `${proposalDigest(sessionKey(target))}.json`);
  }
}

function interrupt(record: StoredProposal): StoredProposal {
  switch (record.state.status) {
    case "discovering":
      return {
        ...record,
        state: { status: "interrupted", detail: "Discovery was interrupted when the app closed." },
      };
    case "starting":
      return { ...record, state: { ...record.state, status: "start-interrupted" } };
    case "running":
      return { ...record, state: { ...record.state, status: "work-interrupted" } };
    default:
      return record;
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}

function reportWriteError(error: unknown) {
  console.error("[proposals] Could not update proposal", error);
}

function decodeRecords(raw: unknown): readonly StoredProposal[] {
  if (
    !raw ||
    typeof raw !== "object" ||
    !("version" in raw) ||
    raw.version !== 1 ||
    !("records" in raw) ||
    !Array.isArray(raw.records)
  )
    throw new Error("Invalid proposal history.");
  const records: readonly unknown[] = raw.records;
  const ids = new Set<string>();
  for (const entry of records) {
    const record = entry as Partial<StoredProposal> | null;
    if (
      !record ||
      typeof record.id !== "string" ||
      ids.has(record.id) ||
      typeof record.createdAt !== "string" ||
      !Number.isFinite(Date.parse(record.createdAt)) ||
      record.source?.kind !== "project" ||
      !["next-step", "maintain"].includes(record.source.intent) ||
      !Array.isArray(record.answers) ||
      !Array.isArray(record.excludedTitles) ||
      !record.state ||
      (record.basis &&
        (typeof record.basis.context !== "string" || !Array.isArray(record.basis.evidence)))
    ) {
      throw new Error("Invalid proposal history entry.");
    }
    ids.add(record.id);
    switch (record.state.status) {
      case "ready":
      case "question":
      case "none":
      case "blocked":
        decodeProposalResult(record.state, record.source.intent === "maintain");
        break;
      case "starting":
      case "stale":
      case "start-failed":
      case "start-interrupted":
        decodeProposalPlan(record.state.plan);
        break;
      case "running":
      case "completed":
      case "stopped":
      case "work-failed":
      case "work-interrupted":
        decodeProposalPlan(record.state.plan);
        if (typeof record.state.runId !== "string") throw new Error("Invalid proposal run.");
        break;
      case "failed":
      case "interrupted":
        if (typeof record.state.detail !== "string") throw new Error("Invalid proposal status.");
        break;
      case "discovering":
      case "cancelled":
        break;
      default:
        throw new Error("Invalid proposal status.");
    }
  }
  return records as readonly StoredProposal[];
}
