import { ArrowUpRight, CalendarDays, CircleAlert, CircleCheck, Layers3, UsersRound } from "lucide-react";
import { useMemo, useState } from "react";
import { ProgressArc } from "./ClientCockpitVisuals";
import type { OpenClientView } from "./ClientIntelligence";
import { deliveryInsights, type DeliveryInsights, type DeliveryRow } from "./executive-insights";
import { reportDay, reportMonth } from "./dashboard-format";
import { percentText } from "./insight-metrics";
import "./delivery-briefing.css";

type InsightProps = { insights: DeliveryInsights; onLink: OpenClientView };

export function PortfolioLeaders({ insights, onLink }: InsightProps) {
  const groups = [
    { label: "Department", list: insights.departments, prefix: "area:", Icon: UsersRound },
    { label: "Parent project", list: insights.parents, prefix: "group:", Icon: Layers3 },
  ];
  if (!groups.some(group => group.list[0]?.active)) return null;
  return <div className="mi-insight-leaders" aria-label="Largest active portfolios">
    {groups.map(({ label, list, prefix, Icon }) => {
      const [first] = list;
      if (!first?.active) return null;
      const leaders = list.filter(group => group.active === first.active);
      return <div key={label}>
        <small><Icon size={15} aria-hidden="true" />{label} · Most in progress{leaders.length > 1 && " (tie)"}</small>
        <div>{leaders.slice(0, 2).map(group => <button type="button" key={group.id} onClick={() => onLink(prefix + group.id)}>
          {group.name} <b>{group.active}</b> <ArrowUpRight aria-hidden="true" size={14} /></button>)}
          {leaders.length > 2 && <button type="button" onClick={() => onLink(prefix === "area:" ? "areas" : "engagements")}>+{leaders.length - 2} more</button>}</div>
      </div>;
    })}
  </div>;
}

export function DecisionQueue({ insights, onLink }: InsightProps) {
  const { attention, nearing } = insights;
  const [all, setAll] = useState(false);
  return <div className="mi-v4-analytics-grid mi-brief-queue">
    <section className="mi-exec-panel" aria-label="Projects requiring attention">
      <div className="mi-exec-heading"><div><h3>Projects requiring attention</h3>
        <p>Current blockers, overdue work and deadlines within 14 days</p></div><b>{attention.length}</b></div>
      {attention.length ? <ul className="mi-priority-list">
        {attention.slice(0, all ? undefined : 4).map(({ row, reason }) => <li key={row.project.id}>
          <button type="button" data-alert={Boolean(row.risk) || undefined} onClick={() => onLink("project:" + row.project.id)}>
            <CircleAlert size={17} aria-hidden="true" /><span><b>{row.project.name}</b>
              <small>{row.blocked ? "Blocked · " : row.overdue ? "Overdue · " : ""}{reason}</small></span>
            <ArrowUpRight size={15} aria-hidden="true" />
          </button>
        </li>)}
      </ul> : <p className="mi-cockpit-empty">No blockers, overdue work or approaching deadlines are recorded.</p>}
      {attention.length > 4 && <button type="button" className="exec-text-button" aria-expanded={all} onClick={() => setAll(!all)}>
        {all ? "Show fewer projects" : "Review all " + attention.length + " projects"}</button>}
    </section>
    <section className="mi-exec-panel" aria-label="Approaching completion">
      <div className="mi-exec-heading"><div><h3>Approaching completion</h3><p>Open projects assessed at 70% to under 100%</p></div>
        {nearing.length > 0 && <button type="button" className="exec-text-button" onClick={() => onLink("projects", undefined, "near")}>
          See all {nearing.length} <ArrowUpRight size={14} aria-hidden="true" /></button>}</div>
      {nearing.length ? <ol className="mi-progress-rows">
        {nearing.slice(0, 4).map(row => <li key={row.project.id}><button type="button" onClick={() => onLink("project:" + row.project.id)}>
          <ProgressArc value={row.completion} label="Assessed work" tone={row.risk ? "risk" : "active"} />
          <span><b>{row.project.name}</b><small>{[row.department?.name, row.parent?.name, row.blocked && "Blocked"].filter(Boolean).join(" · ")}</small></span>
          <ArrowUpRight size={16} aria-hidden="true" />
        </button></li>)}
      </ol> : <p className="mi-cockpit-empty">{insights.assessed ? "No open projects are in this completion range." : "No approved assessments yet."}</p>}
    </section>
  </div>;
}

function EventList({ events, onLink }: { events: DeliveryInsights["upcoming"]; onLink: OpenClientView }) {
  const [all, setAll] = useState(false);
  return <><ol className="mi-brief-events">{events.slice(0, all ? undefined : 4).map(({ row, title, date, destination }, index) =>
    <li key={destination + date + index}><button type="button" onClick={() => onLink(destination)}>
      <time dateTime={date}>{reportDay(date)}</time><span><b>{title}</b><small>{row.project.name}</small></span>
      <ArrowUpRight size={15} aria-hidden="true" />
    </button></li>)}</ol>
    {events.length > 4 && <button type="button" className="exec-text-button" aria-expanded={all} onClick={() => setAll(!all)}>
      {all ? "Show fewer" : "Show all " + events.length}</button>}
  </>;
}

export function UpcomingActivities({ insights, onLink }: InsightProps) {
  return <section className="mi-exec-panel" aria-label="Upcoming activities">
    <div className="mi-exec-heading"><div><h3><CalendarDays size={18} aria-hidden="true" /> Upcoming activities</h3>
      <p>Published starts, delivery dates and open milestones from today</p></div></div>
    {insights.upcoming.length ? <EventList events={insights.upcoming} onLink={onLink} /> :
      <p className="mi-cockpit-empty">No upcoming activities with approved dates.</p>}
  </section>;
}

export function Momentum({ month, insights, onLink }: InsightProps & { month: string }) {
  const { history, inPeriod, departmentsCompleted, previous, change, before } = insights;
  const [mode, setMode] = useState<"active" | "milestones">("active");
  const [period, setPeriod] = useState<string>();
  const isActive = mode === "active";
  const points = history.map(point => {
    const events = isActive ? point.observation?.active.map(row => ({ title: row.project.name, destination: "project:" + row.project.id }))
      : point.milestones.map(event => ({ title: event.title + " · " + event.row.project.name, destination: event.destination }));
    return { month: point.month, events, sample: point.observation?.sampled };
  });
  const available = points.filter(point => isActive ? !!point.sample : point.events?.length);
  const selected = available.find(point => point.month === period) ?? available.at(-1);
  const max = Math.max(1, ...points.map(p => p.events?.length ?? 0));
  return <section className="mi-exec-panel mi-momentum" aria-label="Delivery momentum">
    <div className="mi-exec-heading"><div><h3>Delivery momentum</h3>
      <p>Completion dates in {reportMonth(month)} · Current delivery portfolio</p></div>
      {inPeriod.length > 0 && <button type="button" className="exec-text-button" onClick={() => onLink("projects", undefined, "all", { completedMonth: month })}>
        {inPeriod.length} completed <ArrowUpRight size={16} aria-hidden="true" /></button>}
    </div>
    <p>{inPeriod.length ? departmentsCompleted.length ? "Completed work in " + departmentsCompleted.join(", ") + "." :
      "Dated completions have no approved department." : "No dated completions recorded for this period."}
      {change !== undefined && <> {change === 0 ? "Same count as " : Math.abs(change) + (change > 0 ? " more than " : " fewer than ")}
        {before.length ? <button type="button" className="exec-text-button" onClick={() => onLink("projects", undefined, "all", { completedMonth: previous })}>
          {reportMonth(previous)} ({before.length})</button> : reportMonth(previous) + " (0 recorded)"}.</>}
    </p>
    <div className="mi-insight-segments" role="group" aria-label="Momentum measure">
      <button type="button" aria-pressed={isActive} onClick={() => { setMode("active"); setPeriod(undefined); }}>Active projects</button>
      <button type="button" aria-pressed={!isActive} onClick={() => { setMode("milestones"); setPeriod(undefined); }}>Milestones completed</button>
    </div>
    {selected ? <>
      <div className="mi-momentum-chart" role="group" aria-label={isActive ? "Published status observations" : "Recorded milestone completions"}>
        {points.map(point => {
          const count = point.events?.length;
          const label = reportMonth(point.month);
          const caption = <time dateTime={point.month}>{label.slice(0, 3)}</time>;
          if (count === undefined || !isActive && !count) return <span key={point.month} title={label + " · No observations"}>—{caption}</span>;
          const detail = label + " · " + count + (isActive ? " active of " + point.sample + " projects observed" : count === 1 ? " dated milestone completion" : " dated milestone completions");
          return <button type="button" key={point.month} title={detail} aria-label={detail}
            aria-pressed={point.month === selected.month} onClick={() => setPeriod(point.month)}>
            <b>{count}</b><i style={{ blockSize: count / max * 44 }} aria-hidden="true" />{caption}
          </button>;
        })}
      </div>
      <p className="mi-momentum-key">{isActive ? "Last approved status per project in each month. Coverage varies with publication." :
        "Only completed milestones with published completion dates."} A dash means no observations.</p>
      <details key={selected.month + mode} open className="mi-observation">
        <summary>{reportMonth(selected.month)} · {selected.events?.length}{isActive ? " active of " + selected.sample + " observed" : " completed"}</summary>
        {selected.events?.map((entry, index) => <button className="exec-text-button" type="button" key={entry.destination + index}
          onClick={() => onLink(entry.destination)}>{entry.title} <ArrowUpRight size={13} aria-hidden="true" /></button>)}
      </details>
    </> : <p className="mi-cockpit-empty">{isActive ? "No published status observations in these six months. History starts with the first approved update." :
      "No published milestone completion dates in these six months."}</p>}
  </section>;
}

export function ScopeBrief({ rows, month, onLink, parent, root }: {
  rows: DeliveryRow[]; month: string; onLink: OpenClientView; parent?: boolean; root?: DeliveryRow;
}) {
  const insights = useMemo(() => deliveryInsights(rows, month), [rows, month]);
  const groups = parent ? insights.departments : insights.parents;
  const [selected, select] = useState("");
  const chosen = groups.find(group => group.id === selected);
  const remaining = rows.filter(row => parent ? !row.department : !row.parent);
  const all = [...groups, ...(remaining.length ? [{ name: parent ? "No department" : "Independent projects", id: "_independent", rows: remaining,
    active: remaining.filter(row => row.active).length }] : [])];
  const group = chosen ?? all.find(group => group.id === selected) ?? all[0];
  const recent = root ? deliveryInsights([...rows, root], month).recent : insights.recent;
  if (!rows.length && !recent.length) return null;
  return <section className="mi-scope-brief" aria-label={parent ? "Parent project insights" : "Department insights"}>
    {group && <div className="mi-exec-panel mi-connected-work">
      <div className="mi-exec-heading"><div><h3>{parent ? "Delivery by department" : "Parent projects"}</h3>
        <p>{rows.length} delivery projects · {insights.assessed} assessed</p></div>
        {insights.mean !== undefined && <ProgressArc label="Mean completion of assessed projects" value={insights.mean} tone="complete" />}</div>
      <div className="mi-linked-groups" role="group" aria-label={parent ? "Choose a department" : "Choose a parent project"}>
        {all.map(option => <button type="button" key={option.id} onClick={() => select(option.id)}
          aria-pressed={option.id === group.id} title={option.active + " in progress of " + option.rows.length}>
          {option.name} <b>{option.rows.length}</b>
        </button>)}
      </div>
      <div className="mi-scope-group" key={group.id}>
        <p aria-live="polite">{group.name} · {group.active} in progress · {group.rows.filter(row => row.completed).length} completed</p>
        <ul>{group.rows.slice(0, 5).map(row => <li key={row.project.id}>
          <button className="exec-text-button" type="button" onClick={() => onLink("project:" + row.project.id)}>
            {row.project.name}<b>{row.completion === undefined ? "Not assessed" : percentText(row.completion)}</b>
          </button></li>)}</ul>
        {group.rows.length > 5 && <details><summary>Show {group.rows.length - 5} more projects</summary>{group.rows.slice(5).map(row =>
          <button type="button" className="exec-text-button" key={row.project.id} onClick={() => onLink("project:" + row.project.id)}>{row.project.name}</button>)}</details>}
        {group.id !== "_independent" && <button type="button" className="exec-text-button" onClick={() => onLink((parent ? "area:" : "group:") + group.id)}>
          Open {parent ? "department" : "parent project"} <ArrowUpRight size={14} aria-hidden="true" /></button>}
      </div>
    </div>}
    {rows.length > 0 && <UpcomingActivities insights={insights} onLink={onLink} />}
    {recent.length > 0 && <div className="mi-exec-panel"><div className="mi-exec-heading"><div>
      <h3><CircleCheck size={18} aria-hidden="true" /> Recent milestones &amp; updates</h3><p>Most recent dated records</p></div></div>
      <EventList events={recent} onLink={onLink} /></div>}
    {!!insights.attention.length && <div className="mi-exec-panel"><div className="mi-exec-heading"><h3>Projects requiring attention</h3></div>
      <ul className="mi-priority-list">{insights.attention.slice(0, 4).map(({ row, reason }) => <li key={row.project.id}>
        <button type="button" data-alert={Boolean(row.risk) || undefined} onClick={() => onLink("project:" + row.project.id)}>
          <CircleAlert size={17} aria-hidden="true" /><span><b>{row.project.name}</b><small>{reason}</small></span><ArrowUpRight size={16} aria-hidden="true" />
        </button></li>)}</ul>
      {insights.attention.length > 4 && <details><summary>Review {insights.attention.length - 4} more</summary>
        {insights.attention.slice(4).map(({ row, reason }) => <button type="button" className="exec-text-button" key={row.project.id}
          onClick={() => onLink("project:" + row.project.id)}>{row.project.name} · {reason}</button>)}</details>}
    </div>}
  </section>;
}
