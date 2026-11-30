import type { QboSetup } from "./qbo-discovery";
export type InvoiceStatus = "paid" | "partiallyPaid" | "unpaid" | "outstanding" | "dueToday" | "dueSoon" | "overdue";
export const invoiceStatuses: Record<InvoiceStatus, string> = {
  paid: "Paid or settled", partiallyPaid: "Partially paid", unpaid: "Unpaid", outstanding: "Outstanding", dueToday: "Due today", dueSoon: "Due soon", overdue: "Overdue",
};

export type InvoiceClass = "direct" | "project" | "verification";
export const invoiceClasses: Record<InvoiceClass, string> = {
  direct: "Direct client", project: "Project invoice", verification: "Project verification required",
};

export type Invoice = {
  id: string;
  number: string;
  txnDate: string;
  dueDate?: string;
  currency: string;
  total: number;
  balance: number;
  classification?: InvoiceClass;
  pdfAvailable?: boolean;
  projects: { id: string; name: string }[];
  customer?: string;
  sourceProjects?: { key: string; name: string }[];
  unverifiedProjects?: boolean;
  missingProjectLink?: boolean;
  note?: string;
  approval?: { revision: string; pdfApproved?: boolean };
};

export type InvoiceView = {
  invoices: Invoice[];
  today: string;
  configured?: boolean;
  connected?: boolean;
  canManage?: boolean;
  canManageFinance?: boolean;
  readyToSync?: boolean;
  setup?: QboSetup;
  syncedAt?: string;
  freshness: InvoiceFreshness;
};

export type InvoiceFreshness = "unavailable" | "current" | "stale";

export function invoiceFreshness(now: number, syncedAt?: string, failedAt?: string): InvoiceFreshness {
  const success = Date.parse(syncedAt ?? "");
  if (!Number.isFinite(success)) return "unavailable";
  const failed = Date.parse(failedAt ?? "");
  return now - success >= 26 * 60 * 60 * 1000 || failed >= success ? "stale" : "current";
}

export function invoiceState(invoice: Pick<Invoice, "balance" | "total" | "dueDate">, today: string) {
  const days = invoice.dueDate
    ? Math.round((Date.parse(invoice.dueDate) - Date.parse(today)) / 86_400_000)
    : undefined;
  const outstanding = invoice.balance > 0;
  const paid = !outstanding;
  const partiallyPaid = outstanding && invoice.balance < invoice.total;
  const overdue = outstanding && days !== undefined && days < 0;
  const dueSoon = outstanding && days !== undefined && days >= 0 && days <= 7;
  const unpaid = outstanding && invoice.balance === invoice.total && days !== undefined && days >= 0;
  return { outstanding, paid, partiallyPaid, unpaid, overdue, dueSoon, dueToday: outstanding && days === 0 };
}

export function invoiceFraction(currency: string) {
  return new Intl.NumberFormat("en-CA", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

/** Ratios use a 0–1 scale. Exceptional ledger values are shown separately. */
export function invoiceRatio(part: number, whole: number) {
  return Number.isSafeInteger(part) && Number.isSafeInteger(whole) && whole > 0 && part >= 0 && part <= whole ? part / whole : undefined;
}
export function invoicePercent(ratio: number | undefined) {
  return ratio !== undefined && ratio >= 0 && ratio <= 1 ? Math.round(ratio * 100) : undefined;
}
export function settlementRatio(rows: readonly Pick<Invoice, "balance" | "total">[]) {
  if (rows.some(row => row.total < 0 || row.balance < 0 || row.balance > row.total)) return undefined;
  return invoiceRatio(rows.reduce((sum, row) => sum + row.total - row.balance, 0), rows.reduce((sum, row) => sum + row.total, 0));
}
