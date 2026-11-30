import { setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import { QboDiscoveryError, qboDiagnostic } from "./qbo-diagnostics";
import type { QboCompany, QboCustomer, QboSourceProject } from "../src/projects/qbo-discovery";
import type { QboConfig } from "./qbo-invoices-provider";

const numeric = (id: unknown): id is string => typeof id === "string" && /^\d{1,32}$/.test(id);
const label = (value: unknown) => typeof value === "string" ? value.trim().slice(0, 250) : "";
const currencies = new Set(Intl.supportedValuesOf("currency"));
export const customerPageSize = 20;
const discoveryPageSize = 100;
const providerBudgetMs = 10_000;
type CustomerRow = { FullyQualifiedName?: string; Id?: string; DisplayName?: string; Active?: boolean; Job?: boolean; ParentRef?: { value?: string } };

function customer(row: CustomerRow): QboCustomer {
  const name = label(row?.DisplayName);
  if (!numeric(row?.Id) || !name || (row.ParentRef != null && !numeric(row.ParentRef.value)) ||
      (row.Job === true && !row.ParentRef)) throw Error("QBO customer identity invalid");
  return { id: row.Id, name, active: row.Active !== false, ...(row.ParentRef && { parentId: row.ParentRef.value }) };
}

export function customerQueryTerm(input: unknown) {
  if (typeof input !== "string" || /[\p{Cc}\p{Cf}]/u.test(input) || input.trim().length < 2 || input.length > 100)
    throw Error("Invalid customer search");
  return folded(input.trim());
}

function folded(name: string) {
  return name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}
const escaped = (value: string) => value.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
const queryBase = "select * from Customer where Active in (true,false)";
const withPage = (query: string, offset: number, size: number) => query + " startposition " + (offset + 1) + " maxresults " + size;

export function customerHierarchy(rows: QboCustomer[], root: string) {
  const byId = new Map(rows.map(row => [row.id, row]));
  const selected = byId.get(root);
  if (byId.size !== rows.length) throw Error("QBO customer inventory changed while paging");
  if (!selected || selected.parentId) throw Error("QBO root customer changed");
  const children = new Map<string, QboCustomer[]>();
  for (const row of rows) {
    if (!row.parentId) continue;
    const siblings = children.get(row.parentId) ?? [];
    siblings.push(row);
    children.set(row.parentId, siblings);
  }
  const descendants = [selected];
  for (const row of descendants) {
    descendants.push(...(children.get(row.id) ?? []));
    if (descendants.length > 100) throw new QboDiscoveryError("qbo_discovery_scope_limit", 422);
  }
  return descendants;
}

export function verifiedDescendants(rows: QboCustomer[], root: string) {
  if (new Set(rows.map(row => row.id)).size !== rows.length)
    throw new QboDiscoveryError("qbo_discovery_pagination", 409);
  const descendants = customerHierarchy(rows, root);
  if (descendants.length !== rows.length) throw new QboDiscoveryError("qbo_discovery_validation");
  return descendants;
}

export class QboDiscoveryProvider {
  constructor(readonly config: QboConfig, protected request: typeof fetch = fetch) {}
  private async metadata(url: string, init: RequestInit, operation?: AbortSignal, onRetry?: (error: QboDiscoveryError) => void) {
    const budget = AbortSignal.any([AbortSignal.timeout(providerBudgetMs), ...(operation ? [operation] : [])]);
    for (let attempt = 0; ; attempt++) {
      const signal = AbortSignal.any([budget, AbortSignal.timeout(4_000)]);
      let response: Response;
      try {
        response = await this.request(url, { ...init, redirect: "error", signal });
      } catch {
        const timeout = signal.aborted;
        const error = new QboDiscoveryError(timeout ? "qbo_discovery_timeout" : "qbo_discovery_provider");
        if (attempt === 2 || budget.aborted) throw error;
        onRetry?.(error);
        await delay(200 * (attempt + 1), undefined, { signal: budget }).catch(() => {
          throw new QboDiscoveryError("qbo_discovery_timeout");
        });
        continue;
      }
      if (response.ok) {
        try { return await response.json(); }
        catch { throw new QboDiscoveryError(signal.aborted ? "qbo_discovery_timeout" : "qbo_discovery_validation", 503, response.status); }
      }
      const limited = response.status === 429;
      const error = new QboDiscoveryError(limited ? "qbo_discovery_rate_limited" : "qbo_discovery_provider",
        limited ? 429 : 503, response.status);
      const retryAfter = response.headers.get("retry-after");
      const seconds = retryAfter === null ? undefined : Number(retryAfter);
      const pause = retryAfter === null ? 200 * (attempt + 1) : Number.isFinite(seconds) ?
        Math.max(0, seconds! * 1000) : Math.max(0, Date.parse(retryAfter) - Date.now());
      if (attempt === 2 || ![429, 500, 502, 503, 504].includes(response.status) ||
          !Number.isFinite(pause) || pause > 2_000 || budget.aborted) throw error;
      onRetry?.(error);
      await response.body?.cancel().catch(() => undefined);
      await delay(pause, undefined, { signal: budget }).catch(() => { throw error; });
    }
  }
  private async read(access: string, realm: string, path: string, signal?: AbortSignal, onRetry?: (error: QboDiscoveryError) => void) {
    if (!numeric(realm)) throw new QboDiscoveryError("qbo_discovery_validation");
    const host = this.config.sandbox ? "sandbox-quickbooks.api.intuit.com" : "quickbooks.api.intuit.com";
    return this.metadata("https://" + host + "/v3/company/" + realm + "/" + path, {
      headers: { accept: "application/json", authorization: "Bearer " + access },
    }, signal, onRetry);
  }
  async company(access: string, realm: string): Promise<QboCompany> {
    const [identity, preferences] = await Promise.all([
      this.read(access, realm, "companyinfo/" + realm), this.read(access, realm, "preferences"),
    ]);
    const name = label(identity.CompanyInfo?.CompanyName);
    const currency = preferences.Preferences?.CurrencyPrefs?.HomeCurrency?.value;
    if (!name || !currencies.has(currency)) throw Error("QBO company or home currency unavailable");
    return { realm, name, currency };
  }
  async customer(access: string, realm: string, id: string, signal?: AbortSignal) {
    if (!numeric(id)) throw Error("Invalid QBO customer");
    let body;
    try { body = await this.read(access, realm, "customer/" + id, signal); }
    catch (error) {
      if (error instanceof QboDiscoveryError && error.providerStatus === 404)
        throw new QboDiscoveryError("qbo_customer_invalid", 422, 404);
      throw error;
    }
    try {
      const parsed = customer(body.Customer);
      if (parsed.id !== id) throw Error();
      return parsed;
    } catch { throw new QboDiscoveryError("qbo_discovery_validation"); }
  }
  private async customerQuery(access: string, realm: string, query: string, offset: number, size: number,
    signal?: AbortSignal, onRetry?: (error: QboDiscoveryError) => void): Promise<CustomerRow[]> {
    const body = await this.read(access, realm, "query?" + new URLSearchParams({ query: withPage(query, offset, size), minorversion: "75" }), signal, onRetry);
    const envelope = body?.QueryResponse;
    const rows = envelope?.Customer === undefined ? [] : envelope.Customer;
    if (!envelope || typeof envelope !== "object" || Array.isArray(envelope) || body.Fault ||
        Object.entries(envelope).some(([key, value]) => key !== "Customer" && typeof value === "object") ||
        (envelope.Customer === undefined && (envelope.maxResults > 0 || envelope.totalCount > offset ||
          Object.keys(envelope).some(key => !["startPosition", "maxResults", "totalCount"].includes(key)))) ||
        !Array.isArray(rows) || rows.length > size ||
        (rows.length && envelope.startPosition !== undefined && envelope.startPosition !== offset + 1))
      throw new QboDiscoveryError("qbo_discovery_pagination", 409);
    return rows;
  }
  async search(access: string, realm: string, input: string | undefined, page: number) {
    const term = input === undefined ? undefined : customerQueryTerm(input);
    const size = term === undefined ? customerPageSize : discoveryPageSize;
    // Intuit does not promise accent-insensitive LIKE. Filter a stable series of metadata pages locally.
    const rows = await this.customerQuery(access, realm, queryBase + " orderby DisplayName", (page - 1) * size, size);
    const matches = rows.flatMap(row => {
      try {
        const entry = customer(row);
        return !entry.parentId && (term === undefined || folded(entry.name).includes(term)) ? [entry] : [];
      } catch { return []; }
    });
    return { matches, more: rows.length === size };
  }
  async root(access: string, realm: string, id: string, signal?: AbortSignal) {
    const root = await this.customer(access, realm, id, signal);
    if (root.parentId) throw new QboDiscoveryError("qbo_customer_invalid", 422);
    if (root.name.includes(":")) throw new QboDiscoveryError("qbo_discovery_validation");
    return root;
  }
  async descendantPage(access: string, realm: string, root: QboCustomer, page: number, signal?: AbortSignal, operation?: string) {
    const start = Date.now();
    const prefix = root.name.normalize("NFC") + ":";
    // A percent in a root name is a provider wildcard. Query broadly in that rare case, and verify locally.
    const candidate = prefix.includes("%") ? "" : " and FullyQualifiedName like '" + escaped(prefix) + "%'";
    try {
      const rows = await this.customerQuery(access, realm, queryBase + candidate + " orderby FullyQualifiedName",
        (page - 1) * discoveryPageSize, discoveryPageSize, signal, error => qboDiagnostic("customer-page",
          { outcome: "retry", operation, page, code: error.code, providerStatus: error.providerStatus, durationMs: Date.now() - start }));
      const records = rows.flatMap(row => {
        const name = typeof row?.FullyQualifiedName === "string" ? row.FullyQualifiedName.normalize("NFC") : "";
        if (name && !name.startsWith(prefix)) {
          if (row.ParentRef?.value === root.id) throw new QboDiscoveryError("qbo_discovery_validation");
          return [];
        }
        if (row?.Id === root.id && !row.ParentRef) return [];
        try {
          const entry = customer(row);
          // Without a path, only a verifiable independent root can be discarded safely.
          if (!name && !entry.parentId) return [];
          if (!name || !entry.parentId || entry.id === root.id) throw Error();
          return [entry];
        } catch { throw new QboDiscoveryError("qbo_discovery_validation"); }
      });
      qboDiagnostic("customer-page", { outcome: "ok", operation, page, examined: rows.length, durationMs: Date.now() - start, providerStatus: 200 });
      const fingerprint = createHash("sha256").update(JSON.stringify(rows.map(row => numeric(row?.Id) ? row.Id : null))).digest("hex");
      return { records, examined: rows.length, more: rows.length === discoveryPageSize, fingerprint };
    } catch (error) {
      const detail = error instanceof QboDiscoveryError ? error : undefined;
      qboDiagnostic("customer-page", { outcome: "failed", operation, page, durationMs: Date.now() - start, code: detail?.code, providerStatus: detail?.providerStatus });
      throw error;
    }
  }
  async customers(access: string, realm: string, id: string, signal: AbortSignal) {
    const root = await this.root(access, realm, id, signal);
    const rows = [root];
    let previous: string | undefined;
    for (let page = 1; ; page++) {
      signal.throwIfAborted();
      const result = await this.descendantPage(access, realm, root, page, signal);
      if (result.fingerprint === previous) throw new QboDiscoveryError("qbo_discovery_pagination", 409);
      previous = result.fingerprint;
      rows.push(...result.records);
      if (rows.length > 100) throw new QboDiscoveryError("qbo_discovery_scope_limit", 422);
      if (!result.more) return verifiedDescendants(rows, root.id);
    }
  }
  async projectPage(access: string, realm: string, customers: Set<string>, signal: AbortSignal, after?: string) {
    const projects: QboSourceProject[] = [];
    if (!this.config.nativeProjects) return { projects, after: undefined, examined: 0 };
    const host = this.config.sandbox ? "qb-sandbox.api.intuit.com" : "qb.api.intuit.com";
    const payload = await this.metadata("https://" + host + "/graphql", {
      method: "POST",
      headers: { authorization: "Bearer " + access, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        query: "query InvoiceProjects($first: PositiveInt!, $after: String, $filter: ProjectManagement_ProjectFilter!) { projectManagementProjects(first: $first, after: $after, filter: $filter) { edges { node { id name status customer { id } account { id } } } pageInfo { hasNextPage endCursor } } }",
        variables: { first: 50, after, filter: { customer: { in: [...customers].map(id => ({ id })) } } },
      }),
    }, signal);
    const data = payload?.data?.projectManagementProjects;
    if (payload?.errors?.length || !Array.isArray(data?.edges) || data.edges.length > 50 ||
        typeof data?.pageInfo?.hasNextPage !== "boolean") throw new QboDiscoveryError("qbo_discovery_validation");
    const seen = new Set<string>();
    for (const edge of data.edges) {
      const node = edge?.node;
      if (!numeric(node?.id) || node.account?.id !== realm || seen.has(node.id))
        throw new QboDiscoveryError("qbo_discovery_validation");
      seen.add(node.id);
      if (!customers.has(node.customer?.id)) continue;
      if (!label(node.name)) throw new QboDiscoveryError("qbo_discovery_validation");
      projects.push({ key: "project:" + node.id, id: node.id, name: label(node.name), customerId: node.customer.id,
        active: !["COMPLETED", "CANCELLED", "CLOSED", "INACTIVE"].includes(node.status), kind: "project" });
    }
    const next = data.pageInfo.hasNextPage ? data.pageInfo.endCursor : undefined;
    if (data.pageInfo.hasNextPage &&
        (typeof next !== "string" || !next || next.length > 1024 || next === after || !data.edges.length))
      throw new QboDiscoveryError("qbo_discovery_pagination", 409);
    return { projects, after: next as string | undefined, examined: data.edges.length as number };
  }
  async projects(access: string, realm: string, customers: Set<string>, signal: AbortSignal) {
    const projects: QboSourceProject[] = [];
    const seen = new Set<string>();
    const cursors = new Set<string>();
    let after: string | undefined;
    for (let page = 0; page < 20; page++) {
      const result = await this.projectPage(access, realm, customers, signal, after);
      for (const project of result.projects) {
        if (seen.has(project.key)) throw new QboDiscoveryError("qbo_discovery_pagination", 409);
        seen.add(project.key);
        projects.push(project);
      }
      if (!result.after) return projects;
      if (cursors.has(result.after)) throw new QboDiscoveryError("qbo_discovery_pagination", 409);
      cursors.add(result.after);
      after = result.after;
    }
    throw new QboDiscoveryError("qbo_discovery_scope_limit", 422);
  }
}
