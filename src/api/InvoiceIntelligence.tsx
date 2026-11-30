import { CalendarClock, CircleDollarSign, ReceiptText } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { invoiceClasses, invoiceFraction, invoiceState, type Invoice, type InvoiceClass } from "../projects/invoices";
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

const statusFor = (row: Invoice, today: string) => invoiceState(row, today);
const daysLate = (row: Invoice, today: string) => row.dueDate ? Math.floor((Date.parse(today) - Date.parse(row.dueDate)) / 86_400_000) : 0;
export const ageOf = (row: Invoice, today: string) => {
  const days = daysLate(row, today);
  return !remaining(row) || days <= 0 ? "" : days <= 30 ? "1–30" : days <= 60 ? "31–60" : days <= 90 ? "61–90" : "91+";
};
const issuance = (row: Invoice) => row.txnDate.slice(0, 7);
const total = (row: Invoice) => row.total;
type Filters = Record<string, string | null>;
type Filter = (filter: Filters) => void;
type ChartRow = { label: string; value: number; text: string; tone?: string; filter: Filters };
const percent = (ratio: number) => Math.round(ratio * 100);
function Bars({ title, subtitle, values, filter, maximum }: { title: string; subtitle?: string; values: ChartRow[]; filter: Filter; maximum?: number }) {
  const largest = maximum ?? Math.max(1, ...values.map(row => row.value));
  return <section className="mi-finance-chart"><h3>{title}</h3>{subtitle && <p>{subtitle}</p>}
    {values.length ? <ul>{values.map(row => <li key={row.label}><button type="button" className="mi-finance-bar" onClick={() => filter(row.filter)}
      data-tone={row.tone ?? "blue"} title={row.label + " · " + row.text}>
      <span>{row.label}</span><strong>{row.text}</strong>
      <span className="mi-finance-track" aria-hidden="true"><i style={{ inlineSize: percent(row.value / largest) + "%" }} /></span>
    </button></li>)}</ul> : <p className="mi-finance-chart-empty">No values in this portfolio.</p>}
  </section>;
}
function InvoiceCount({ value }: { value: number }) {
  const [visible, setVisible] = useState(0);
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
  return <><span className="mi-finance-count-sr">{value}</span><span className="mi-finance-count" aria-hidden="true">{visible}</span></>;
}

export function InvoiceIntelligence({ rows, today, filter }: { rows: Invoice[]; today: string; filter: Filter }) {
  const currencies = [...new Set(rows.map(row => row.currency))].sort();
  const [selected, setSelected] = useState("");
  const currency = currencies.includes(selected) ? selected : currencies[0];
  const data = rows.filter(row => row.currency === currency);
  const amount = (values: Invoice[], accessor: (row: Invoice) => number) => values.reduce((sum, row) => sum + accessor(row), 0);
  const categoryFilter = (classification: InvoiceClass) => ({ "invoice-class": classification });
  const statusFilter = (status: string) => ({ "invoice-status": status });
  const chartRow = (label: string, values: Invoice[], field: (row: Invoice) => number, filter: Filters, tone?: string): ChartRow => {
    const value = amount(values, field);
    return { label, value, text: money(value, currency), filter, tone };
  };
  const chartFilter: Filter = updates => filter({ ...updates, "invoice-currency": currency });
  const billed = amount(data, total);
  const closed = amount(data, settled);
  const balanceAreas = [
    chartRow("Overdue", data.filter(i => statusFor(i, today).overdue), remaining, statusFilter("overdue"), "red"),
    chartRow("Due today", data.filter(i => statusFor(i, today).dueToday), remaining, statusFilter("dueToday"), "gold"),
    chartRow("Other outstanding", data.filter(i => !statusFor(i, today).overdue && !statusFor(i, today).dueToday), remaining, { "invoice-urgency": "other" }, "blue"),
  ];
  const balance = amount(data, remaining);
  const a = balance ? balanceAreas[0].value / balance * 100 : 0;
  const b = balance ? a + balanceAreas[1].value / balance * 100 : 0;
  const groups = [...new Set(data.map(issuance))].sort();
  const monthRows = (accessor: (row: Invoice) => number) => groups.map(month =>
    chartRow(reportMonth(month), data.filter(i => issuance(i) === month), accessor, { "invoice-month": month }));
  const projects = [...new Map(data.flatMap(row => row.projects.map(project => [project.id, project] as const))).values()];
  const soleProject = (id: string) => data.filter(row => row.projects.length === 1 && row.projects[0].id === id && category(row) === "project");
  const shared = data.filter(row => row.projects.length > 1 && category(row) === "project");
  const metrics: { label: string; value: string | number; tone: string; filter: Filters }[] = [
    { label: "Total invoiced", value: totals(rows, total), tone: "blue", filter: {} },
    { label: "Outstanding balance", value: totals(rows, remaining), tone: "blue", filter: statusFilter("outstanding") },
    { label: "Overdue balance", value: totals(rows.filter(i => statusFor(i, today).overdue), remaining, currencies), tone: "red", filter: statusFilter("overdue") },
    { label: "Due today", value: totals(rows.filter(i => statusFor(i, today).dueToday), remaining, currencies), tone: "gold", filter: statusFilter("dueToday") },
    { label: "Due within seven days", value: totals(rows.filter(i => statusFor(i, today).dueSoon), remaining, currencies), tone: "gold", filter: statusFilter("dueSoon") },
    { label: "Due this month", value: totals(rows.filter(i => remaining(i) && i.dueDate?.startsWith(today.slice(0, 7)) && i.dueDate >= today), remaining, currencies), tone: "gold", filter: { "invoice-urgency": "month" } },
    { label: "Settled invoice value", value: totals(rows, settled), tone: "green", filter: { "invoice-urgency": "settled" } },
    { label: "Settlement progress", value: billed > 0 ? percent(Math.min(1, closed / billed)) + "% · " + currency : "—", tone: "green", filter: { "invoice-urgency": "settled", "invoice-currency": currency } },
    { label: "Number of invoices", value: rows.length, tone: "blue", filter: {} },
    { label: "Direct client invoices", value: rows.filter(i => category(i) === "direct").length, tone: "blue", filter: categoryFilter("direct") },
    { label: "Project invoices", value: rows.filter(i => category(i) === "project").length, tone: "blue", filter: categoryFilter("project") },
    { label: "Invoices requiring attention", value: rows.filter(i => category(i) === "verification" || statusFor(i, today).overdue || statusFor(i, today).dueToday).length, tone: "red", filter: { "invoice-urgency": "attention" } },
  ];
  return <section className="mi-finance" aria-label="Financial intelligence">
    <header className="mi-finance-heading"><div><p>Financial intelligence</p><h2>Invoice overview</h2><span>All invoice dates · portfolio totals</span></div><button type="button" className="secure-secondary" onClick={() => {
      const heading = document.getElementById("invoice-register-heading");
      heading?.focus({ preventScroll: true }); heading?.scrollIntoView({ block: "start" });
    }}><ReceiptText size={17} aria-hidden="true" /> Invoice register</button></header>
    <div className="mi-finance-kpis">{metrics.map((metric, index) => <button type="button" key={metric.label} data-tone={metric.tone}
      onClick={() => filter(metric.filter)}><span>{metric.label}</span>{index < 4 && (index > 1 ? <CalendarClock size={16} /> : <CircleDollarSign size={16} />)}<strong>{typeof metric.value === "number" ? <InvoiceCount value={metric.value} /> : metric.value}</strong></button>)}</div>
    <p className="mi-finance-caption">Settled value includes payments, credits and adjustments. Issuance cohorts show current balances by invoice date.</p>
    {currencies.length > 1 && <label className="mi-finance-currency">Chart currency<select value={currency} onChange={event => setSelected(event.target.value)}>
      {currencies.map(code => <option key={code}>{code}</option>)}</select></label>}
    <div className="mi-finance-grid">
      <section className="mi-finance-chart mi-finance-composition"><h3>Outstanding balance composition</h3>
        <div className="mi-finance-donut-wrap">
          <div className="mi-finance-ring" data-interactive={balance > 0} onClick={event => {
            if (!balance) return;
            const rect = event.currentTarget.getBoundingClientRect();
            const x = event.clientX - rect.left - rect.width / 2, y = event.clientY - rect.top - rect.height / 2;
            if (Math.hypot(x, y) < rect.width * .35) return;
            const angle = (Math.atan2(x, -y) / (2 * Math.PI) * 100 + 100) % 100;
            chartFilter(balanceAreas[angle < a ? 0 : angle < b ? 1 : 2].filter);
          }} style={{ "--mi-finance-donut": balance ?
            "conic-gradient(var(--fin-red) 0 " + a + "%, var(--fin-gold) " + a + "% " + b + "%, var(--fin-blue) " + b + "% 100%)" :
            "var(--mi-line)" } as CSSProperties} aria-hidden="true"><span><strong>{balance ? percent(a) + "%" : "—"}</strong><small>{balance ? "Overdue" : "No balance"}</small></span></div>
          <ul>{balanceAreas.map(item => <li key={item.label}><button type="button" data-tone={item.tone} onClick={() => chartFilter(item.filter)}>
            <span>{item.label}{balance > 0 && " · " + percent(item.value / balance) + "%"}</span><b>{item.text}</b></button></li>)}</ul>
        </div>
      </section>
      <Bars title="Settlement by value" values={[
        chartRow("Settled value", data, settled, { "invoice-urgency": "settled" }, "green"),
        chartRow("Outstanding", data, remaining, statusFilter("outstanding"))]} filter={chartFilter} />
      <Bars title="Monthly invoice issuance" values={monthRows(total)} filter={chartFilter} />
      <Bars title="Outstanding by issuance month" subtitle="Current balances, grouped by original issue date." values={monthRows(remaining)} filter={chartFilter} />
      <Bars title="Overdue aging" subtitle="Days past the due date" values={["1–30", "31–60", "61–90", "91+"].map(label =>
        chartRow(label + " days", data.filter(i => ageOf(i, today) === label), remaining, { "invoice-aging": label }, "red"))} filter={chartFilter} />
      <Bars title="Direct and project breakdown" values={(Object.keys(invoiceClasses) as InvoiceClass[]).filter(kind =>
        kind !== "verification" || data.some(i => category(i) === kind)).map(kind =>
        chartRow(invoiceClasses[kind], data.filter(i => category(i) === kind), total, categoryFilter(kind)))} filter={chartFilter} />
      <Bars title="Project invoice distribution" subtitle="Shared invoices are shown once, without assigning their value across projects."
        values={[...projects.filter(project => soleProject(project.id).length).map(project =>
          chartRow(project.name, soleProject(project.id), total, { "invoice-project": project.id, "invoice-urgency": "sole" })),
          ...(shared.length ? [chartRow("Shared invoices", shared, total, { "invoice-urgency": "shared" })] : [])]} filter={chartFilter} />
      <Bars title="Project settlement progress" maximum={100} subtitle="Exclusive project invoices. Shared amounts are excluded." values={projects.flatMap(project => {
        const invoices = soleProject(project.id);
        const value = amount(invoices, total);
        if (value <= 0) return [];
        const ratio = percent(amount(invoices, settled) / value);
        return [{ label: project.name, value: ratio, text: ratio + "%", tone: "green", filter: { "invoice-project": project.id, "invoice-urgency": "sole" } }];
      })} filter={chartFilter} />
    </div>
  </section>;
}
