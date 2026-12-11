import type { SessionRef } from "@pi-gui/session-driver/types";
import type { ProjectSuggestionSource } from "./code-suggestion";

export interface ProposalPlan {
  readonly title: string;
  readonly rationale: string;
  readonly steps: readonly string[];
  readonly verification: string;
  readonly finding?: {
    readonly confidence: "confirmed" | "hypothesis";
    readonly evidence: readonly string[];
  };
}

export type ProposalResult =
  | { readonly status: "ready"; readonly plan: ProposalPlan }
  | { readonly status: "question"; readonly question: string; readonly options: readonly string[] }
  | { readonly status: "blocked"; readonly detail: string }
  | { readonly status: "none" };

export type ProposalState =
  | ProposalResult
  | { readonly status: "discovering" | "cancelled" }
  | { readonly status: "interrupted" | "failed"; readonly detail: string }
  | {
      readonly status: "starting" | "stale" | "start-failed" | "start-interrupted";
      readonly plan: ProposalPlan;
      readonly detail?: string;
      readonly worktree?: SessionRef;
    }
  | {
      readonly status: "running" | "completed" | "stopped" | "work-failed" | "work-interrupted";
      readonly plan: ProposalPlan;
      readonly runId: string;
      readonly messageId?: string;
      readonly detail?: string;
      readonly worktree?: SessionRef;
    };

export interface Proposal {
  readonly id: string;
  readonly createdAt: string;
  readonly source: ProjectSuggestionSource;
  readonly state: ProposalState;
  readonly worktreeCommit?: string;
}

export type ProposalAction =
  | { readonly action: "discover"; readonly source: ProjectSuggestionSource }
  | {
      readonly action: "cancel" | "retry" | "another" | "start" | "start-worktree";
      readonly id: string;
    }
  | { readonly action: "answer"; readonly id: string; readonly answer: string };

export interface ProposalChange {
  readonly target: SessionRef;
  readonly proposals: readonly Proposal[];
}

export function proposalPlanText(plan: ProposalPlan): string {
  return [
    plan.title,
    plan.rationale,
    ...(plan.finding
      ? [
          `${plan.finding.confidence === "confirmed" ? "Confirmed finding" : "Hypothesis"}\n\n${plan.finding.evidence.map((item) => `- ${item}`).join("\n")}`,
        ]
      : []),
    `Plan\n\n${plan.steps.map((step) => `- ${step}`).join("\n")}`,
    `Verification\n\n${plan.verification}`,
  ].join("\n\n");
}
