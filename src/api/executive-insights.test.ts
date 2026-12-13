import { test } from "node:test";
import assert from "node:assert/strict";
import type { Project, ProjectReport } from "../projects/model";
import { observePublication, publishedActivity } from "../../server/published-activity";
import { clientDelivery } from "./client-delivery";
import { deliveryInsights } from "./executive-insights";
import { explorerResults } from "./project-explorer";
import { publishedProjectCsv } from "./report-csv";

const asOf = "2026-11-25";
function fixture(): ProjectReport {
  const projects = ["north", "south", "policy", "finance", "review", "consulting", "training", "advisory", "planning"].map(
    (id): ProjectReport["projects"][number] => ({
      id, name: id, schemaVersion: 2, status: ["policy", "review", "planning"].includes(id) ? "completed" : "active", seconds: 0,
      lifetimeSeconds: 0, description: "", progress: 0, plan: { basis: "monthly", targetSeconds: 0 },
      ...(id === "consulting" && { milestones: [
        { title: "Workshop", completed: false, id: "w", date: "2026-11-28" },
        { title: "Closed", completed: true, id: "c", date: "2026-11-17", completedAt: "2026-10-16" },
        { title: "Missing date", completed: true, id: "u", date: "2026-11-20" },
        { title: "Deferred", completed: false, status: "waived", id: "d", date: "2026-11-18" },
      ] }),
    }));
  return {
    projects, tenant: { name: "Synthetic", id: "test" }, month: "2026-11", totalSeconds: 0,
    hierarchy: {
      north: { kind: "engagement" }, south: { kind: "engagement" },
      policy: { parentId: "north", completedOn: "2026-11-12", completion: 100 },
      finance: { parentId: "south", completion: 72, deadline: "2026-12-01" },
      review: { parentId: "north", completedOn: "2026-10-01" },
      consulting: { parentId: "north", completion: 88, publishedActivity: [
        { month: "2026-08", active: true }, { month: "2026-10", active: false },
      ], activityDates: ["2026-10-15", "2026-11-26"] },
      training: { parentId: "south", start: "2026-12-10" },
      advisory: { parentId: "north", blocker: { active: true, message: "Materials pending" } },
      planning: { parentId: "north", completedOn: "2026-11-05" },
    },
    portfolio: {
      areas: ["hr", "finance"].map((id, order) => ({ id, order, name: id, description: "", visible: true })),
      placements: projects.map(({ id }) => ({ id, areaId: id === "finance" ? "finance" : "hr", engagementId: "", start: "", target: "", archived: false })),
      directory: [], engagements: [], history: [], narrative: "", action: "",
    },
  };
}

test("executive insights count authorized delivery projects once and match the explorer and CSV", () => {
  const report = fixture();
  const { projects } = clientDelivery(report, asOf);
  const result = deliveryInsights(projects, report.month, asOf);
  assert.equal(projects.length, 7);
  assert.deepEqual(result.parents.map(g => [g.name, g.rows.length, g.active]), [["north", 5, 2], ["south", 2, 1]]);
  assert.deepEqual(result.departments.map(g => [g.name, g.rows.length, g.active]), [["hr", 6, 2], ["finance", 1, 1]]);
  assert.deepEqual(result.attention.map(item => item.row.project.id), ["advisory", "finance"]);
  assert.deepEqual(result.nearing.map(row => row.project.id), ["consulting", "finance"]);
  assert.equal(result.assessed, 3);
  assert.equal(result.mean, (100 + 72 + 88) / 3);
  assert.deepEqual(result.departmentsCompleted, ["hr"]);
  assert.equal(result.change, 1);
  const completed = explorerResults(projects, new URLSearchParams("explorer-completed-month=2026-11"), asOf);
  assert.deepEqual(result.inPeriod.map(row => row.project.id), completed.matches.map(row => row.project.id));
  const csv = publishedProjectCsv(report, completed.matches.map(row => row.project));
  assert.equal(csv.rows.length, 2);
  assert.equal(csv.rows.find(row => row[1] === "planning")![5], undefined, "unassessed progress stays blank");
  assert.equal(csv.rows.find(row => row[1] === "policy")![5], 100);
});

test("momentum uses dated observations and actual milestone completions, with no backfill across gaps", () => {
  const { projects } = clientDelivery(fixture(), asOf);
  const result = deliveryInsights(projects, "2026-11", asOf);
  assert.deepEqual(result.history.map(point => point.observation?.active.length), [undefined, undefined, 1, undefined, 0, undefined]);
  assert.deepEqual(result.history.map(point => point.milestones.length), [0, 0, 0, 0, 1, 0]);
  assert.deepEqual(result.upcoming.map(item => item.date), ["2026-11-26", "2026-11-28", "2026-12-10"]);
  const older = deliveryInsights(projects, "2026-10", asOf);
  assert.equal(older.change, undefined);
  assert.equal(older.inPeriod.length, 1);
  assert.equal(older.history.at(-1)?.month, "2026-10");
  const empty = deliveryInsights([], "2026-11", asOf);
  assert.equal(empty.mean, undefined);
  assert.deepEqual(empty.attention, []);
  assert.deepEqual(empty.upcoming, []);
  assert.ok(empty.history.every(item => !item.observation));
});

test("approved observations are monthly, bounded, in Regina time and disappear on withdrawal", () => {
  const p = { published: true, delivery: { kind: "project", start: "2027-05-01" }, status: "active" } as Project;
  const oct = Date.parse("2026-11-01T05:59:00Z");
  const nov = oct + 60_000;
  const first = observePublication(p, undefined, oct);
  assert.deepEqual(first.publishedActivity, [{ month: "2026-10", active: true }], "the private schedule cannot change an observation");
  const next = observePublication({ ...p, status: "paused" }, first.publishedActivity, nov);
  assert.deepEqual(next.publishedActivity, [{ month: "2026-10", active: true }, { month: "2026-11", active: false }]);
  assert.deepEqual(observePublication(p, next.publishedActivity, nov + 1).publishedActivity?.at(-1), { month: "2026-11", active: true });
  assert.deepEqual(observePublication({ ...p, published: false }, next.publishedActivity, nov), {});
  assert.deepEqual(publishedActivity([{ month: "2026-12", active: true, internalNotes: "hidden" }, { month: "2026-13", active: true }]),
    [{ month: "2026-12", active: true }]);
  let history: ReturnType<typeof publishedActivity> | undefined = first.publishedActivity;
  for (let i = 0; i < 35; i++) history = observePublication(p, history, Date.UTC(2027, i, 2)).publishedActivity;
  assert.equal(history?.length, 24);
});
