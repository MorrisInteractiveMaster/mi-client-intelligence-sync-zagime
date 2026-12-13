import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { DocumentReference } from "firebase-admin/firestore";
import type { Page } from "playwright";
import { key } from "../server/firestore-store";
import { approvedProjectContent, projectView, type Project } from "../src/projects/model";
import { captureBaseline } from "./workspace-baseline";
import { auditViewport } from "./viewport-audit";

/** Local synthetic portfolio, exercised via the real authenticated project-report API. */
export async function verifyClientInsights(page: Page, root: DocumentReference, origin: string, baseline: Project, evidence: string) {
  assert.equal(root.id, "synthetic-platform-browser");
  const folder = join(evidence, "intelligent");
  await mkdir(folder, { recursive: true });
  const fixture = [
    ["general", "WO1267-GEN · Regular Consulting", "", ""],
    ["financial", "WO1268-GEN · Finance Department Advisory Support", "", ""],
    ["policy", "HR Policy Review", "general", "hr"],
    ["health", "Health Consulting", "general", "health"],
    ["advisory", "Advisory Health Department", "general", "health"],
    ["cfw", "CFW Consulting", "general", "cfw"],
    ["dashboard", "Dashboard Development", "general", ""],
    ["finance", "Financial Consulting", "financial", "finance"],
    ["certification", "FMB/FNFA Certification", "financial", "finance"],
  ];
  const prefix = "briefing-";
  const membership = root.collection("memberships").doc(key("client"));
  const prior = (await membership.get()).get("projectIds");
  const batch = root.firestore.batch();
  const ids = fixture.map(([id]) => prefix + id);
  batch.update(membership, { projectIds: ids });
  for (const [index, [key, name, parent, areaId]] of fixture.entries()) {
    const id = ids[index];
    const completed = key === "policy" || key === "cfw";
    const upcoming = key === "certification";
    const date = key === "policy" ? "2026-11-12" : "2026-10-20";
    const project: Project = {
      ...baseline, id, name, published: true, status: completed ? "completed" : upcoming ? "planned" : "active",
      description: "A coordinated work plan with regular leadership updates.", internalNotes: "Private briefing detail",
      delivery: { kind: parent ? "project" : "engagement", type: "hourly", structure: 3, publishSummary: true,
        teamIds: [], managerIds: [], ...(parent && { parentId: prefix + parent }), ...(areaId && { areaId }),
        ...(completed && { completedOn: date }), ...(upcoming && { start: "2026-12-02" }),
        ...(key === "finance" && { deadline: "2026-12-01" }),
        ...(key === "health" && { blocker: { active: true, internal: "Private briefing detail", message: "Confirm the workshop date with leadership" } }),
        ...(parent && !upcoming && { manualCompletion: completed ? 100 : key === "health" ? 42 : key === "advisory" ? 88 : key === "finance" ? 78 : 55 }) },
      milestones: parent && (completed || key === "advisory") ? [{
        id: "review", title: completed ? "Recommendations delivered" : "Advisory review", visible: true, completed,
        date: completed ? date : "2026-12-09", ...(completed && { completedAt: date }),
      }] : [],
      updates: key === "health" ? [{ id: "workshop", title: "Workshop outline ready", date: "2026-11-19", body: "Agenda ready for review.", visible: true }] : [],
    };
    batch.set(root.collection("projects").doc(id), project);
    batch.set(root.collection("projectViews").doc(id), {
      ...projectView(project, 0), ...approvedProjectContent(project),
      ...(parent && { publishedActivity: ["2026-09", "2026-10", "2026-11"].map(month => ({
        month, active: !upcoming && (!completed || month < date.slice(0, 7)),
      })) }),
    });
  }
  await batch.commit();
  try {
    await page.clock.setFixedTime(new Date("2026-11-24T17:00:00Z"));
    const base = origin + "/clients/zagime";
    const capture = (name: string, fullPage = false) => page.screenshot({
      path: join(folder, "client-" + name + ".png"), animations: "disabled", fullPage,
    });
    await page.goto(base + "?month=2026-11");
    const momentum = page.getByRole("region", { name: "Delivery momentum" });
    await momentum.getByRole("button", { name: "November 2026 · 4 active of 7 projects observed" }).waitFor();
    await page.getByRole("region", { name: "Projects requiring attention" }).getByText("Health Consulting", { exact: true }).waitFor();
    assert.doesNotMatch(await page.locator("body").innerText(), /Private briefing detail/);
    for (const [width, height] of [[320, 690], [375, 812], [768, 1024], [1024, 768], [1280, 800], [1440, 900], [1920, 1080]]) {
      const theme = width === 375 || width === 1280 ? "dark" : width === 768 ? "system" : "light";
      await page.getByRole("combobox", { name: "Appearance" }).selectOption(theme);
      await auditViewport(page, "Leadership decisions", width, height, { compactSidebar: true });
      await capture("leadership-" + theme + "-" + width, width === 1440);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await captureBaseline(page, folder, "leadership", ".mi-v4-stack-list");
    await momentum.getByRole("button", { name: "Milestones completed" }).click();
    await momentum.getByRole("button", { name: "November 2026 · 1 dated milestone completions" }).waitFor();
    await momentum.scrollIntoViewIfNeeded();
    await capture("momentum");
    await momentum.getByRole("button", { name: "1 completed", exact: true }).click();
    await page.getByText("Showing 1–1 of 1 project", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Open project HR Policy Review" }).click();
    await page.getByRole("heading", { name: "HR Policy Review", level: 1 }).waitFor();
    await capture("detail");
    await page.goto(base + "/engagements/briefing-general?month=2026-11");
    const family = page.getByRole("region", { name: "Parent project insights" });
    await family.getByRole("button", { name: /^Health 2$/ }).click();
    await family.getByText("Health · 2 in progress · 0 completed").waitFor();
    await capture("parent", true);
    await captureBaseline(page, folder, "parent", ".mi-engagement-card");
    await family.getByRole("button", { name: "Open department" }).click();
    await page.getByRole("region", { name: "Department insights" }).getByText("Workshop outline ready").waitFor();
    await capture("department", true);
    await captureBaseline(page, folder, "department", ".mi-metric-strip");
    await page.goto(base + "/present?month=2026-11&chapter=12");
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("heading", { name: "Projects requiring attention" }).waitFor();
    await dialog.locator(".mi-presentation-chapter").getByText("Confirm the workshop date with leadership", { exact: true }).waitFor();
    await capture("attention-presentation");
    await dialog.press("Home");
    await dialog.press("ArrowRight");
    await dialog.getByRole("heading", { name: "Department activity" }).waitFor();
    await capture("department-presentation");
    await dialog.press("Escape");
    await page.getByRole("region", { name: "Approaching completion" }).getByRole("button", { name: /See all 2/ }).click();
    await page.getByText("Showing 1–2 of 2 projects", { exact: true }).waitFor();
  } finally {
    await membership.update({ projectIds: prior });
  }
}
