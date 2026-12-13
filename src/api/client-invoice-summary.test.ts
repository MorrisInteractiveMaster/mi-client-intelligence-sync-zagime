import assert from "node:assert/strict";
import test from "node:test";
import type { Invoice } from "../projects/invoices";
import { clientBalances, clientInvoiceStatus, hasFinancialPulse } from "./client-invoice-summary";

const today = "2026-12-13";
const sample = (id: string, balance: number, dueDate?: string, currency = "CAD"): Invoice => ({
  id, number: id, txnDate: "2026-11-01", total: 10000, balance, dueDate, currency, projects: [],
});

test("client balance uses exact remaining amounts and never estimates overdue from issue date", () => {
  const rows = [sample("settled", 0, "2026-12-01"), sample("partial", 777, "2026-12-12"),
    sample("due", 2200, today), sample("unknown", 10000), sample("other", 5000, today, "USD")];
  assert.deepEqual(rows.map(row => clientInvoiceStatus(row, today)), ["paid", "overdue", "outstanding", "outstanding", "outstanding"]);
  assert.deepEqual(clientBalances(rows, today), [
    { currency: "CAD", outstanding: 12977, overdue: 777, settled: 27023, percent: 68 },
    { currency: "USD", outstanding: 5000, overdue: 0, settled: 5000, percent: 50 },
  ]);
});

test("missing snapshots and atypical adjustments cannot create a misleading payment total", () => {
  const invoices = [sample("credit", -500), sample("open", 11000, today)];
  assert.deepEqual(clientBalances(invoices, today), [
    { currency: "CAD", outstanding: 11000, overdue: 0, settled: undefined, percent: undefined },
  ]);
  const syncedAt = "2026-12-01T00:00:00Z";
  assert.equal(hasFinancialPulse({ today, freshness: "unavailable", syncedAt, invoices }), false);
  assert.equal(hasFinancialPulse({ today, freshness: "current", invoices }), false);
  assert.equal(hasFinancialPulse({ today, freshness: "current", syncedAt, invoices: [] }), false);
  assert.equal(hasFinancialPulse({ today, freshness: "stale", syncedAt, invoices }), true);
});
