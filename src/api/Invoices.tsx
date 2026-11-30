import { CalendarClock, ReceiptText } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoiceClasses, invoiceState, invoiceStatuses, type Invoice, type InvoiceClass, type InvoiceStatus, type InvoiceView } from "../projects/invoices";
import { ApiError, type SecuredApiClient } from "./client";
import { reportMonth } from "./dashboard-format";
import { portalNavigate, usePortalLocation } from "./portal-location";
import { WorkspaceBanner } from "./WorkspaceToolbar";
import { PlatformLink } from "./PlatformHome";
import { QboCustomerSetup } from "./QboCustomerSetup";
import { ageOf, category, InvoiceIntelligence, money, remaining, settled, totals } from "./InvoiceIntelligence";
import { InvoicePdfActions } from "./InvoicePdf";
import "./invoices.css";
import "./invoice-intelligence.css";

export function useInvoices(client: SecuredApiClient, tenant: string, preview?: { mode: string; scope?: string }) {
  const endpoint = preview ? "invoices?" + new URLSearchParams({ preview: "published", ...(preview.scope && { scope: preview.scope }) }) : "invoices";
  const [epoch, setEpoch] = useState(0);
  const [result, setResult] = useState<{ key: string; client: SecuredApiClient; view?: InvoiceView; error?: string }>();
  const key = tenant + "/" + endpoint;
  useEffect(() => {
    const controller = new AbortController();
    client.call<InvoiceView>(tenant, endpoint, { signal: controller.signal }).then(view => {
      if (!controller.signal.aborted) setResult({ key, client, view });
    }).catch(problem => {
      if (controller.signal.aborted) return;
      const authorizationFailed = problem instanceof ApiError && [401, 403, 404, 409].includes(problem.status);
      setResult(prior => ({
        key, client, error: "Invoices could not be refreshed. Please try again.",
        ...(prior?.key === key && prior.client === client && prior.view?.syncedAt && !authorizationFailed &&
          { view: { ...prior.view, freshness: "stale" as const } }),
      }));
    });
    return () => controller.abort();
  }, [client, tenant, endpoint, epoch, key]);
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible") setEpoch(value => value + 1); };
    const timer = window.setInterval(refresh, 300_000);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, []);
  const current = result?.key === key && result.client === client ? result : undefined;
  return { view: current?.view, error: current?.error, reload: () => setEpoch(value => value + 1) };
}

export function invoiceNavNotice(view: InvoiceView | undefined, staff: boolean) {
  if (!view) return;
  const flagged = view.invoices.filter(invoice => {
    const state = invoiceState(invoice, view.today);
    return staff ? state.outstanding : state.overdue || state.dueToday;
  }).length;
  if (flagged) return (staff ? flagged + " outstanding" : flagged + " overdue or due today") +
    (view.freshness === "stale" ? " · last available balances" : "");
}

const invoiceQuickStates = ["paid", "partiallyPaid", "outstanding", "overdue", "dueToday", "dueSoon"] as const;
const invoiceFilterKeys = ["invoice-status", "invoice-class", "invoice-currency", "invoice-project", "invoice-month",
  "invoice-year", "invoice-from", "invoice-through", "invoice-q", "invoice-urgency", "invoice-aging"];
const invoiceSearchText = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
function shortDate(value?: string) {
  return value ? new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(value)) : "No due date";
}
const pageSize = 12;
const syncDate = new Intl.DateTimeFormat("en-CA", {
  dateStyle: "medium", timeStyle: "short", timeZone: "America/Regina",
});
type ClientAudience = { id: string; label: string };

export function Invoices({ client, tenant, staff, model, bannerActions }: {
  client: SecuredApiClient; tenant: string; staff?: boolean; model: ReturnType<typeof useInvoices>; bannerActions?: ReactNode;
}) {
  const location = usePortalLocation();
  const { view, error, reload } = model;
  const [busy, setBusy] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const [authorizationFailed, setAuthorizationFailed] = useState(false);
  const [approval, setApproval] = useState<Invoice>();
  const approvalDialog = useRef<HTMLDialogElement>(null);
  const [profiles, setProfiles] = useState<ClientAudience[]>();
  const [audience, setAudience] = useState<string[]>([]);
  useEffect(() => { if (approval && !approvalDialog.current?.open) approvalDialog.current?.showModal(); }, [approval]);
  async function reviewAudience(invoice: Invoice) {
    setFailure("");
    setAudience(invoice.approval?.audience ?? []);
    setProfiles(undefined);
    setApproval(invoice);
    try {
      setProfiles(await client.call<ClientAudience[]>(tenant, "client-preview/scopes"));
    } catch {
      setProfiles([]);
    }
  }
  const cancelConnection = useRef<() => void>(undefined);
  useEffect(() => () => cancelConnection.current?.(), []);
  async function connect() {
    setNotice("");
    setFailure("");
    setAuthorizationFailed(false);
    const popup = typeof BroadcastChannel === "function" ? window.open("", "_blank", "popup,width=660,height=760") : null;
    if (!popup) { setAuthorizationFailed(true); setFailure("Allow pop-ups for this dashboard and try connecting again."); return; }
    popup.opener = null;
    setBusy(true);
    let channel: BroadcastChannel | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    const cleanup = () => {
      cancelled = true;
      channel?.close();
      clearTimeout(timer);
      popup.close();
    };
    cancelConnection.current = cleanup;
    const fail = () => {
      cleanup();
      setAuthorizationFailed(true);
      setFailure("QuickBooks Online did not verify the connection. Try again and select the approved company.");
      setBusy(false);
    };
    try {
      const { url } = await client.call<{ url: string }>(tenant, "invoices/connect", { method: "POST", body: {} });
      if (cancelled) return;
      const destination = new URL(url);
      const state = destination.searchParams.get("state");
      if (destination.origin !== "https://appcenter.intuit.com" || !state || !/^[a-zA-Z0-9_-]{43}$/.test(state)) throw Error();
      channel = new BroadcastChannel("mi-qbo-invoice-" + state);
      channel.onmessage = event => {
        if (event.data?.state !== state || cancelled) return;
        if (event.data.failed) { fail(); return; }
        const { code, realm } = event.data;
        cleanup();
        void client.call<{ setup?: boolean }>(tenant, "invoices/callback", { method: "POST", body: { state, realm, code } }).then(result => {
          setNotice(result.setup ? "QuickBooks Online connected. Confirm the company and customer." :
            "QuickBooks Online connected. Sync invoices to review them.");
          setBusy(false);
          reload();
        }).catch(fail);
      };
      timer = setTimeout(fail, 600_000);
      popup.location.href = url;
    } catch { if (!cancelled) fail(); }
  }


  const invoices = view?.invoices;
  const all = invoices ?? [];
  const months = useMemo(() => [...new Set(invoices?.map(invoice => invoice.txnDate.slice(0, 7)))].sort().reverse(), [invoices]);
  const years = [...new Set(months.map(month => month.slice(0, 4)))];
  const availableProjects = useMemo(() => [...new Map(invoices?.flatMap(i => i.projects.map(p => [p.id, p] as const))).values()]
    .sort((a, b) => a.name.localeCompare(b.name)), [invoices]);
  const status = (Object.keys(invoiceStatuses) as InvoiceStatus[]).find(key => key === location.get("invoice-status")) ?? "all";
  const classification = (Object.keys(invoiceClasses) as InvoiceClass[]).find(key => key === location.get("invoice-class")) ?? "all";
  const sourceProjects = useMemo(() => [...new Map([
    ...(view?.setup?.projects ?? []).map(item => [item.key, { key: item.key, name: item.name }] as const),
    ...(invoices ?? []).flatMap(row => (row.sourceProjects ?? []).map(item => [item.key, item] as const)),
  ]).values()].sort((a, b) => a.name.localeCompare(b.name)), [invoices, view?.setup]);
  const selectedProject = location.get("invoice-project");
  const project = availableProjects.find(item => item.id === selectedProject)?.id ?? sourceProjects.find(item => item.key === selectedProject)?.key ?? "";
  const today = view?.today ?? "";
  const month = location.get("invoice-month") ?? "all";
  const year = location.get("invoice-year") ?? "";
  const from = location.get("invoice-from") ?? "";
  const through = location.get("invoice-through") ?? "";
  const search = location.get("invoice-q")?.slice(0, 100) ?? "";
  const sort = location.get("invoice-sort") ?? "issued";
  const currency = location.get("invoice-currency") ?? "";
  const urgency = location.get("invoice-urgency") ?? "";
  const aging = location.get("invoice-aging") ?? "";
  const cards = location.get("invoice-view") === "cards";
  const currencies = [...new Set(all.map(row => row.currency))].sort();
  const activeFilters = [
    status === "all" ? "" : invoiceStatuses[status], classification === "all" ? "" : invoiceClasses[classification],
    month === "all" ? "" : /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? reportMonth(month) : "",
    year, from && "From " + from, through && "Through " + through, currency,
    project && (availableProjects.find(item => item.id === project)?.name ?? sourceProjects.find(item => item.key === project)?.name),
    search && "Search · " + search, aging && aging + " days overdue", ({
      settled: "Some value settled", month: "Due this month", attention: "Needs attention", sole: "Exclusive project invoices",
      shared: "Shared invoices", other: "Other outstanding",
    } as Record<string, string>)[urgency],
  ].filter(Boolean);
  const setFilter = (updates: Record<string, string | null>, replace = false) =>
    portalNavigate({ ...updates, "invoice-page": null }, replace);
  const cleared = Object.fromEntries(invoiceFilterKeys.map(key => [key, null]));
  const drill = (updates: Record<string, string | null>) => {
    setFilter({ ...cleared, ...updates });
    requestAnimationFrame(() => {
      const heading = document.getElementById("invoice-register-heading");
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView({ block: "start" });
    });
  };
  const matches = all.filter(row => {
    const state = invoiceState(row, today);
    const nameMatch = [row.number, ...row.projects.map(item => item.name), ...(row.sourceProjects?.map(item => item.name) ?? [])]
      .some(name => invoiceSearchText(name).includes(invoiceSearchText(search)));
    if (!nameMatch || (month !== "all" && !row.txnDate.startsWith(month)) || (year && !row.txnDate.startsWith(year)) ||
        (from && row.txnDate < from) || (through && row.txnDate > through) || (currency && row.currency !== currency) ||
        (project && !row.projects.some(item => item.id === project) && !row.sourceProjects?.some(item => item.key === project)) ||
        (status !== "all" && !state[status]) || (classification !== "all" && category(row) !== classification) ||
        (aging && ageOf(row, today) !== aging)) return false;
    return urgency === "settled" ? settled(row) > 0 : urgency === "month" ? state.outstanding && !!row.dueDate &&
      row.dueDate >= today && row.dueDate.startsWith(today.slice(0, 7)) : urgency === "attention" ?
      category(row) === "verification" || state.overdue || state.dueToday :
      urgency === "sole" ? category(row) === "project" && row.projects.length === 1 :
      urgency === "shared" ? category(row) === "project" && row.projects.length > 1 :
      urgency === "other" ? state.outstanding && !state.overdue && !state.dueToday : true;
  }).sort((a, b) => {
    const monetary = a.currency.localeCompare(b.currency);
    return (sort === "balance" ? monetary || remaining(b) - remaining(a) : sort === "amount" ? monetary || b.total - a.total :
      sort === "due" ? (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") : b.txnDate.localeCompare(a.txnDate)) ||
      a.number.localeCompare(b.number);
  });
  const requestedPage = Number(location.get("invoice-page"));
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? Math.min(requestedPage, pages) : 1;
  const [reviews, setReviews] = useState<Record<string, { proof: string; revision?: string }>>({});
  function pdfReview(invoice: Invoice) {
    const review = reviews[invoice.id];
    return review && review.revision === invoice.approval?.revision ? review.proof : undefined;
  }
  async function manage(action: string, body: Record<string, unknown> = {}) {
    setBusy(true);
    setNotice("");
    setFailure("");
    try {
      const result = await client.call<{ count?: number; revoked?: boolean }>(tenant, "invoices/" + action, { method: "POST", body });
      setNotice(action === "sync" ? result.count + " invoices synced from QuickBooks Online." : action === "disconnect" ?
        (result.revoked === false ?
          "Disconnected from this workspace. QuickBooks could not confirm revocation. Review access in QuickBooks." :
          "QuickBooks Online disconnected. Synced invoices and client approvals were cleared.") : body.approved ? "Invoice approved for eligible client members." : "Client invoice approval withdrawn.");
      reload();
    } catch (problem) {
      reload();
      setFailure(problem instanceof ApiError && problem.status === 409 ? "The invoice or connection changed. Review the refreshed information and try again."
        : problem instanceof ApiError && problem.status === 400 ? "Check that linked projects are published and selected client profiles are active."
        : "This action could not be completed. Check the QuickBooks Online connection and retry.");
    } finally { setBusy(false); }
  }
  const setupState = !view ? undefined : !view.canManage ? "Administrator permission required" :
    !view.configured ? "Integration disabled" : authorizationFailed ? "Authorization failed" : !view.connected ? "Connect QuickBooks Online" :
    view.setup && !view.setup.confirmed ? "Company confirmation required" : view.setup?.discovery ? "Customer discovery in progress" :
    view.readyToSync === false ? "Customer selection required" : "Ready to sync";
  const management = <>
    <div className="mi-invoice-operator" aria-label="QuickBooks Online connection">
      <div className="mi-invoice-connection-copy"><span className="mi-invoice-connection-icon"><ReceiptText size={23} aria-hidden="true" /></span><div>
        <p>QuickBooks Online · {view?.configured && view.canManage ? view.connected ? "Connected" : "Disconnected" : "Setup"}</p>
        <h2>{setupState === "Connect QuickBooks Online" ? "Connect your accounting workspace" : setupState}</h2>
        <p>{!view?.canManage ? "Sign in with your authorized Morris Microsoft work account to manage invoice connections." :
          !view.configured ? "Ask the platform administrator to enable the QuickBooks Online integration for this workspace." :
          authorizationFailed ? "Retry authorization with the intended QuickBooks company." :
          !view.connected ? "Authorize invoice access, confirm your company and customer, then run a staff-only sync." :
          view.setup && !view.setup.confirmed ? "Review the company identity below before choosing a customer." :
          view.setup?.discovery ? "Finish verifying the customer’s invoice scope before syncing." :
          view.readyToSync === false ? "Find and verify the customer that belongs to this workspace." :
          "Sync verified invoices for staff review. Client visibility requires separate approval."}</p>
      </div></div>
      {view?.canManage && view.configured ? <div className="mi-invoice-connection-actions">{view.connected ? <>
        <button type="button" disabled={busy || discovering || view.readyToSync === false} onClick={() => void manage("sync")}>Sync invoices</button>
        <button type="button" className="secure-secondary" disabled={busy || discovering} onClick={() => void connect()}>Reconnect</button>
        <button type="button" className="secure-secondary" disabled={busy || discovering} onClick={() => {
          if (window.confirm("Disconnect QuickBooks Online? This removes the synced invoice view and its client approvals from both workspaces.")) void manage("disconnect", { confirm: true });
        }}>Disconnect</button>
      </> : <button type="button" disabled={busy} onClick={() => void connect()}>Connect QuickBooks Online</button>}</div> :
        <PlatformLink href="/control/staff">Administrator access settings</PlatformLink>}
    </div>
    {view?.connected && view.setup && view.canManage && <QboCustomerSetup key={view.setup.company.realm} client={client} tenant={tenant} setup={view.setup} reload={reload}
      month={view.today.slice(0, 7)} onDiscovering={setDiscovering} />}
  </>;
  const registerRows = matches.slice((page - 1) * pageSize, page * pageSize).map(invoice => {
          const state = invoiceState(invoice, view!.today);
          const attention = state.overdue ? "Overdue" : state.dueToday ? "Due today" : state.dueSoon ? "Due soon" : undefined;
          const cents = Math.max(0, invoice.balance);
          const percent = invoice.total > 0 ? Math.round(Math.min(1, Math.max(0, 1 - cents / invoice.total)) * 100) : undefined;
          const label = invoice.number ? "Invoice " + invoice.number : "Invoice without a number";
          const identity = <div className="mi-invoice-identity"><ReceiptText aria-hidden="true" size={20} /><div><h4>{invoice.number ? "Invoice " + invoice.number : "Invoice number unavailable"}</h4>
              <p>{invoice.projects.map(item => item.name).join(" · ") || invoiceClasses[category(invoice)]}</p>
              {invoice.projects.length > 1 && <small>Shared invoice · amount not assigned across projects</small>}
              {staff && invoice.customer && <small>{invoice.customer}</small>}
              {staff && Boolean(invoice.sourceProjects?.length) && <small>QuickBooks: {invoice.sourceProjects!.map(item => item.name).join(" · ")}</small>}</div></div>;
          const details = <dl className="mi-invoice-details"><div><dt>Issued</dt><dd>{shortDate(invoice.txnDate)}</dd></div>
              <div><dt>Due</dt><dd>{shortDate(invoice.dueDate)}</dd></div><div><dt>Total</dt><dd>{money(invoice.total, invoice.currency)}</dd></div></dl>;
          const balance = <div className="mi-invoice-balance"><small>Balance remaining</small><strong>{money(cents, invoice.currency)}</strong>
              {percent !== undefined && <progress max={100} value={percent} aria-label={percent + "% of invoice value no longer outstanding"} />}
              <div className="mi-invoice-chips"><span data-tone={state.paid ? "paid" : "neutral"}>{state.paid ? "Settled" : state.partiallyPaid ? "Partially paid" : invoice.dueDate ? "Unpaid" : "Outstanding"}</span>
              {attention && <span data-tone={state.overdue || state.dueToday ? "urgent" : "soon"}>{attention}</span>}</div>
            </div>;
          const actions = <><InvoicePdfActions client={client} tenant={tenant} invoice={invoice} onReview={staff ? proof =>
              setReviews(old => ({ ...old, [invoice.id]: { proof, revision: invoice.approval?.revision } })) : undefined} />
            {staff && invoice.approval && <div className="mi-invoice-approval">
              <small>{invoice.approval.approved ? "Approved for client" : "Staff only"}</small>
              {invoice.note && <details><summary>Private memo</summary><p>{invoice.note}</p></details>}
              {invoice.pdfAvailable && !pdfReview(invoice) && !invoice.approval.pdfApproved && <small>Review the original PDF before sharing the document.</small>}
              {pdfReview(invoice) && <small>Original PDF reviewed for this approval.</small>}
              {invoice.approval.approved && pdfReview(invoice) && !invoice.approval.pdfApproved && <button type="button" className="secure-secondary"
                disabled={busy} onClick={() => void manage("approval", { id: invoice.id, revision: invoice.approval!.revision,
                  approved: true, ...(invoice.approval!.audience && { audience: invoice.approval!.audience }), pdfReview: pdfReview(invoice) })}>Share reviewed PDF</button>}
              {invoice.unverifiedProjects ? <small>Project verification needed</small> :
                invoice.missingProjectLink && <small>Link every discovered project before client approval</small>}
              {view?.canManage && (!(invoice.unverifiedProjects || invoice.missingProjectLink) || invoice.approval.approved) && <button type="button" className="secure-secondary" disabled={busy} onClick={() => {
                if (!invoice.approval!.approved) {
                  if (!invoice.projects.length) { void reviewAudience(invoice); return; }
                  if (!window.confirm("Approve this invoice for client members who can access every linked project?")) return;
                }
                void manage("approval", { id: invoice.id, revision: invoice.approval!.revision, approved: !invoice.approval!.approved, ...(!invoice.approval!.approved && { pdfReview: pdfReview(invoice) }) });
              }}>{invoice.approval.approved ? "Withdraw approval" : invoice.projects.length ? "Approve for client" : "Review client audience"}</button>}
            </div>}</>;
          return cards ? <article className="mi-invoice-row" key={invoice.id} aria-label={label}>
            {identity}{details}{balance}{actions}
          </article> : <tr className="mi-invoice-row" key={invoice.id} aria-label={label}>
            <th scope="row">{identity}</th><td>{details}</td><td>{balance}</td><td>{actions}</td>
          </tr>;
        });

  return <section className="mi-invoices" aria-label="Invoices" aria-busy={busy}>
    <WorkspaceBanner title="Invoices" headingId={staff ? "staff-page-title" : undefined}
      eyebrow={<><ReceiptText size={15} aria-hidden="true" /> Billing</>}
      description={staff ? "Review balances and control which invoices are visible to the client." : "See approved invoices, upcoming due dates, and what remains to be paid."}
      actions={(bannerActions || view?.syncedAt) && <>{bannerActions}{view?.syncedAt && <p className="mi-invoice-freshness">Last successful sync <time dateTime={view.syncedAt}>{syncDate.format(new Date(view.syncedAt))} Regina</time></p>}</>} />
    {view?.freshness === "stale" && <aside className="mi-invoice-stale" role="status">
      <CalendarClock size={20} aria-hidden="true" /><div><strong>Balances may be out of date</strong>
      <p>Amounts and alerts use the last successful sync. Recent payments or credits may still be missing.</p></div>
    </aside>}
    {all.length > 0 && <InvoiceIntelligence rows={all} today={today} filter={drill} />}
    {staff && setupState && <details className="mi-qbo-management" open={setupState !== "Ready to sync" || !view?.setup?.root || undefined}>
      <summary>Manage QuickBooks connection and project mappings</summary><div>{management}</div>
    </details>}
    {(notice || busy) && <p role="status" className="mi-invoice-feedback">{busy ? "Working with QuickBooks Online…" : notice}</p>}
    {(error || failure) && <p role="alert" className="mi-invoice-feedback">{failure || error} {error && <button type="button" onClick={reload}>Retry</button>}</p>}
    {!view && !error && <p role="status" className="mi-invoice-empty">Loading invoices…</p>}
    {view && !all.length && (!staff || view.freshness !== "unavailable" || setupState === "Ready to sync") && <div className="mi-invoice-empty"><ReceiptText size={28} aria-hidden="true" />
      <h3>{view.freshness === "unavailable" ? "Invoice balances unavailable" : staff ? "No invoices in the last sync" : "No approved invoices yet"}</h3>
      <p>{view.freshness === "unavailable" ? staff && view.configured
        ? "Run the first successful sync to see verified balances."
        : "Verified invoice balances are unavailable. Contact Morris Interactive if you need a current balance."
        : staff ? "The last complete snapshot contained no invoices in the verified customer scope."
        : "Invoices will appear here once Morris Interactive approves them for your workspace."}</p></div>}
    {all.length > 0 && <>

      <section className="mi-invoice-register" aria-labelledby="invoice-register-heading">
        <div className="mi-invoice-register-head"><div><h3 id="invoice-register-heading" tabIndex={-1}>Invoice register</h3>
          <p>{matches.length} matching {matches.length === 1 ? "invoice" : "invoices"} · {all.length} total</p></div>
          <div className="mi-invoice-display">
            <button type="button" className="secure-secondary" aria-pressed={!cards} onClick={() => setFilter({ "invoice-view": null })}>Table</button>
            <button type="button" className="secure-secondary" aria-pressed={cards} onClick={() => setFilter({ "invoice-view": "cards" })}>Cards</button>
            <button type="button" className="secure-secondary" disabled={!activeFilters.length && sort === "issued"} onClick={() => setFilter({ ...cleared, "invoice-sort": null })}>Clear filters</button>
          </div>
        </div>
        <div className="mi-invoice-filter-chips" aria-label="Invoice quick filters">
          <button type="button" aria-pressed={status === "all" && classification === "all"} onClick={() => setFilter({ "invoice-status": null, "invoice-class": null, "invoice-urgency": null, "invoice-aging": null })}>All invoices <b>{all.length}</b></button>
          {invoiceQuickStates.map(key => <button type="button" key={key} aria-pressed={status === key}
            onClick={() => setFilter({ "invoice-status": status === key ? null : key, "invoice-urgency": null, "invoice-aging": null })}>
            {invoiceStatuses[key]} <b>{all.filter(row => invoiceState(row, today)[key]).length}</b></button>)}
          {(Object.keys(invoiceClasses) as InvoiceClass[]).filter(key => staff || key !== "verification").map(key =>
            <button type="button" key={key} aria-pressed={classification === key} onClick={() => setFilter({ "invoice-class": classification === key ? null : key, "invoice-urgency": null })}>
              {key === "verification" ? "Needs verification" : invoiceClasses[key]} <b>{all.filter(row => category(row) === key).length}</b></button>)}
        </div>
        <div className="mi-invoice-filters">
          <label className="mi-invoice-search">Search invoices<input type="search" placeholder="Invoice number or project name" maxLength={100}
            value={search} onChange={e => setFilter({ "invoice-q": e.target.value || null }, true)} /></label>
          <label>Payment status<select value={status} onChange={e => setFilter({ "invoice-status": e.target.value === "all" ? null : e.target.value, "invoice-urgency": null, "invoice-aging": null })}>
            <option value="all">All statuses</option>{Object.entries(invoiceStatuses).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></label>
          <label>Invoice year<select value={year} onChange={e => setFilter({ "invoice-year": e.target.value || null, "invoice-month": null })}>
            <option value="">All years</option>{years.map(value => <option key={value}>{value}</option>)}</select></label>
          <label>Invoice month<select value={month} onChange={e => setFilter({ "invoice-month": e.target.value === "all" ? null : e.target.value })}>
            <option value="all">All months</option>{months.filter(value => !year || value.startsWith(year)).map(value => <option value={value} key={value}>{reportMonth(value)}</option>)}</select></label>
          <label>From date<input type="date" value={from} onChange={e => setFilter({ "invoice-from": e.target.value || null })} /></label>
          <label>Through date<input type="date" value={through} onChange={e => setFilter({ "invoice-through": e.target.value || null })} /></label>
          <label>Project<select aria-label="Project" value={project} onChange={e => setFilter({ "invoice-project": e.target.value || null })}>
            <option value="">All projects</option>{availableProjects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            {sourceProjects.length > 0 && <optgroup label="Discovered in QuickBooks">{sourceProjects.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}</optgroup>}</select></label>
          <label>Sort invoices<select value={sort} onChange={e => setFilter({ "invoice-sort": e.target.value })}>
            <option value="issued">Newest issued first</option><option value="balance">Highest balance</option>
            <option value="due">Earliest due date</option><option value="amount">Highest invoice amount</option>
          </select></label>
        </div>
        {activeFilters.length > 0 && <p className="mi-invoice-active-filters" aria-label="Active invoice filters">{activeFilters.map((label, i) => <span key={i}>{label}</span>)}</p>}
        <div className="mi-invoice-filtered-totals"><div><span>Matching invoice value</span><strong>{totals(matches, row => row.total, currencies)}</strong></div>
          <div><span>Matching amount outstanding</span><strong>{totals(matches, remaining, currencies)}</strong></div><div><span>Matching settled value</span><strong>{totals(matches, settled, currencies)}</strong></div></div>
        {matches.length === 0 && <p className="mi-invoice-empty">No invoices match these filters.</p>}
        {matches.length > 0 && (cards ? <div className="mi-invoice-card-grid" aria-label="Invoice cards">{registerRows}</div> :
          <div className="mi-invoice-table" tabIndex={0} role="region" aria-label="Scrollable invoice table">
            <table aria-label="Invoice register table">
              <thead><tr>{["Invoice and project", "Dates and invoice value", "Balance and status", "Document and approval"].map(column =>
                <th key={column} scope="col">{column}</th>)}</tr></thead>
              <tbody>{registerRows}</tbody>
            </table>
          </div>)}
        {pages > 1 && <nav className="mi-invoice-pagination" aria-label="Invoice pages">
          <button className="secure-secondary" disabled={page === 1} onClick={() => portalNavigate({ "invoice-page": String(page - 1) })}>Previous</button>
          <span>Page {page} of {pages}</span>
          <button className="secure-secondary" disabled={page === pages} onClick={() => portalNavigate({ "invoice-page": String(page + 1) })}>Next</button>
        </nav>}
      </section>
    </>}
    {approval && <dialog className="mi-invoice-audience" aria-labelledby="mi-invoice-audience-title" ref={approvalDialog} onClose={() => setApproval(undefined)}>
      <form onSubmit={e => {
        e.preventDefault();
        approvalDialog.current?.close();
        void manage("approval", { id: approval.id, revision: approval.approval!.revision, approved: true, audience, pdfReview: pdfReview(approval) });
      }}>
        <h3 id="mi-invoice-audience-title">Choose who can see invoice {approval.number}</h3>
        <p>This invoice has no linked project. It stays private unless you select its intended client access profiles.</p>
        {!profiles ? <p role="status">Loading approved profiles…</p> : profiles.length ? <fieldset><legend>Approved profiles</legend>
          {profiles.map(profile => <label key={profile.id}><input type="checkbox" checked={audience.includes(profile.id)}
            onChange={e => setAudience(old => e.target.checked ? [...old, profile.id] : old.filter(id => id !== profile.id))} />
            {profile.label} · {profile.id.slice(-8)}</label>)}</fieldset> :
          <p>No approved client profiles are available to select.</p>}
        <div className="mi-invoice-pagination">
          <button type="button" className="secure-secondary" onClick={() => approvalDialog.current?.close()}>Cancel</button>
          <button type="submit" disabled={!profiles?.length || !audience.length || busy}>Approve selected profiles</button>
        </div>
      </form>
    </dialog>}
  </section>;
}
