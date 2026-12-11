import type { ProposalPlan, ProposalResult } from "../../contracts/proposal";

function text(raw: unknown, max: number): string {
  if (typeof raw !== "string" || !raw.trim() || raw.length > max) {
    throw new Error("The model returned incomplete or oversized proposal text.");
  }
  return raw.trim();
}

function list(raw: unknown, min: number, max: number, length: number): readonly string[] {
  if (!Array.isArray(raw) || raw.length < min || raw.length > max) {
    throw new Error("The model returned an invalid proposal list.");
  }
  return (raw as unknown[]).map((entry) => text(entry, length));
}

export function decodeProposalPlan(raw: unknown): ProposalPlan {
  if (!raw || typeof raw !== "object") throw new Error("Missing proposal plan.");
  const value = raw as Record<string, unknown>;
  const finding = value.finding as Record<string, unknown> | undefined;
  const plan = {
    title: text(value.title, 100),
    rationale: text(value.rationale, 500),
    steps: list(value.steps, 1, 4, 300),
    verification: text(value.verification, 400),
  };
  if (!finding) return plan;
  if (finding.confidence !== "confirmed" && finding.confidence !== "hypothesis") {
    throw new Error("The maintenance finding needs a confidence level.");
  }
  return {
    ...plan,
    finding: { confidence: finding.confidence, evidence: list(finding.evidence, 1, 4, 350) },
  };
}

export function decodeProposalResult(raw: unknown, maintain: boolean): ProposalResult {
  if (!raw || typeof raw !== "object") throw new Error("The model did not submit a proposal.");
  const value = raw as Record<string, unknown>;
  switch (value.status) {
    case "ready": {
      const plan = decodeProposalPlan(value.plan);
      if (maintain && !plan.finding)
        throw new Error("The maintenance proposal is missing evidence.");
      return { status: "ready", plan };
    }
    case "question": {
      const options = list(value.options, 2, 4, 150);
      if (new Set(options.map((option) => option.toLowerCase())).size !== options.length) {
        throw new Error("A proposal question needs distinct answers.");
      }
      return { status: "question", question: text(value.question, 350), options };
    }
    case "blocked":
      return { status: "blocked", detail: text(value.detail, 500) };
    case "none":
      return { status: "none" };
    default:
      throw new Error("The model submitted an unknown proposal status.");
  }
}
