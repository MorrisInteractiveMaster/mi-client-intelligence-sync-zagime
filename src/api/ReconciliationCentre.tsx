import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, Layers3, Network, ArrowUpRight } from "lucide-react";
import type { PlanRow, Reconciliation } from "../projects/reconciliation";
import type { TimeMapping, TimeStatus } from "../projects/time";
import type { Portfolio } from "../projects/portfolio";
import { ApiError, type SecuredApiClient } from "./client";
import { ManagementDialog } from "./ManagementDialog";
import { PlatformLink } from "./PlatformHome";
import { periodHref, usePortalLocation } from "./portal-location";
import { reportHours } from "./dashboard-format";
import "./reconciliation.css";

const filters = {
  "Work orders": (_p: PlanRow) => true,
  Parents: (p: PlanRow) => p.kind === "engagement",
  Delivery: (p: PlanRow) => p.kind === "project",
  Linked: (p: PlanRow) => p.status === "Already linked",
  "Ready to create": (p: PlanRow) => p.action === "prepare",
  "Needs review": (p: PlanRow) => !p.action && p.status !== "Already linked" || p.status === "Rename detected",
  Conflicts: (p: PlanRow) => p.status === "Mapping conflict",
  "Historical entries": (p: PlanRow) => p.impact.eligible > 0,
};
type Queue = keyof typeof filters;
function proposalAction(p: PlanRow) {
  return p.action === "prepare" ? "Create private draft" : p.action === "link" ? (p.linked ? "Confirm current project" : "Link existing project") : "Keep current link";
}

function Review({ row }: { row: PlanRow }) {
  return <div className="rc-review">
    <strong>{row.original}</strong>
    {row.previous && <span>Previously {row.previous}</span>}
    <span>Current · {[row.currentParent, row.currentArea, row.existing].filter(Boolean).join(" / ") || "No reviewed project"}</span>
    <span>Proposed · {[row.parent, row.department, row.existing ?? row.name].filter(Boolean).join(" / ")}</span>
    <span>{reportHours(row.impact.seconds)} h recorded · {row.impact.manual} manual ({row.impact.split} split) · {row.impact.automatic} automatic</span>
    <span>{row.kind === "engagement" ? "General time stays with the parent." :
      row.impact.eligible + " eligible entries · " + reportHours(row.impact.eligibleSeconds) + " h for staff classification"}</span>
    <span>{row.published ? "Published report stays unchanged." : "No publication changes."}</span>
    {row.reason && <span>{row.reason}</span>}
  </div>;
}

export function ReconciliationCentre({ client, tenant, month, status, portfolio, sorted, render, apply, refresh, busy, controls }: {
  client: SecuredApiClient; tenant: string; month: string; status: TimeStatus; portfolio?: Portfolio;
  sorted: TimeMapping[]; render: (job: TimeMapping, proposed?: boolean) => ReactNode; controls: ReactNode;
  apply: (jobs: string[], body: Record<string, unknown>) => Promise<void>; refresh: () => void; busy: boolean;
}) {
  const params = usePortalLocation();
  const [plan, setPlan] = useState<Reconciliation>();
  const [error, setError] = useState("");
  const [queue, filter] = useState<Queue>(() => (Object.keys(filters) as Queue[]).find(key => params.get("queue") === key) ?? "Work orders");
  const [jobs, select] = useState<PlanRow[]>([]);
  const [manager, setManager] = useState("");
  const [code, setCode] = useState("");
  const [area, setArea] = useState("");
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!status.customerVerified) return;
    const controller = new AbortController();
    client.call<Reconciliation>(tenant, "time/reconcile", { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setPlan(value); })
      .catch(() => { if (!controller.signal.aborted) setError("The full inventory could not be verified. Refresh before making changes."); });
    return () => controller.abort();
  }, [client, tenant, status]);
  if (!status.customerVerified) return <>{controls}{sorted.map(m => render(m))}</>;
  if (!plan) return error ? <p role="alert">{error} <button onClick={refresh}>Refresh inventory</button></p>
    : <p role="status">Checking the enrolled work orders and their history…</p>;
  const { rows, canManage, version } = plan;
  const visible = sorted.flatMap(m => {
    const row = rows.find(r => r.job === m.jobcodeId);
    return row && filters[queue](row) && [row.original, row.previous, row.code, row.existing, row.department].join(" ")
      .toLowerCase().includes(search.trim().toLowerCase()) ? [{ m, row }] : [];
  });
  const families = [...new Set(visible.map(({ row }) => row.family || "Other work orders"))].sort();
  const eligible = (list: PlanRow[]) => list.filter(row => row.action && (!row.parentJob || list.some(p => p.job === row.parentJob && p.action)));
  const shown = eligible(visible.map(({ row }) => row));
  const needManager = jobs.some(row => row.action === "prepare");
  async function rule() {
    setSaving(true);
    try {
      await client.call(tenant, "time/reconcile", { method: "POST", body: { version, code, area } });
      refresh();
    } catch (reason) {
      setError(reason instanceof ApiError && reason.status === 409 ? "The inventory changed. Refresh and review the updated proposals." : "The department rule could not be confirmed. Check your permission and retry.");
    } finally { setSaving(false); }
  }
  return <div className="rc-centre">
    <div className="rc-queues" role="group" aria-label="Reconciliation queues">
      {(Object.keys(filters) as Queue[]).map(key => {
        const items = rows.filter(filters[key]);
        return <button type="button" key={key} aria-pressed={queue === key} onClick={() => filter(key)}>
          <span>{key}</span><b>{key === "Historical entries" ? items.reduce((n,r) => n+r.impact.eligible,0) : items.length}</b>
        </button>;
      })}
    </div>
    <div className="rc-tools">
      <label>Find a work order<input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Code, name or department" /></label>
      {controls}
      {canManage && shown.length > 0 && <button type="button" disabled={busy} onClick={() => select(shown)}>Review all eligible ({shown.length})</button>}
    </div>
    {canManage && <details className="rc-rules"><summary><Network size={17}/> Department rules <ChevronDown size={15}/></summary>
      <p>Choose how future proposals use this suffix. Reviewed links stay in place.</p>
      <div className="rc-tags">{Object.entries(plan.rules).map(([key, id]) => <span key={key}>{key} · {portfolio?.areas.find(a => a.id === id)?.name ?? "Review department"}</span>)}</div>
      <form className="rc-tools" onSubmit={e => { e.preventDefault(); void rule(); }}>
        <label>Department code<input value={code} maxLength={16} required pattern="[A-Z][A-Z0-9]*" placeholder="DSHBRD" onChange={e => setCode(e.target.value.toUpperCase())}/></label>
        <label>Existing department<select required value={area} onChange={e => setArea(e.target.value)}>
          <option value="">Select a department</option>{portfolio?.areas.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
        <button disabled={saving || busy || !area || !code || code === "GEN"}>{saving ? "Saving…" : "Confirm department rule"}</button>
      </form>
      {error && <p role="alert">{error} <button onClick={refresh}>Refresh inventory</button></p>}
    </details>}
    {!families.length && <p role="status">No matching work orders. Clear the search or choose another queue.</p>}
    {families.map(family => {
      const group = visible.filter(pair => (pair.row.family || "Other work orders") === family);
      group.sort((a,b) => Number(b.row.kind === "engagement") - Number(a.row.kind === "engagement"));
      const familyRows = group.map(pair => pair.row);
      const parent = rows.find(row => row.family === family && row.kind === "engagement");
      const actions = eligible(familyRows);
      const departments = [...new Set(familyRows.filter(row => row.kind === "project").map(row => row.department || "Department needed"))];
      return <details key={family} className="rc-family" open>
        <summary><Layers3 size={18}/><span>{family}{parent && " · " + (parent.existing ?? parent.name)}</span>
          <small>{group.length} {group.length === 1 ? "work order" : "work orders"}</small><ChevronDown size={17}/></summary>
        {(departments.length > 0 || actions.length > 1 && canManage) && <div className="rc-tags">
          {departments.map(d => <span key={d}>{d} · {familyRows.filter(p => p.kind === "project" && (p.department || "Department needed") === d).length}</span>)}
          {actions.length > 1 && canManage && <button className="secure-secondary" disabled={busy} onClick={() => select(actions)}>Review family ({actions.length})</button>}
        </div>}
        {group.map(({m, row}) => <div key={m.jobcodeId} className="rc-item">
          <div className="rc-line"><div><span className="rc-state" data-state={row.action ? "ready" : row.status === "Already linked" ? "linked" : "check"}>{row.status}</span>
            <strong>{row.original}</strong>
            <small>{row.department && row.department + " · "}{row.existing ?? (row.kind === "engagement" ? "Parent Project" : row.kind === "project" ? "Delivery Project" : "Individual review")} · {reportHours(row.impact.seconds)} h recorded</small>
            {row.previous && <small>Previous name · {row.previous}</small>}
            {row.reason && <small>{row.reason}</small>}
            {!row.action && row.status === "Mapping conflict" && <details className="rc-review-conflict">
              <summary>Compare current and proposed setup</summary><Review row={row}/>
            </details>}</div>
            {row.action && canManage && <button type="button" disabled={busy} onClick={() => select(eligible([...(row.parentJob && parent ? [parent] : []), row]))}>
              {row.parentJob ? "Review with parent" : "Review proposal"}</button>}
            {row.existing && row.target && <PlatformLink href={periodHref("/workspace/projects/" + row.target, month)}>Open project <ArrowUpRight size={14}/></PlatformLink>}
          </div>
          {render(m, !!row.action)}
        </div>)}
      </details>;
    })}
    {jobs.length > 0 && <ManagementDialog title="Review reconciliation" close={() => select([])} busy={busy}>
      <p>Check each destination. Manual assignments, splits, source history and client reports stay unchanged.</p>
      {jobs.map(p => <div className="rc-change" key={p.job}><b>{proposalAction(p)}</b><Review row={p}/></div>)}
      {needManager && <label>Project manager for new drafts<select required value={manager} onChange={e => setManager(e.target.value)}>
        <option value="">Choose an active team member</option>
        {portfolio?.directory.filter(person => person.active).map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</select>
        {!portfolio?.directory.some(person => person.active) && <small>Add an active team member in Team Directory first.</small>}</label>}
      <div className="secure-actions"><button type="button" disabled={busy || needManager && !manager} onClick={() => {
        const ids = jobs.map(p => p.job);
        select([]); void apply(ids, { version, jobs: ids, ...(needManager && { manager }) });
      }}>Confirm reconciliation ({jobs.length})</button><button type="button" className="secure-secondary" onClick={() => select([])}>Cancel</button></div>
    </ManagementDialog>}
  </div>;
}
