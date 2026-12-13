import type { InvoiceView } from "../projects/invoices";
import { invoicePercent, invoiceState, settlementRatio } from "../projects/invoices";
import type { SecuredApiClient } from "./client";
import { category, money, remaining, settled, totals } from "./InvoiceIntelligence";
import { clientBalances, clientInvoiceLabels, clientInvoiceStatus } from "./client-invoice-summary";
import { InvoicePdfActions } from "./InvoicePdf";

export function invoiceProjectScope(id: string, hierarchy: ReadonlyArray<{ id: string; parentId?: string }>) {
  const scope = new Set([id]);
  for (;;) {
    const size = scope.size;
    for (const project of hierarchy) if (project.parentId && scope.has(project.parentId)) scope.add(project.id);
    if (size === scope.size) return scope;
  }
}

export function ProjectInvoices({ view, scope, client, tenant, staff }: {
  view?: InvoiceView; scope: Set<string>; client: SecuredApiClient; tenant: string; staff?: boolean;
}) {
  if (!view || staff && !view.configured) return null;
  const associated = view.invoices.filter(invoice => invoice.projects.some(project => scope.has(project.id)));
  const included = associated.filter(invoice => category(invoice) === "project" && invoice.projects.every(project => scope.has(project.id)));
  const shared = associated.filter(invoice => !included.includes(invoice));
  const currencies = [...new Set(included.map(invoice => invoice.currency))].sort();
  const totalsFor = (field: (row: InvoiceView["invoices"][number]) => number) => totals(included, field, currencies) || "—";
  const metrics = !staff ? clientBalances(included, view.today).flatMap(group => [
    ["Outstanding", money(group.outstanding, group.currency)],
    ["Overdue", money(group.overdue, group.currency)],
    ...(group.settled === undefined ? [] : [["Paid or credited", money(group.settled, group.currency)]]),
  ]) : [
    ["Total invoiced", totalsFor(row => row.total)],
    ["Outstanding", totalsFor(remaining)],
    ["Overdue", totalsFor(row => invoiceState(row, view.today).overdue ? remaining(row) : 0)],
    ["Upcoming payments", totalsFor(row => invoiceState(row, view.today).dueSoon ? remaining(row) : 0)],
    ["Settled value", totalsFor(settled)],
    ["Settlement progress", currencies.map(currency => {
      const byCurrency = included.filter(row => row.currency === currency);
      const ratio = invoicePercent(settlementRatio(byCurrency));
      return currency + " " + (ratio === undefined ? "Unavailable" : ratio + "%");
    }).join(" · ") || "—"],
  ];
  return <section className="mi-project-invoices" aria-label="Project invoices"><h3>Invoices</h3>
    {view.freshness === "stale" && <p role="status">Showing the last successful invoice snapshot. Balances may be out of date.</p>}
    {view.freshness === "unavailable" ? <p>Verified invoice balances are unavailable.</p> : associated.length ? <>
      {included.length > 0 && <dl className="mi-project-invoice-metrics">{metrics.map(([label, value], index) => <div key={label + index}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
      {shared.length > 0 && <p>{shared.length} shared or unresolved {shared.length === 1 ? "invoice is" : "invoices are"} listed separately from project totals.</p>}
      <ul className="mi-project-invoice-list">{associated.map(invoice => {
        const state = invoiceState(invoice, view.today);
        return <li key={invoice.id}><div><strong>Invoice {invoice.number || "number unavailable"}</strong><small>
          {invoice.projects.length > 1 ? "Shared invoice · " : ""}{!staff ? clientInvoiceLabels[clientInvoiceStatus(invoice, view.today)] : state.overdue ? "Overdue" : state.dueToday ? "Due today" : state.paid ? "Settled" : "Outstanding"}</small></div>
          <div><strong>{money(remaining(invoice), invoice.currency)}</strong><small> remaining</small></div>
          <InvoicePdfActions tenant={tenant} client={client} invoice={invoice} /></li>;
      })}</ul></> : <p>{staff ? "No verified invoices are linked to this project." : "No accessible invoices are linked to this project."}</p>}
  </section>;
}
