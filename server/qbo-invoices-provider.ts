import { createHash } from "node:crypto";
import { invoiceFraction } from "../src/projects/invoices";
import { calendarDate } from "../src/projects/delivery";
import { QboDiscoveryProvider } from "./qbo-discovery-provider";
import { QboDiscoveryError } from "./qbo-diagnostics";

export type InvoiceSource = {
  id: string; number: string; customerId: string; customer?: string; note?: string;
  txnDate: string; dueDate?: string; currency: string; total: number; balance: number;
  projectIds: string[];
  sourceProjects?: string[];
  unverifiedProjects?: boolean;
  documentRevision?: string;
  conflictingProjects?: true;
  projectHint?: true;
};
export type InvoiceMapping = { projectId: string; qboProjectId?: string; workOrder?: string };
export type QboConfig = {
  tenant: string; realm: string; customerIds: string[]; currency: string; mappings: InvoiceMapping[];
  clientId: string; clientSecret: string; key: Buffer; redirect: string; sandbox: boolean; nativeProjects?: boolean;
};
type Ref = { value?: string; name?: string };
type Line = { Description?: string; CustomerRef?: Ref; ProjectRef?: Ref; SalesItemLineDetail?: { ProjectRef?: Ref; CustomerRef?: Ref }; GroupLineDetail?: { Line?: Line[] } };
type Entity = {
  Id?: string; SyncToken?: string; MetaData?: unknown; LinkedTxn?: unknown; DocNumber?: string; CustomerRef?: Ref; ProjectRef?: Ref; CurrencyRef?: Ref; TxnDate?: string;
  DueDate?: string; TotalAmt?: number; Balance?: number; PrivateNote?: string; Line?: Line[]; TxnStatus?: string;
};
const currencies = new Set(Intl.supportedValuesOf("currency"));
export const numericQboId = (value: unknown): value is string => typeof value === "string" && /^\d{1,32}$/.test(value);
const localId = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const boundedText = (value: unknown, size: number) => typeof value === "string" ? value.trim().slice(0, size) : "";

export function qboConfig(env: NodeJS.ProcessEnv, mode: string): QboConfig | undefined {
  if (env.QBO_INVOICES_ENABLED !== "true") return;
  const tenant = env.QBO_INVOICES_TENANT;
  const realm = env.QBO_INVOICES_REALM ?? "";
  const currency = env.QBO_INVOICES_CURRENCY ?? "";
  const customerIds = env.QBO_INVOICES_CUSTOMER_IDS ? [...new Set(env.QBO_INVOICES_CUSTOMER_IDS.split(",").map(value => value.trim()))] : [];
  const clientId = env.QBO_INVOICES_CLIENT_ID;
  const clientSecret = env.QBO_INVOICES_CLIENT_SECRET;
  const key = Buffer.from(env.QBO_INVOICES_TOKEN_KEY ?? "", "base64");
  const origin = env.ALLOWED_ORIGIN ?? "";
  const sandbox = env.QBO_INVOICES_SANDBOX === "true";
  const mappings: InvoiceMapping[] = JSON.parse(env.QBO_INVOICES_PROJECT_MAP ?? "[]");
  if (!localId(tenant) || (realm ? !numericQboId(realm) || !customerIds.length || !currencies.has(currency) : customerIds.length !== 0) ||
      (currency && !currencies.has(currency)) || !customerIds.every(numericQboId) ||
      customerIds.length > 30 || !clientId || !clientSecret || key.length !== 32 ||
      !/^https:\/\/[a-z0-9.-]+$/.test(origin) || (mode === "production" ? sandbox : !sandbox) ||
      !Array.isArray(mappings) || mappings.length > 100 || mappings.some(mapping => !mapping ||
        !localId(mapping.projectId) || (!mapping.qboProjectId && !mapping.workOrder) ||
        (mapping.qboProjectId !== undefined && !numericQboId(mapping.qboProjectId)) ||
        (mapping.workOrder !== undefined && !/^[A-Z0-9.-]{2,32}$/i.test(mapping.workOrder))) ||
      new Set(mappings.flatMap(row => row.qboProjectId ? [row.qboProjectId] : [])).size !== mappings.filter(row => row.qboProjectId).length ||
      new Set(mappings.flatMap(row => row.workOrder ? [row.workOrder.toUpperCase()] : [])).size !== mappings.filter(row => row.workOrder).length)
    throw Error("Invalid QBO invoices configuration");
  return { tenant, realm, customerIds, currency, mappings, clientId, clientSecret, key, sandbox, nativeProjects: env.QBO_INVOICES_NATIVE_PROJECTS === "true", redirect: origin + "/qbo-invoice-callback.html" };
}

function minorUnits(value: unknown, currency: string) {
  if (typeof value !== "number" || !Number.isFinite(value)) throw Error("Invalid QBO invoice amounts");
  const scaled = value * 10 ** invoiceFraction(currency);
  const minor = Math.round(scaled);
  if (!Number.isSafeInteger(minor) || Math.abs(minor) > Number.MAX_SAFE_INTEGER / 500 || Math.abs(scaled - minor) > 0.00001) throw Error("Invalid QBO invoice amount precision");
  return minor;
}

type ProjectRefs = { keys: Set<string> };
function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, ordered(entry)]));
  return value;
}

function documentRevision(row: Entity) {
  const { MetaData: _metadata, ...content } = row;
  return createHash("sha256").update(JSON.stringify(ordered(content))).digest("hex");
}

export function projectInvoice(row: Entity, config: QboConfig, projectRefs?: ProjectRefs): InvoiceSource | undefined {
  const id = row.Id, customerId = row.CustomerRef?.value;
  if (!numericQboId(id) || !numericQboId(customerId) || !config.customerIds.includes(customerId)) throw Error("QBO invoice scope mismatch");
  // QBO marks a void with zero amounts and prepends “Voided” to the private note.
  const status = row.TxnStatus?.trim().toLowerCase();
  if (status === "voided" || status === "draft" || status === "deleted" ||
      (row.TotalAmt === 0 && row.Balance === 0 && /^Voided\b/i.test(row.PrivateNote ?? ""))) return;
  const currency = row.CurrencyRef?.value ?? config.currency;
  if (!currencies.has(currency) || !calendarDate(row.TxnDate) || (row.DueDate && !calendarDate(row.DueDate)))
    throw Error("Invalid QBO invoice dates or currency");
  const refs = new Set([customerId, row.ProjectRef?.value]);
  const native = new Set<string>();
  const customerJobs = new Set([customerId]);
  let conflictingProjects = false;
  function includeProject(ref: Ref | undefined) {
    if (ref === undefined || ref === null) return;
    native.add(numericQboId(ref.value) ? ref.value : "invalid");
  }
  includeProject(row.ProjectRef);
  const descriptions: string[] = [];
  function inspect(lines: Line[] | undefined, depth = 0) {
    if (!Array.isArray(lines)) return;
    if (depth > 5) { if (lines.length) native.add("invalid"); return; }
    for (const line of lines) {
      for (const ref of [line?.ProjectRef, line?.SalesItemLineDetail?.ProjectRef]) {
        if (ref?.value) refs.add(ref.value);
        includeProject(ref);
      }
      for (const ref of [line?.CustomerRef, line?.SalesItemLineDetail?.CustomerRef]) {
        if (ref == null) continue;
        if (!numericQboId(ref.value) || !config.customerIds.includes(ref.value)) conflictingProjects = true;
        else customerJobs.add(ref.value);
      }
      if (typeof line?.Description === "string") descriptions.push(line.Description.slice(0, 2000));
      inspect(line?.GroupLineDetail?.Line, depth + 1);
    }
  }
  inspect(row.Line);
  const projectIds = [...new Set(config.mappings.filter(({ qboProjectId, workOrder }) =>
    (qboProjectId && refs.has(qboProjectId)) || (workOrder && descriptions.some(description =>
      new RegExp("(^|[^a-z0-9.])" + workOrder.replaceAll(".", "\\.") + "(?![a-z0-9]|\\.[a-z0-9])", "i").test(description)))
  ).map(mapping => mapping.projectId))].sort();
  // CustomerRef and ProjectRef come from distinct QuickBooks namespaces.
  // A matching integer is not evidence of a job relationship.
  const sourceProjects = projectRefs ? new Set([
    ...[...native].map(id => "project:" + id),
    ...[...customerJobs].map(id => "job:" + id).filter(key => projectRefs.keys.has(key)),
  ]) : undefined;
  return { id, customerId, currency, txnDate: row.TxnDate!, number: boundedText(row.DocNumber, 64),
    ...(sourceProjects && { sourceProjects: [...sourceProjects].sort(),
      unverifiedProjects: [...sourceProjects].some(key => !projectRefs!.keys.has(key)) }),
    ...(conflictingProjects ? { conflictingProjects: true } : {}),
    ...(sourceProjects?.size === 0 && descriptions.some(value => /(?:^|[^a-z0-9.])WO[0-9]+(?:\.[0-9]+)*(?![a-z0-9]|\.[a-z0-9])/i.test(value)) && { projectHint: true }),
    ...(row.DueDate && { dueDate: row.DueDate }), ...(row.CustomerRef?.name && { customer: boundedText(row.CustomerRef.name, 160) }),
    ...(row.PrivateNote && { note: boundedText(row.PrivateNote, 500) }),
    total: minorUnits(row.TotalAmt, currency), balance: minorUnits(row.Balance, currency), projectIds, documentRevision: documentRevision(row) };
}

export class QboInvoicesProvider extends QboDiscoveryProvider {
  constructor(config: QboConfig, request: typeof fetch = fetch) { super(config, request); }
  forScope(realm: string, customerIds: string[], currency: string) {
    return new QboInvoicesProvider({ ...this.config, realm, customerIds, currency, mappings: [] }, this.request);
  }
  authorizationUrl(state: string) {
    return "https://appcenter.intuit.com/connect/oauth2?" + new URLSearchParams({
      client_id: this.config.clientId, redirect_uri: this.config.redirect, response_type: "code",
      scope: "com.intuit.quickbooks.accounting" + (this.config.nativeProjects ? " project-management.project" : ""), state,
    });
  }
  private async oauth(path: string, body: URLSearchParams) {
    return this.request("https://oauth.platform.intuit.com/oauth2/v1/" + path, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { accept: "application/json", authorization: "Basic " + Buffer.from(this.config.clientId + ":" + this.config.clientSecret).toString("base64") },
      body,
    });
  }
  async token(grant: { code: string } | { refresh: string }) {
    const response = await this.oauth("tokens/bearer", new URLSearchParams("code" in grant
      ? { grant_type: "authorization_code", code: grant.code, redirect_uri: this.config.redirect }
      : { grant_type: "refresh_token", refresh_token: grant.refresh }));
    if (!response.ok) {
      if ("refresh" in grant) throw new QboDiscoveryError("qbo_discovery_token", 503, response.status);
      throw Error("QBO authorization unavailable");
    }
    const data = await response.json();
    if (typeof data.access_token !== "string" || typeof data.refresh_token !== "string" ||
        !data.access_token || !data.refresh_token || data.access_token.length > 8192 || data.refresh_token.length > 8192)
      throw Error("QBO authorization unavailable");
    return { access: data.access_token as string, refresh: data.refresh_token as string };
  }
  async revoke(token: string) {
    const response = await this.request("https://developer.api.intuit.com/v2/oauth2/tokens/revoke", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { "content-type": "application/json", authorization: "Basic " + Buffer.from(this.config.clientId + ":" + this.config.clientSecret).toString("base64") },
      body: JSON.stringify({ token }),
    });
    if (!response.ok) throw Error("QBO revocation unavailable");
  }
  private invoiceResource(id: string) {
    if (!numericQboId(this.config.realm) || !numericQboId(id) || !this.config.customerIds.length)
      throw Error("Invalid QBO invoice resource");
    const host = this.config.sandbox ? "sandbox-quickbooks.api.intuit.com" : "quickbooks.api.intuit.com";
    return "https://" + host + "/v3/company/" + this.config.realm + "/invoice/" + id;
  }

  async invoiceDocument(access: string, id: string, refs: ProjectRefs, signal: AbortSignal) {
    const response = await this.request(this.invoiceResource(id) + "?minorversion=75", {
      headers: { accept: "application/json", authorization: "Bearer " + access }, redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    });
    if ([404, 410].includes(response.status)) throw Error("Revision conflict");
    if (!response.ok) throw new QboDiscoveryError("qbo_invoice_pdf_unavailable");
    const body = await response.json();
    if (body?.Fault || body?.Invoice?.Id !== id || !this.config.customerIds.includes(body.Invoice.CustomerRef?.value))
      throw Error("Revision conflict");
    return projectInvoice(body.Invoice, this.config, refs);
  }

  async invoicePdf(access: string, id: string, signal: AbortSignal) {
    const response = await this.request(this.invoiceResource(id) + "/pdf", {
      headers: { accept: "application/pdf", authorization: "Bearer " + access }, redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
    const limit = 12 * 1024 * 1024;
    if (!response.ok || response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/pdf" ||
        Number(response.headers.get("content-length") ?? 0) > limit || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      throw new QboDiscoveryError("qbo_invoice_pdf_unavailable");
    }
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let length = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > limit) throw new QboDiscoveryError("qbo_invoice_pdf_unavailable");
        chunks.push(Buffer.from(value));
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    const pdf = Buffer.concat(chunks, length);
    if (pdf.subarray(0, 5).toString() !== "%PDF-") throw new QboDiscoveryError("qbo_invoice_pdf_unavailable");
    return pdf;
  }

  async invoices(access: string, projectRefs?: ProjectRefs, operation?: AbortSignal): Promise<InvoiceSource[]> {
    if (!numericQboId(this.config.realm) || !this.config.customerIds.length || !this.config.customerIds.every(numericQboId))
      throw Error("QBO invoice scope unavailable");
    const host = this.config.sandbox ? "sandbox-quickbooks.api.intuit.com" : "quickbooks.api.intuit.com";
    const rows = new Map<string, InvoiceSource>();
    const seen = new Set<string>();
    const pageSize = 100;

    const deadline = AbortSignal.any([AbortSignal.timeout(75_000), ...(operation ? [operation] : [])]);
    for (const customerId of this.config.customerIds) for (let start = 1; start <= 501; start += pageSize) {
      const query = "select * from Invoice where CustomerRef = '" + customerId + "' startposition " + start + " maxresults " + pageSize;
      const response = await this.request("https://" + host + "/v3/company/" + this.config.realm + "/query?" + new URLSearchParams({ query, minorversion: "75" }), {
        headers: { accept: "application/json", authorization: "Bearer " + access }, redirect: "error",
        signal: AbortSignal.any([deadline, AbortSignal.timeout(15_000)]),
      });
      if (!response.ok) throw Error("QBO invoice query unavailable");
      const body = await response.json();
      const result = body?.QueryResponse;
      const page = result?.Invoice === undefined ? [] : result.Invoice;
      if (body?.Fault || !result || typeof result !== "object" || Array.isArray(result) || !Array.isArray(page) ||
          page.length > pageSize || (result.startPosition !== undefined && result.startPosition !== start && page.length) ||
          (result.maxResults !== undefined && result.maxResults !== page.length) ||
          (result.totalCount !== undefined && (!Number.isSafeInteger(result.totalCount) || result.totalCount < 0 ||
            (page.length < pageSize && result.totalCount > start - 1 + page.length))) ||
          Object.keys(result).some(field => !["Invoice", "startPosition", "maxResults", "totalCount"].includes(field)))
        throw Error("Invalid QBO invoice response");
      if (start > 500 && page.length) throw Error("QBO invoice scope too large");
      for (const item of page) {
        const invoice = projectInvoice(item, this.config, projectRefs);
        if (item.CustomerRef?.value !== customerId) throw Error("QBO invoice scope mismatch");
        if (seen.has(item.Id)) throw Error("QBO invoices changed while paging");
        seen.add(item.Id);
        if (seen.size > 500) throw Error("QBO invoice scope too large");
        if (invoice) rows.set(invoice.id, invoice);
      }
      if (page.length < pageSize) break;
    }
    return [...rows.values()];
  }
}
