import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import { parseSuggestionPlan, parseSuggestionResponse } from "./code-suggestion-context";
import { SuggestionRepository } from "./suggestion-repository";

function defineTool<T extends TSchema>(tool: ToolDefinition<T>): ToolDefinition<T> {
  return tool;
}

export async function suggestionAgentTools(workspace: string, mode: "ideas" | "plan") {
  const { Type } = await import("typebox");
  const repository = new SuggestionRepository(workspace);
  let submitted: string | undefined;
  let count = 0;
  const evidence: string[] = [];
  const check = () => {
    if (++count > 24) throw new Error("Tool call limit reached; submit the result.");
  };
  const result = (text: string) => ({ content: [{ type: "text" as const, text }], details: {} });
  const files = defineTool({
    name: "repository_files",
    label: "List project files",
    description: "List files in the checkout.",
    parameters: Type.Object({}),
    execute: async () => {
      check();
      const paths = await repository.files();
      evidence.push("project file list");
      const listing = paths.join("\n");
      return result(
        listing.slice(0, 24000) +
          (paths.length >= 5000 || listing.length > 24000 ? "\n… [file list truncated]" : ""),
      );
    },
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
    execute: async (_id, { path, startLine, endLine, revision }) => {
      check();
      const text = await repository.read(path, startLine, endLine, revision);
      evidence.push(path);
      return result(text);
    },
  });
  const search = defineTool({
    name: "repository_search",
    label: "Search project",
    description: "Search checkout files for literal text.",
    parameters: Type.Object({ query: Type.String({ minLength: 1, maxLength: 200 }) }),
    execute: async (_id, { query }, signal) => {
      check();
      const matches = await repository.search(query, signal);
      evidence.push(`search: ${query}`);
      return result(`${matches.join("\n")}\n[Search is bounded; files or content may be omitted.]`);
    },
  });
  const git = defineTool({
    name: "repository_git",
    label: "Inspect changes",
    description:
      "Inspect status, uncommitted diff, recent commits, or one recent commit by its hexadecimal ID.",
    parameters: Type.Object({
      view: Type.Union([
        Type.Literal("status"),
        Type.Literal("diff"),
        Type.Literal("recent"),
        Type.Literal("commit"),
      ]),
      revision: Type.Optional(Type.String()),
    }),
    execute: async (_id, { view, revision }) => {
      check();
      const text = await repository.git(view, revision);
      evidence.push(`git ${view}`);
      return result(text);
    },
  });
  const ideas = defineTool({
    name: "submit_suggestions",
    label: "Submit suggestions",
    description: "Submit up to three suggestions, or an empty list.",
    parameters: Type.Object({
      suggestions: Type.Array(
        Type.Object({
          title: Type.String({ minLength: 1, maxLength: 120 }),
          description: Type.String({ minLength: 1, maxLength: 500 }),
        }),
        { maxItems: 3 },
      ),
    }),
    execute: async (_id, value) => {
      const text = JSON.stringify(value.suggestions);
      parseSuggestionResponse(text, false, {});
      submitted = text;
      return result("Suggestions accepted.");
    },
  });
  const plan = defineTool({
    name: "submit_plan",
    label: "Submit plan",
    description: "Submit a ready plan, question, or blocked prerequisite.",
    parameters: Type.Object({
      state: Type.Union([Type.Literal("ready"), Type.Literal("question"), Type.Literal("blocked")]),
      step: Type.Optional(
        Type.Object({
          outcome: Type.String(),
          work: Type.String(),
          verify: Type.String(),
          assumption: Type.Optional(Type.String()),
        }),
      ),
      question: Type.Optional(Type.String()),
      options: Type.Optional(Type.Array(Type.String(), { minItems: 2, maxItems: 3 })),
      prerequisite: Type.Optional(Type.String()),
    }),
    execute: async (_id, value) => {
      const text = JSON.stringify(value);
      parseSuggestionPlan(text, []);
      submitted = text;
      return result("Plan accepted.");
    },
  });
  return {
    tools: [files, read, search, git, mode === "ideas" ? ideas : plan],
    submission: () => submitted,
    evidence: () => [...new Set(evidence)],
  };
}
