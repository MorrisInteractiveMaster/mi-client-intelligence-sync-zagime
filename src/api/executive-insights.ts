import { calendarDate } from "../projects/delivery";
import { precedingTimeMonth } from "../projects/time-history";
import { projectCompletionHistory, type clientDelivery } from "./client-delivery";
import { reportDay, today } from "./dashboard-format";

export type DeliveryRow = ReturnType<typeof clientDelivery>["projects"][number];
type Event = { date: string; title: string; row: DeliveryRow; destination: string };
type Group = { id: string; name: string; rows: DeliveryRow[]; active: number };

// Work on the authorized delivery projection only. Never join by name or consult
// staff catalogues, timesheet activity, invoice amounts or private project fields.
export function deliveryInsights(rows: DeliveryRow[], month: string, asOf = today()) {
  const departments = new Map<string, Group>();
  const parents = new Map<string, Group>();
  const upcoming: Event[] = [];
  const updates: Event[] = [];
  const milestones: Event[] = [];
  const observations = new Map<string, { sampled: number; active: DeliveryRow[] }>();
  let assessed = 0, work = 0;

  function add(groups: Map<string, Group>, source: { id: string; name: string } | undefined, row: DeliveryRow) {
    if (!source) return;
    const group = groups.get(source.id) ?? { id: source.id, name: source.name, rows: [], active: 0 };
    group.rows.push(row);
    group.active += Number(row.active);
    groups.set(source.id, group);
  }
  function ranked(groups: Map<string, Group>) {
    return [...groups.values()].sort((a, b) => b.active - a.active || a.name.localeCompare(b.name, "en-CA"));
  }
  const byDate = (a: Event, b: Event) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title, "en-CA");
  const previous = precedingTimeMonth(month);
  const through = month < asOf.slice(0, 7) ? month : asOf.slice(0, 7);
  for (const row of rows) {
    const { project, delivery } = row;
    const destination = "project:" + project.id;
    const current = !row.archived && !["completed", "closed", "cancelled"].includes(project.status);
    add(departments, row.department, row);
    add(parents, row.parent, row);
    if (row.completion !== undefined) { assessed++; work += row.completion; }
    for (const point of delivery?.publishedActivity ?? []) {
      if (point.month > through) continue;
      const entry = observations.get(point.month) ?? { sampled: 0, active: [] };
      entry.sampled++;
      if (point.active) entry.active.push(row);
      observations.set(point.month, entry);
    }
    for (const item of project.milestones ?? []) {
      if (item.status === "waived") continue;
      const event = { row, title: item.title, destination: "milestone:" + project.id + ":" + item.id };
      if (item.completed && calendarDate(item.completedAt) && item.completedAt <= asOf) {
        milestones.push({ ...event, date: item.completedAt });
      } else if (current && !item.completed && calendarDate(item.date) && item.date >= asOf) {
        upcoming.push({ ...event, date: item.date });
      }
    }
    for (const update of project.updates ?? []) {
      if (calendarDate(update.date) && update.date <= asOf)
        updates.push({ row, date: update.date, title: update.title, destination: "timeline:" + project.id });
    }
    if (!current) continue;
    const dates = new Set(delivery?.activityDates ?? []);
    if (calendarDate(row.start) && row.start >= asOf && !dates.has(row.start))
      upcoming.push({ row, date: row.start, title: "Project start", destination });
    for (const date of dates) if (calendarDate(date) && date >= asOf)
      upcoming.push({ row, date, title: "Scheduled activity", destination });
  }

  const byProject = new Map(rows.map(row => [row.project.id, row]));
  const completed = projectCompletionHistory(rows, asOf);
  const matches = (key: string) => completed.find(bucket => bucket.month === key)?.projects.map(project => byProject.get(project.id)!) ?? [];
  const inPeriod = matches(month);
  const before = matches(previous);
  const comparable = completed.length > 0 && previous >= completed[0].month && month <= completed.at(-1)!.month;
  const attention = rows.filter(row => row.risk || row.dueSoon).sort((a, b) =>
    Number(b.blocked) - Number(a.blocked) || Number(Boolean(b.overdue)) - Number(Boolean(a.overdue)) ||
    (a.overdue ?? a.deadline ?? "9999").localeCompare(b.overdue ?? b.deadline ?? "9999") ||
    a.project.name.localeCompare(b.project.name, "en-CA")
  ).map(row => ({ row, reason: row.risk ?? "Deadline " + reportDay(row.deadline!) }));
  const nearing = rows.filter(row => row.near).sort((a, b) => b.completion! - a.completion! ||
    a.project.name.localeCompare(b.project.name, "en-CA"));

  const milestoneHistory = new Map<string, Event[]>();
  for (const event of milestones.sort(byDate)) {
    const key = event.date.slice(0, 7);
    const bucket = milestoneHistory.get(key) ?? [];
    bucket.push(event);
    milestoneHistory.set(key, bucket);
  }
  const history = [];
  for (let key = through, i = 0; i < 6; i++, key = precedingTimeMonth(key)) {
    history.unshift({ month: key, observation: observations.get(key), milestones: milestoneHistory.get(key) ?? [] });
  }
  return {
    departments: ranked(departments), parents: ranked(parents), attention, nearing,
    assessed, mean: assessed ? work / assessed : undefined, inPeriod, previous, before,
    change: comparable ? inPeriod.length - before.length : undefined,
    departmentsCompleted: [...new Set(inPeriod.flatMap(row => row.department ? [row.department.name] : []))].sort(),
    upcoming: upcoming.sort(byDate),
    recent: [...milestones, ...updates].sort((a, b) => byDate(b, a)),
    history,
  };
}

export type DeliveryInsights = ReturnType<typeof deliveryInsights>;
