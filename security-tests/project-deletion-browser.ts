import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { DocumentReference } from "firebase-admin/firestore";
import type { Page } from "playwright";
import { projectView, type Project } from "../src/projects/model";
import { auditViewport } from "./viewport-audit";

export async function verifyProjectDeletion(
  page: Page, root: DocumentReference, protectedProject: Project, route: (path: string) => string, evidence: string,
) {
  const folder = join(evidence, "intelligent");
  await mkdir(folder, { recursive: true });
  const draft: Project = {
    ...protectedProject, id: "unused-parent-test", published: false, name: "Community planning rehearsal",
    status: "planned", workOrderReference: "Internal rehearsal",
    delivery: { kind: "engagement", type: "hourly", structure: 2, teamIds: [], managerIds: [] },
  };
  const record = root.collection("projects").doc(draft.id);
  const view = root.collection("projectViews").doc(draft.id);
  await root.firestore.batch().create(record, draft).create(view, projectView(draft, 0)).commit();
  const dialog = page.getByRole("dialog", { name: "Review permanent deletion" });
  const confirm = dialog.getByRole("button", { name: "Delete permanently" });
  const open = page.getByRole("button", { name: "Delete project", exact: true });
  const capture = async (name: string) => {
    for (const [width, height, colorScheme] of [[1440, 900, "light"], [375, 812, "dark"], [320, 568, "dark"]] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await auditViewport(page, name, width, height);
      assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
      // The global Nordic form rule otherwise places dark-mode text on an ivory card.
      assert.equal(await dialog.locator("form").evaluate(node => getComputedStyle(node).backgroundColor), "rgba(0, 0, 0, 0)");
      if (width > 320) await page.screenshot({ path: join(folder, name + "-" + colorScheme + "-" + width + ".png"), animations: "disabled" });
    }
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1440, height: 1000 });
  };
  await page.goto(route("/workspace/project-management/" + protectedProject.id));
  await open.click();
  await dialog.getByText("Protected from deletion").waitFor();
  await dialog.getByRole("link", { name: "Open Time Allocation" }).waitFor();
  assert.equal(await confirm.count(), 0);
  await capture("protected-dependencies");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.ok(await open.evaluate(node => document.activeElement === node));

  await page.goto(route("/workspace/projects/" + draft.id));
  await open.click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.goto(route("/workspace/projects"));
  await page.getByRole("button", { name: "Delete project " + draft.name }).click();
  const input = dialog.getByLabel("Type the exact project name");
  await input.fill(draft.name.toLowerCase());
  assert.ok(await confirm.isDisabled());
  await input.fill(draft.name);
  assert.ok(await confirm.isEnabled());
  await capture("permanent-deletion");
  await confirm.click();
  await page.getByText("Project permanently deleted.", { exact: true }).waitFor();
  await page.waitForLoadState("networkidle");
  assert.equal(await page.getByText(draft.name, { exact: true }).count(), 0);
  assert.deepEqual((await record.get()).data(), { purged: true });
  assert.deepEqual((await view.get()).data(), { purged: true });
}
