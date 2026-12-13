import { ArrowUpRight, ChevronDown, ReceiptText } from "lucide-react";
import type { ReactNode } from "react";
import { type InvoiceView, invoiceState } from "../projects/invoices";
import { clientBalances, clientInvoiceLabels, clientInvoiceStatus, hasFinancialPulse } from "./client-invoice-summary";
import { InvoicePdfActions } from "./InvoicePdf";
import { WorkspaceBanner } from "./WorkspaceToolbar";
import { money, remaining } from "./InvoiceIntelligence";
import type { SecuredApiClient } from "./client";
import { portalNavigate, usePortalLocation } from "./portal-location";
import { reportDay, reportMonth } from "./dashboard-format";
import "./client-invoices.css";

export { hasFinancialPulse };

const syncDate = new Intl.DateTimeFormat("en-CA", {
  dateStyle: "medium", timeStyle: "short", timeZone: "America/Regina",
});

export function FinancialPulse({ view, onOpen, register }: {
  view?: InvoiceView; onOpen?: () => void; register?: boolean;
}) {
  if (!hasFinancialPulse(view)) return null;
  const balances = clientBalances(view.invoices, view.today);
  return <section className="mi-balance-pulse" aria-label="Invoice summary">
    <header><h3>Invoice summary</h3>
      {onOpen && <button type="button" className="exec-text-button" onClick={onOpen}>
        Open invoices <ArrowUpRight size={16} aria-hidden="true" />
      </button>}
    </header>
    <p>All invoices you can access · {view.syncedAt && <time dateTime={view.syncedAt}>
      {syncDate.format(new Date(view.syncedAt))} Regina</time>}
      {view.freshness === "stale" && <strong role="status"> · Balances may be out of date</strong>}
    </p>
    {balances.map(group => <div key={group.currency} className="mi-balance-line">
      <dl>
        <div><dt>Outstanding</dt><dd>{money(group.outstanding, group.currency)}</dd></div>
        <div data-overdue={group.overdue > 0}><dt>Overdue</dt><dd>{money(group.overdue, group.currency)}</dd></div>
        {group.settled !== undefined &&
          <div><dt>Paid or credited to date</dt><dd>{money(group.settled, group.currency)}</dd></div>}
      </dl>
      {balances.length === 1 && group.percent !== undefined &&
        <div className="mi-balance-progress"><progress max={100} value={group.percent} aria-label="Invoice value paid or credited" />
          <span>{group.percent}% settled</span></div>}
      {group.settled === undefined && <small>Adjustments prevent a reliable settlement total for {group.currency}.</small>}
    </div>)}
    <small>Outstanding includes overdue amounts. Paid means no balance remains{register ? ". Credits or adjustments may also reduce a balance" : ""}.</small>
  </section>;
}

const normalize = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const pageSize = 12;

export function ClientInvoices({ client, tenant, view, error, reload, actions }: {
  client: SecuredApiClient; tenant: string; view?: InvoiceView; error?: string; reload(): void; actions?: ReactNode;
}) {
  return <section className="mi-invoices" aria-label="Invoices">
    <WorkspaceBanner title="Invoices" eyebrow={<><ReceiptText size={15} aria-hidden="true" /> Billing</>}
      description="Check your balance and open individual invoices for due dates and documents." actions={actions} />
    {error && <p role="alert" className="mi-invoice-feedback">{error} <button type="button" onClick={reload}>Retry</button></p>}
    {!view && !error && <p role="status" className="mi-invoice-empty">Loading invoices…</p>}
    {view && (hasFinancialPulse(view) ? <>
      <FinancialPulse view={view} register />
      <ClientRegister client={client} tenant={tenant} view={view} />
    </> : <div className="mi-invoice-empty"><ReceiptText size={28} aria-hidden="true" />
      {view.freshness === "unavailable" || !view.syncedAt ?
        <><h3>Invoice balances unavailable</h3><p>Contact Morris Interactive if you need a current balance.</p></> :
        <><h3>No invoices in your finance scope</h3><p>{view.freshness === "stale" ? "The last update may be out of date. " : ""}
          Contact Morris Interactive if you expected to see an invoice here.</p></>}
    </div>)}
  </section>;
}

function ClientRegister({ view, client, tenant }: { view: InvoiceView; client: SecuredApiClient; tenant: string }) {
  const { invoices, today } = view;
  const location = usePortalLocation();
  const filter = (updates: Record<string, string | null>, replace = false) =>
    portalNavigate({ ...updates, "invoice-page": null }, replace);
  const query = location.get("invoice-q")?.slice(0, 100) ?? "";
  const term = normalize(query);
  const month = location.get("invoice-month") || "all";
  const projects = [...new Map(invoices.flatMap(row => row.projects.map(project => [project.id, project.name] as const)))];
  const projectId = projects.find(([id]) => id === location.get("invoice-project"))?.[0] ?? "";
  const months = [...new Set(invoices.map(row => row.txnDate.slice(0, 7)))].sort().reverse();
  const status = location.get("invoice-status");
  const sort = location.get("invoice-sort") || "issued";
  const matches = invoices.filter(row =>
    (!term || [row.number, ...row.projects.map(p => p.name)].some(name => normalize(name).includes(term))) &&
    (month === "all" || row.txnDate.startsWith(month)) &&
    (!projectId || row.projects.some(p => p.id === projectId)) &&
    (status === "paid" || status === "overdue" || status === "outstanding" ? invoiceState(row, today)[status] : true)
  ).sort((a, b) =>
    (sort === "balance" ? a.currency.localeCompare(b.currency) || remaining(b) - remaining(a) :
      sort === "due" ? (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") : b.txnDate.localeCompare(a.txnDate)) ||
    a.number.localeCompare(b.number));
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  const index = Number(location.get("invoice-page"));
  const page = Number.isSafeInteger(index) && index > 0 ? Math.min(index, pages) : 1;
  return <section className="mi-client-ledger" aria-label="Invoice register">
    <header><h3>Invoice register</h3><span role="status">{matches.length} matching {matches.length === 1 ? "invoice" : "invoices"} · {invoices.length} total</span></header>
    <div className="mi-ledger-filters">
      <label>Search invoices<input type="search" value={query} maxLength={100} placeholder="Invoice number or project"
        onChange={e => filter({ "invoice-q": e.target.value || null }, true)} /></label>
      <label>Payment status<select value={status || ""} onChange={e => filter({ "invoice-status": e.target.value || null })}>
        <option value="">All statuses</option><option value="paid">Paid</option>
        <option value="outstanding">Outstanding incl. overdue</option><option value="overdue">Overdue</option></select></label>
      <label>Sort invoices<select value={sort} onChange={e => filter({ "invoice-sort": e.target.value })}>
        <option value="issued">Newest first</option><option value="balance">Highest balance</option><option value="due">Earliest due date</option>
      </select></label>
      <button type="button" className="secure-secondary" onClick={() => filter({ "invoice-q": null, "invoice-status": null,
        "invoice-month": null, "invoice-sort": null, "invoice-project": null })}>Clear filters</button>
    </div>
    <details className="mi-ledger-more"><summary>Filter by month or project{month !== "all" || projectId ? " · Active" : ""}</summary>
      <div className="mi-ledger-filters"><label>Invoice month<select value={month} onChange={e => filter({ "invoice-month": e.target.value || null })}>
        <option value="all">All months</option>{months.map(value => <option key={value} value={value}>{reportMonth(value)}</option>)}
      </select></label>
      {projects.length > 0 && <label>Project<select aria-label="Project" value={projectId} onChange={e => filter({ "invoice-project": e.target.value || null })}>
        <option value="">All projects</option>{projects.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>}</div>
    </details>
    {matches.length ? <div className="mi-ledger-columns" aria-hidden="true">
      <span>Invoice</span><span>Issued</span><span>Amount</span><span>Remaining</span><span>Status</span>
    </div> : <p>No invoices match these filters. Clear filters to see all available invoices.</p>}
    {matches.slice((page - 1) * pageSize, page * pageSize).map(row => {
      const label = "Invoice " + (row.number || "number unavailable");
      const state = clientInvoiceStatus(row, today);
      return <details className="mi-ledger-item" key={row.id} aria-label={label}>
        <summary className="mi-ledger-columns"><span>{label}</span>
          <span><small>Issued</small>{reportDay(row.txnDate)}</span>
          <span><small>Amount</small>{money(row.total, row.currency)}</span>
          <span><small>Remaining</small>{money(remaining(row), row.currency)}</span>
          <span data-state={state}>{clientInvoiceLabels[state]}</span><ChevronDown aria-hidden="true" size={16} />
        </summary>
        <div className="mi-ledger-detail"><div>
          <p>{row.dueDate ? "Due " + reportDay(row.dueDate) : "No due date provided"}</p>
          {row.balance < 0 && <p>Credit balance {money(-row.balance, row.currency)}</p>}
          {row.projects.length > 0 && <p>{row.projects.map(p => p.name).join(" · ")}</p>}
        </div><InvoicePdfActions client={client} tenant={tenant} invoice={row} /></div>
      </details>;
    })}
    {pages > 1 && <nav className="mi-invoice-pagination" aria-label="Invoice pages">
      <button className="secure-secondary" disabled={page === 1} onClick={() => portalNavigate({ "invoice-page": String(page - 1) })}>Previous</button>
      <span>Page {page} of {pages}</span>
      <button className="secure-secondary" disabled={page === pages} onClick={() => portalNavigate({ "invoice-page": String(page + 1) })}>Next</button>
    </nav>}
  </section>;
}
