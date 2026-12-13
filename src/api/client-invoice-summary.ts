import { invoicePercent, invoiceState, settlementRatio, type Invoice, type InvoiceView } from "../projects/invoices";

export type ClientInvoiceStatus = "paid" | "outstanding" | "overdue";
export const clientInvoiceLabels: Record<ClientInvoiceStatus, string> = {
  paid: "Paid", outstanding: "Outstanding", overdue: "Overdue",
};

export function clientInvoiceStatus(row: Invoice, today: string): ClientInvoiceStatus {
  const { paid, overdue } = invoiceState(row, today);
  return paid ? "paid" : overdue ? "overdue" : "outstanding";
}

export function hasFinancialPulse(view?: InvoiceView): view is InvoiceView & { syncedAt: string } {
  return Boolean(view && view.freshness !== "unavailable" && view.syncedAt && view.invoices.length);
}

// Amounts are in currency minor units. A reduction in Balance may include
// applied credits. Invoice-only data cannot establish cash receipts or dates.
export function clientBalances(rows: Invoice[], today: string) {
  const groups = new Map<string, Invoice[]>();
  for (const row of rows) {
    const existing = groups.get(row.currency);
    if (existing) existing.push(row);
    else groups.set(row.currency, [row]);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([currency, invoices]) => {
    let outstanding = 0, overdue = 0, settled = 0, hasAdjustment = false;
    for (const row of invoices) {
      outstanding += Math.max(0, row.balance);
      if (invoiceState(row, today).overdue) overdue += row.balance;
      if (row.total < 0 || row.balance < 0 || row.balance > row.total) hasAdjustment = true;
      else settled += row.total - row.balance;
    }
    return {
      currency, outstanding, overdue,
      settled: hasAdjustment ? undefined : settled,
      percent: invoicePercent(settlementRatio(invoices)),
    };
  });
}
