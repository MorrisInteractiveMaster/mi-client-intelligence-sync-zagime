import { CalendarClock, CircleDollarSign } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { invoiceFraction, invoiceRatio, invoicePercent, invoiceState, settlementRatio, type Invoice, type InvoiceClass } from "../projects/invoices";
import { reportMonth } from "./dashboard-format";

export const money = (amount: number, currency: string) =>
  new Intl.NumberFormat("en-CA", { style: "currency", currency, currencyDisplay: "code" }).format(amount / 10 ** invoiceFraction(currency));
export const remaining = (row: Invoice) => Math.max(0, row.balance);
export const settled = (row: Invoice) => Math.max(0, row.total - remaining(row));
export const category = (row: Invoice): InvoiceClass =>
  row.classification ?? (row.unverifiedProjects || row.missingProjectLink ? "verification" : row.projects.length ? "project" : "direct");

export function totals(rows: readonly Invoice[], value: (row: Invoice) => number, currencies = [...new Set(rows.map(row => row.currency))].sort()) {
  return currencies.map(currency => money(rows.filter(row => row.currency === currency).reduce((sum, row) => sum + value(row), 0), currency)).join(" · ");
}

export const ageOf = (row: Invoice, today: string) => {
  const days = row.dueDate ? Math.floor((Date.parse(today) - Date.parse(row.dueDate)) / 86_400_000) : 0;
  return !remaining(row) || days <= 0 ? "" : days <= 30 ? "1–30" : days <= 60 ? "31–60" : days <= 90 ? "61–90" : "91+";
};
const issued = (row: Invoice) => row.txnDate.slice(0, 7);
const total = (row: Invoice) => row.total;
const amount = (rows: readonly Invoice[], value: (row: Invoice) => number) => rows.reduce((sum, row) => sum + value(row), 0);
const statusFilter = (status: string) => ({ "invoice-status": status });
type Filter = (filter: Record<string, string | null>) => void;

function MetricMoney({ value }: { value: string }) {
  return <>{value.split(" · ").map(formatted => {
    const parts = formatted.match(/^(-?)([A-Z]{3})\s+(.+)$/);
    return parts ? <span className="mi-finance-amount" key={formatted}>
      <small>{parts[2]}</small> <span>{parts[1] + parts[3]}</span>
    </span> : <span key={formatted}>{formatted}</span>;
  })}</>;
}

function InvoiceCount({ value }: { value: number }) {
  const [visible, setVisible] = useState(value);
  const previous = useRef(0);
  useEffect(() => {
    const from = previous.current;
    previous.current = value;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { setVisible(value); return; }
    const start = performance.now();
    let frame = 0;
    function tick(at: number) {
      const ratio = Math.max(0, Math.min(1, (at - start) / 240));
      setVisible(Math.round(from + (value - from) * (1 - (1 - ratio) ** 3)));
      if (ratio < 1) frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return <><span className="mi-finance-count-sr">{value}</span><span aria-hidden="true">{visible}</span></>;
}

const monthNames = new Intl.DateTimeFormat("en-CA", { month: "short", timeZone: "UTC" });
function IssuanceColumns({ rows, currency, year, cohort, filter }: {
  rows: Invoice[]; currency: string; year: string; cohort: boolean; filter: Filter;
}) {
  const months = Array.from({ length: 12 }, (_, i) => {
    const key = year + "-" + String(i + 1).padStart(2, "0");
    const matches = rows.filter(row => issued(row) === key);
    return { key, matches, value: amount(matches, cohort ? remaining : total), short: monthNames.format(new Date(key + "-01T00:00:00Z")) };
  });
  const [focused, setFocused] = useState<string>();
  const item = months.find(month => month.key === focused);
  const scale = Math.max(1, ...months.map(month => Math.abs(month.value)));
  const negatives = months.some(month => month.value < 0);
  const nonzero = months.some(month => month.value);
  return <>
    {nonzero ? <div className="mi-finance-columns" data-negative={negatives}>
      {months.map(month => {
        const label = reportMonth(month.key) + " · " + money(month.value, currency) + " · " + month.matches.length + " invoices";
        return <button type="button" key={month.key} aria-label={label} title={label}
          onFocus={() => setFocused(month.key)} onMouseEnter={() => setFocused(month.key)} disabled={!month.matches.length}
          onClick={() => filter({ "invoice-month": month.key })}>
          <span className="mi-finance-column-track" aria-hidden="true"><i data-credit={month.value < 0}
            style={{ "--mi-column-value": (invoicePercent(invoiceRatio(Math.abs(month.value), scale)) ?? 0) + "%" } as CSSProperties} /></span>
          <span>{month.short}</span>
        </button>;
      })}
    </div> : <p className="mi-finance-chart-empty">{cohort ? "No outstanding balance in this year’s issuance cohorts." : "No invoiced value in this reporting year."}</p>}
    {nonzero && <p className="mi-finance-column-caption">{item ? reportMonth(item.key) + " · " + money(item.value, currency) :
      negatives ? "Credits or adjustments are plotted below the baseline." : "Select a month to open its invoice register."}</p>}
  </>;
}

export function InvoiceIntelligence({ rows, today, filter, history }: { rows: Invoice[]; today: string; filter: Filter; history?: boolean }) {
  const currencies = [...new Set(rows.map(row => row.currency))].sort();
  const [selected, setSelected] = useState("");
  const currency = currencies.includes(selected) ? selected : currencies[0];
  const data = rows.filter(row => row.currency === currency);
  const years = [...new Set(rows.map(row => row.txnDate.slice(0, 4)))].sort().reverse();
  const [selectedYear, setYear] = useState("");
  const year = years.includes(selectedYear) ? selectedYear : years[0];
  const [cohort, setCohort] = useState(false);
  const chartFilter: Filter = updates => filter({ ...updates, "invoice-currency": currency });
  const balance = amount(data, remaining);
  const settlement = invoicePercent(settlementRatio(data));
  const hasAdjustments = data.some(row => row.total < 0 || row.balance < 0 || row.balance > row.total);
  const selection = currencies.length > 1 && <label>Chart currency<select value={currency} onChange={event => setSelected(event.target.value)}>
    {currencies.map(code => <option key={code}>{code}</option>)}</select></label>;
  const aging = ["1–30", "31–60", "61–90", "91+"].map(label =>
    ({ label, value: amount(data.filter(row => ageOf(row, today) === label), remaining) })).filter(bucket => bucket.value > 0);
  if (history) return <section className="mi-finance mi-finance-history" aria-label="Invoice history and aging">
    <div className="mi-finance-section-title"><h2>Invoice activity</h2>{selection}</div>
    <div className="mi-finance-grid">
      <section className="mi-finance-chart">
        <div className="mi-finance-section-title">
          <h3>{cohort ? "Outstanding by issuance month" : "Monthly invoice issuance"}</h3>
          <label>Reporting year<select value={year} onChange={event => setYear(event.target.value)}>{years.map(y => <option key={y}>{y}</option>)}</select></label>
        </div>
        <button className="secure-secondary mi-finance-chart-mode" type="button" aria-pressed={cohort} onClick={() => setCohort(!cohort)}>
          {cohort ? "Show invoice issuance" : "Show outstanding by issuance month"}
        </button>
        {cohort && <p>Current balances, grouped by original invoice date.</p>}
        <IssuanceColumns key={year + ":" + currency + ":" + cohort} rows={data} currency={currency} year={year} cohort={cohort} filter={chartFilter} />
      </section>
      {aging.length > 0 && <section className="mi-finance-chart"><h3>Overdue aging</h3><p>Days past the due date</p>
        <ul>{aging.map(bucket => <li key={bucket.label}><button type="button" className="mi-finance-bar" data-tone="red"
          onClick={() => chartFilter({ "invoice-aging": bucket.label })}><span>{bucket.label} days</span><strong>{money(bucket.value, currency)}</strong>
          <span className="mi-finance-track" aria-hidden="true"><i style={{
            inlineSize: invoicePercent(invoiceRatio(bucket.value, Math.max(...aging.map(i => i.value)))) + "%",
          }} /></span></button></li>)}</ul></section>}
    </div>
  </section>;

  const status = (row: Invoice) => invoiceState(row, today);
  const overdue = data.filter(row => status(row).overdue);
  const todayRows = data.filter(row => status(row).dueToday);
  const pastDue = amount(overdue, remaining);
  const dueNow = amount(todayRows, remaining);
  const a = invoiceRatio(pastDue, balance) ?? 0;
  const b = invoiceRatio(pastDue + dueNow, balance) ?? 0;
  const areas = [
    { label: "Overdue", tone: "red", value: pastDue, filter: statusFilter("overdue") },
    { label: "Due today", tone: "gold", value: dueNow, filter: statusFilter("dueToday") },
    { label: "Other outstanding", tone: "blue", value: balance - pastDue - dueNow, filter: { "invoice-urgency": "other" } },
  ];
  const primary = [
    ["Total invoiced", totals(rows, total), "blue", "all"],
    ["Outstanding balance", totals(rows, remaining), "blue", "outstanding"],
    ["Overdue balance", totals(rows.filter(row => status(row).overdue), remaining, currencies), "red", "overdue"],
    ["Due today", totals(rows.filter(row => status(row).dueToday), remaining, currencies), "gold", "dueToday"],
  ];
  const support = [
    { label: "Settled value", value: totals(rows, settled), filter: statusFilter("paid") },
    { label: "Upcoming payments", value: totals(rows.filter(row => status(row).dueSoon && !status(row).dueToday), remaining, currencies), filter: { "invoice-urgency": "upcoming" } },
    { label: "Invoices", value: rows.length, filter: {} },
    { label: "Direct client", value: rows.filter(row => category(row) === "direct").length, filter: { "invoice-class": "direct" } },
    { label: "Project invoices", value: rows.filter(row => category(row) === "project").length, filter: { "invoice-class": "project" } },
    ...(rows.some(row => category(row) === "verification") ? [{ label: "Project verification", value: rows.filter(row => category(row) === "verification").length, filter: { "invoice-class": "verification" } }] : []),
  ];
  return <section className="mi-finance" aria-label="Financial intelligence">
    <div className="mi-finance-kpis">{primary.map(([label, value, tone, key], index) => {
      const Icon = index < 2 ? CircleDollarSign : CalendarClock;
      return <button type="button" key={label} data-tone={tone} onClick={() => filter(key === "all" ? {} : statusFilter(key))}>
        <span>{label}</span><Icon size={17} aria-hidden="true" /><strong className="mi-finance-primary-money"><MetricMoney value={value} /></strong>
      </button>;
    })}</div>
    <div className="mi-finance-section-title"><h2>Portfolio balances</h2><span>All invoice dates</span>{selection}</div>
    <div className="mi-finance-grid">
      {balance > 0 && <section className="mi-finance-chart mi-finance-composition"><h3>Outstanding balance composition</h3>
        <div className="mi-finance-donut-wrap">
          <div className="mi-finance-ring" data-interactive="true" onClick={event => {
            const rect = event.currentTarget.getBoundingClientRect();
            const x = event.clientX - rect.left - rect.width / 2, y = event.clientY - rect.top - rect.height / 2;
            if (Math.hypot(x, y) < rect.width * .35) return;
            const turn = (Math.atan2(x, -y) / (2 * Math.PI) + 1) % 1;
            chartFilter(areas[turn < a ? 0 : turn < b ? 1 : 2].filter as Parameters<Filter>[0]);
          }} style={{ "--mi-finance-donut":
            "conic-gradient(var(--fin-red) 0 " + a + "turn, var(--fin-gold) " + a + "turn " + b + "turn, var(--fin-blue) " + b + "turn 1turn)",
          } as CSSProperties} aria-hidden="true"><span><strong>{invoicePercent(a)}%</strong><small>Overdue</small></span></div>
          <ul>{areas.filter(item => item.value > 0).map(item => <li key={item.label}><button type="button" data-tone={item.tone}
            onClick={() => chartFilter(item.filter as Parameters<Filter>[0])}>
            <span>{item.label} <small>{invoicePercent(invoiceRatio(item.value, balance))}%</small></span><b>{money(item.value, currency)}</b>
          </button></li>)}</ul>
        </div>
      </section>}
      <section className="mi-finance-chart mi-finance-settlement"><h3>Settlement progress</h3>
        {settlement === undefined ? <p>{hasAdjustments ? "Percentage unavailable due to credit or balance adjustments." : "No positive invoiced value in this currency."}</p> :
          <button className="mi-finance-bar" type="button" data-tone="green" onClick={() => chartFilter(statusFilter("paid"))}>
            <span>Settled share by value</span><strong>{settlement}%</strong>
            <span className="mi-finance-track" aria-hidden="true"><i style={{ inlineSize: settlement + "%" }} /></span>
          </button>}
        <p>Settled value includes payments, credits and adjustments.</p>
        <div className="mi-finance-support">{support.map(item => <button type="button" key={item.label}
          onClick={() => filter(item.filter as Parameters<Filter>[0])}><span>{item.label}</span>
          <strong>{typeof item.value === "number" ? <InvoiceCount value={item.value} /> : <MetricMoney value={item.value} />}</strong></button>)}</div>
      </section>
    </div>
  </section>;
}
