import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { buildCodeSuggestionContext } from "../../electron/platform/files/code-suggestion-context";

test("a large source file contributes the enclosing definition and a bounded related test", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "pi-gui-suggestion-context-"));
  const padding = Array.from({ length: 140 }, (_, i) => `// Separate feature ${i}`);
  const declaration = "export function parseAccount(input) {";
  const anchor = "  const account = JSON.parse(input);";
  await writeFile(
    join(workspace, "accounts.js"),
    [...padding, declaration, anchor, "  return normalizeAccount(account);", "}", ...padding].join(
      "\n",
    ),
  );
  await writeFile(
    join(workspace, "accounts.test.js"),
    "import { parseAccount } from './accounts.js';\nexpect(parseAccount('{}')).toEqual({});\n",
  );

  const line = padding.length + 2;
  const context = await buildCodeSuggestionContext(workspace, {
    workspaceId: "accounts",
    path: "accounts.js",
    line,
    endLine: line,
    codeLine: anchor,
  });
  expect(context?.fullFile).toBeUndefined();
  expect(context?.anchor).toMatchObject({ line, path: "accounts.js" });
  expect(context?.anchor.text).toContain(declaration);
  expect(context?.anchor.text).toContain("return normalizeAccount(account);");
  expect(context?.anchor.text).not.toContain("Separate feature 0");
  expect(context?.relatedSource).toMatchObject({ path: "accounts.test.js" });
  expect(context?.relatedSource?.text).toContain("expect(parseAccount('{}')).toEqual({});");
});
