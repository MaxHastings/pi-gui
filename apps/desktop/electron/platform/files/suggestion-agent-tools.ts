import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import { createHash } from "node:crypto";
import type { ProposalResult } from "../../../contracts/proposal";
import { decodeProposalResult } from "../../proposals/proposal-result";
import { SuggestionRepository } from "./suggestion-repository";

function defineTool<T extends TSchema>(tool: ToolDefinition<T>): ToolDefinition<T> {
  return tool;
}

export type Inspection =
  | { readonly tool: "files" }
  | {
      readonly tool: "read";
      readonly path: string;
      readonly startLine?: number;
      readonly endLine?: number;
      readonly revision?: string;
    }
  | { readonly tool: "search"; readonly query: string }
  | {
      readonly tool: "git";
      readonly view: "status" | "diff" | "recent" | "commit";
      readonly revision?: string;
    };

export interface InspectedEvidence {
  readonly request: Inspection;
  readonly digest: string;
}

export function proposalDigest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

async function inspect(
  repository: SuggestionRepository,
  request: Inspection,
  signal?: AbortSignal,
) {
  switch (request.tool) {
    case "files": {
      const paths = await repository.files();
      const listing = paths.join("\n");
      return (
        listing.slice(0, 24000) +
        (paths.length >= 5000 || listing.length > 24000 ? "\n… [file list truncated]" : "")
      );
    }
    case "read":
      return repository.read(request.path, request.startLine, request.endLine, request.revision);
    case "search": {
      const matches = await repository.search(request.query, signal);
      return `${matches.join("\n")}\n[Search is bounded; files or content may be omitted.]`;
    }
    case "git":
      return repository.git(request.view, request.revision);
  }
}

export async function evidenceMatches(
  workspace: string,
  evidence: readonly InspectedEvidence[],
  signal: AbortSignal,
) {
  const repository = new SuggestionRepository(workspace);
  for (const { request, digest } of evidence) {
    signal.throwIfAborted();
    if (proposalDigest(await inspect(repository, request, signal)) !== digest) return false;
  }
  return true;
}

export async function suggestionAgentTools(workspace: string, maintain: boolean) {
  const { Type } = await import("typebox");
  const repository = new SuggestionRepository(workspace);
  let submission: ProposalResult | undefined;
  let count = 0;
  const evidence: InspectedEvidence[] = [];
  const result = (text: string) => ({ content: [{ type: "text" as const, text }], details: {} });
  const readEvidence = async (request: Inspection, signal?: AbortSignal) => {
    if (++count > 6) throw new Error("Tool call limit reached; submit the result.");
    signal?.throwIfAborted();
    const text = await inspect(repository, request, signal);
    evidence.push({ request, digest: proposalDigest(text) });
    return result(text);
  };
  const files = defineTool({
    name: "repository_files",
    label: "List project files",
    description: "List files in the checkout.",
    parameters: Type.Object({}),
    execute: (_id, _args, signal) => readEvidence({ tool: "files" }, signal),
  });
  const read = defineTool({
    name: "repository_read",
    label: "Read project file",
    description: "Read a file or line range from the checkout, or from a commit by hexadecimal ID.",
    parameters: Type.Object({
      path: Type.String({ minLength: 1, maxLength: 1000 }),
      startLine: Type.Optional(Type.Integer({ minimum: 1 })),
      endLine: Type.Optional(Type.Integer({ minimum: 1 })),
      revision: Type.Optional(Type.String()),
    }),
    execute: (_id, request, signal) => readEvidence({ tool: "read", ...request }, signal),
  });
  const search = defineTool({
    name: "repository_search",
    label: "Search project",
    description: "Search checkout files for literal text.",
    parameters: Type.Object({ query: Type.String({ minLength: 1, maxLength: 200 }) }),
    execute: (_id, request, signal) => readEvidence({ tool: "search", ...request }, signal),
  });
  const git = defineTool({
    name: "repository_git",
    label: "Inspect changes",
    description: "Inspect status, diff, recent commits, or a commit by its hexadecimal ID.",
    parameters: Type.Object({
      view: Type.Union([
        Type.Literal("status"),
        Type.Literal("diff"),
        Type.Literal("recent"),
        Type.Literal("commit"),
      ]),
      revision: Type.Optional(Type.String()),
    }),
    execute: (_id, request, signal) => readEvidence({ tool: "git", ...request }, signal),
  });
  const submit = defineTool({
    name: "submit_proposal",
    label: "Submit proposal",
    description:
      "Finish discovery by submitting one ready proposal, a question, a blocked prerequisite, or no useful result. Call this on its own when ready.",
    parameters: Type.Object({
      status: Type.Union([
        Type.Literal("ready"),
        Type.Literal("question"),
        Type.Literal("blocked"),
        Type.Literal("none"),
      ]),
      plan: Type.Optional(
        Type.Object({
          title: Type.String({ maxLength: 100 }),
          rationale: Type.String({ maxLength: 500 }),
          steps: Type.Array(Type.String({ maxLength: 300 }), { minItems: 1, maxItems: 4 }),
          verification: Type.String({ maxLength: 400 }),
          finding: Type.Optional(
            Type.Object({
              confidence: Type.Union([Type.Literal("confirmed"), Type.Literal("hypothesis")]),
              evidence: Type.Array(Type.String({ maxLength: 350 }), { minItems: 1, maxItems: 4 }),
            }),
          ),
        }),
      ),
      question: Type.Optional(Type.String({ maxLength: 350 })),
      options: Type.Optional(
        Type.Array(Type.String({ maxLength: 150 }), { minItems: 2, maxItems: 4 }),
      ),
      detail: Type.Optional(Type.String({ maxLength: 500 })),
    }),
    execute: async (_id, value) => {
      submission = decodeProposalResult(value, maintain);
      return { ...result("Proposal accepted."), terminate: true };
    },
  });
  return {
    tools: [files, read, search, git, submit],
    submission: () => submission,
    evidence: () => evidence.slice(),
  };
}
