import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  selectSidePanel,
} from "../helpers/electron-app";

test("hovering a Rust struct shows code matches and opens the selected line", async () => {
  const profile = await makeUserDataDir();
  const workspace = await makeWorkspace("rust-reference-hover");
  await mkdir(join(workspace, "src"));
  await writeFile(join(workspace, ".gitignore"), "ignored.rs\n");
  await writeFile(join(workspace, "ignored.rs"), "fn excluded(_: GpuMesh) {}\n");
  await writeFile(
    join(workspace, "src", "mesh.rs"),
    [
      "pub struct GpuMesh {",
      "    pub vertex_buffer: u32,",
      "    pub index_buffer: u32,",
      "}",
      "",
      "pub struct Unused {",
      "    pub field: u32,",
      "}",
    ].join("\n"),
  );
  await writeFile(
    join(workspace, "src", "cube.rs"),
    [
      '// GpuMesh "',
      "use crate::mesh::GpuMesh;",
      "/* GpuMesh /* GpuMesh */ GpuMesh */",
      'const NAME: &str = r#"GpuMesh \"GpuMesh\""#;',
      "struct GpuMeshBackup;",
      "pub struct CubeScene {",
      "    mesh: Option<GpuMesh>,",
      "}",
      "fn upload() {",
      "    let mesh = GpuMesh::cube();",
      "}",
    ].join("\n"),
  );
  await writeFile(
    join(workspace, "src", "main.rs"),
    "fn main() {\n    let scene = cube::CubeScene::new();\n}\n",
  );
  const app = await launchDesktop(profile, {
    initialWorkspaces: [workspace],
    testMode: "background",
  });
  try {
    const window = await app.firstWindow();
    await createNamedThread(window, "Rust references");
    await selectSidePanel(window, "Files");
    const tree = window.getByTestId("file-workbench-tree");
    await tree.getByRole("button", { name: "src", exact: true }).click();
    await tree.getByRole("button", { name: "mesh.rs", exact: true }).click();
    const preview = window.getByTestId("file-workbench-preview");
    const card = window.getByRole("complementary", { name: "Rust matches for GpuMesh" });

    await preview.locator('[data-line="1"]').hover({ position: { x: 100, y: 6 } });
    await expect(card.locator(".file-reference-card__match")).toHaveCount(3);
    await expect(card.getByRole("button", { name: "Create task" })).toBeVisible();
    await expect(card).toContainText("use crate::mesh::GpuMesh;");
    await expect(card).toContainText("mesh: Option<GpuMesh>");
    await expect(card).toContainText("let mesh = GpuMesh::cube();");
    await expect(preview.locator("[data-reference-hover]")).toHaveCount(4);
    const initialBox = await card.boundingBox();
    await preview.locator('[data-line="2"]').hover({ position: { x: 12, y: 6 } });
    await expect(card).toBeVisible();
    expect(await card.boundingBox()).toEqual(initialBox);
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await expect(preview.locator("[data-reference-hover]")).toHaveCount(0);

    await preview.locator('[data-line="6"]').hover({ position: { x: 75, y: 6 } });
    const unused = window.getByRole("complementary", { name: "Rust matches for Unused" });
    await expect(unused.getByText("No matches found.")).toBeVisible();

    await preview.locator('[data-line="1"]').hover({ position: { x: 100, y: 6 } });
    await card.getByRole("button", { name: /mesh: Option/ }).click();
    await expect(
      window.getByTestId("file-editor-breadcrumb").locator('[aria-current="page"]'),
    ).toHaveText("cube.rs");
    await expect(preview.getByTestId("file-line-mark")).toHaveAttribute("data-line", "7");
    await expect(preview.getByTestId("file-line-mark")).toContainText("mesh: Option<GpuMesh>");
    await expect(card).toHaveCount(0);

    // Starting with main.rs in the tree requires no prior jump or open definition.
    await tree.getByRole("button", { name: "main.rs", exact: true }).click();
    const mainUse = preview.locator('[data-line="2"]').getByText("CubeScene", { exact: true });
    await mainUse.hover();
    const definition = window.getByRole("complementary", {
      name: "Rust definitions for CubeScene",
    });
    await expect(definition.getByRole("button", { name: "Build", exact: true })).toBeVisible();
    await expect(definition.getByRole("button", { name: "Maintain", exact: true })).toBeVisible();
    await definition.getByRole("button", { name: /pub struct CubeScene/ }).click();
    await expect(preview.getByTestId("file-line-mark")).toContainText("pub struct CubeScene");
    const meshUse = preview.locator('[data-line="7"]').getByText("GpuMesh", { exact: true });
    await meshUse.hover();
    await window
      .getByRole("complementary", { name: "Rust definitions for GpuMesh" })
      .getByRole("button", { name: /pub struct GpuMesh/ })
      .click();
    await expect(preview.getByTestId("file-line-mark")).toContainText("pub struct GpuMesh");
  } finally {
    await app.close();
  }
});
