import type { Project } from "../src/projects/model";
import { deliveryDate, calendarDate } from "../src/projects/delivery";

export type ActivityObservation = { month: string; active: boolean };

// One observed state per publication month. No inference across silent months,
// no source time, and no private schedule dates or staff identity in the projection.
export function publishedActivity(input: unknown): ActivityObservation[] {
  const months = new Map<string, boolean>();
  if (Array.isArray(input)) for (const entry of input.slice(-24)) {
    if (typeof entry?.month === "string" && calendarDate(entry.month + "-01") && typeof entry.active === "boolean")
      months.set(entry.month, entry.active);
  }
  return [...months].map(([month, active]) => ({ month, active })).sort((a, b) => a.month.localeCompare(b.month));
}

export function observePublication(p: Project, previous: unknown, now: number) {
  // Unpublishing removes the history from the public projection. A later
  // publication starts a fresh series, without reviving withdrawn observations.
  if (!p.published || p.delivery?.kind !== "project") return {};
  const day = deliveryDate(new Date(now));
  const month = day.slice(0, 7);
  const start = p.delivery.publishSummary || p.delivery.publishStartStatus ? p.delivery.start : undefined;
  const active = start && calendarDate(start)
    ? (p.status === "active" || p.status === "planned") && start <= day
    : p.status === "active";
  const prior = publishedActivity(previous).filter(row => row.month < month).slice(-23);
  return { publishedActivity: [...prior, { month, active }] };
}
