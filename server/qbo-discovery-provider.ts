import { setTimeout as delay } from "node:timers/promises";
import { createHash, randomUUID } from "node:crypto";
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

const sortedCustomers = queryBase + " orderby DisplayName";
const targetSearchSize = 100;
const inventorySearchSize = 1000;
export type CustomerSearchState = {
  id: string; phase: "name" | "variants" | "inventory"; offset: number; matched: boolean; total?: number; fingerprint?: string;
};

function selectableCustomers(rows: CustomerRow[], term?: string) {
  return rows.flatMap(row => {
    try {
      const entry = customer(row);
      return !entry.parentId && (term === undefined || folded(entry.name).includes(term)) ? [entry] : [];
    } catch { return []; }
  });
}

function searchFingerprint(rows: CustomerRow[]) {
  return createHash("sha256").update(JSON.stringify(rows.map(row => row?.Id ?? null))).digest("hex");
}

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
  private customerIndex?: { realm: string; rows: QboCustomer[]; total: number; expires: number };
  private indexBuild?: { realm: string; id: string; offset: number; rows: QboCustomer[]; expires: number };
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
  async browse(access: string, realm: string, page: number) {
    const offset = (page - 1) * customerPageSize;
    // Look ahead one raw row so an exact multiple does not produce a phantom page.
    const rows = await this.customerQuery(access, realm, sortedCustomers, offset, customerPageSize + 1);
    return { matches: selectableCustomers(rows.slice(0, customerPageSize)), more: rows.length > customerPageSize };
  }
  private async customerCount(access: string, realm: string): Promise<number> {
    const query = queryBase.replace("select *", "select count(*)");
    const body = await this.read(access, realm, "query?" + new URLSearchParams({ query, minorversion: "75" }));
    const total = body?.QueryResponse?.totalCount;
    if (body?.Fault || !Number.isSafeInteger(total) || total < 0)
      throw new QboDiscoveryError("qbo_customer_search_changed", 409);
    return total;
  }
  async search(access: string, realm: string, input: string, state?: CustomerSearchState, exhaustive = false) {
    const term = customerQueryTerm(input);
    const current: CustomerSearchState = state ?? {
      phase: exhaustive ? "inventory" : "name", offset: 0, matched: false, id: randomUUID(),
    };
    if (current.phase !== "inventory") {
      const literal = input.trim().normalize("NFC");
      // Intuit LIKE can be accent-sensitive. Keep consonants as anchors and
      // verify each candidate against the literal accent-folded term locally.
      const variant = term.replace(/[aeiouy%]+/g, "%");
      const usefulVariant = variant !== literal && variant.replaceAll("%", "").trim().length >= 3;
      const pattern = current.phase === "name" ? literal : variant;
      const query = queryBase + " and DisplayName like '%" + escaped(pattern) + "%' orderby DisplayName";
      let rows: CustomerRow[];
      try {
        rows = await this.customerQuery(access, realm, query, current.offset, targetSearchSize);
      } catch (error) {
        // Some companies reject a LIKE pattern. Fall back to locally verified
        // matching; authentication and transient failures still surface to staff.
        if (!(error instanceof QboDiscoveryError) || error.providerStatus !== 400) throw error;
        return { matches: [], phase: current.phase, examined: current.offset,
          next: { ...current, phase: "inventory" as const, offset: 0, fingerprint: undefined } };
      }
      const fingerprint = searchFingerprint(rows);
      if (current.fingerprint === fingerprint) throw new QboDiscoveryError("qbo_customer_search_changed", 409);
      const matches = selectableCustomers(rows, term);
      const matched = current.matched || matches.length > 0;
      let next: CustomerSearchState | undefined;
      if (rows.length === targetSearchSize) next = { ...current, offset: current.offset + rows.length, matched, fingerprint };
      else if (current.phase === "name" && usefulVariant) next = { ...current, phase: "variants", offset: 0, matched, fingerprint: undefined };
      else if (!matched) next = { ...current, phase: "inventory", offset: 0, fingerprint: undefined };
      return { matches, phase: current.phase, examined: current.offset + rows.length, next };
    }

    // Reuse only a complete, short-lived identity index. A scan cursor works
    // across runtime instances even if its optional index builder is lost.
    const cached = this.customerIndex;
    if (current.total === undefined && cached?.realm === realm && cached.expires > Date.now()) {
      const matches = cached.rows.filter(entry => folded(entry.name).includes(term));
      if (matches.length <= inventorySearchSize)
        return { matches, phase: "inventory" as const, examined: cached.total, total: cached.total, next: undefined };
    }

    const total = current.total ?? await this.customerCount(access, realm);
    const rows = total > current.offset ?
      await this.customerQuery(access, realm, sortedCustomers, current.offset, inventorySearchSize) : [];
    const examined = current.offset + rows.length;
    const fingerprint = searchFingerprint(rows);
    if (rows.length !== Math.min(total - current.offset, inventorySearchSize) || current.fingerprint === fingerprint)
      throw new QboDiscoveryError("qbo_customer_search_changed", 409);
    if (examined === total && await this.customerCount(access, realm) !== total)
      throw new QboDiscoveryError("qbo_customer_search_changed", 409);
    const candidates = selectableCustomers(rows);
    this.indexCustomerPage(realm, current, total, examined, candidates);
    return {
      matches: candidates.filter(entry => folded(entry.name).includes(term)),
      phase: "inventory" as const, examined, total,
      next: examined < total ? { ...current, total, offset: examined, fingerprint } : undefined,
    };
  }
  private indexCustomerPage(realm: string, state: CustomerSearchState, total: number, examined: number, rows: QboCustomer[]) {
    if (total > 50_000) return;
    if (state.offset === 0) this.indexBuild = { realm, id: state.id, offset: 0, rows: [], expires: Date.now() + 15 * 60_000 };
    const build = this.indexBuild;
    if (!build || build.realm !== realm || build.id !== state.id || build.offset !== state.offset || build.expires <= Date.now()) return;
    build.rows.push(...rows);
    build.offset = examined;
    if (examined === total) {
      this.indexBuild = undefined;
      if (new Set(build.rows.map(row => row.id)).size !== build.rows.length)
        throw new QboDiscoveryError("qbo_customer_search_changed", 409);
      this.customerIndex = { realm, rows: build.rows, total, expires: Date.now() + 10 * 60_000 };
    }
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
    const excludedProjects: string[] = [];
    if (!this.config.nativeProjects) return { projects, excludedProjects, after: undefined, examined: 0 };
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
      if (!customers.has(node.customer?.id)) { excludedProjects.push("project:" + node.id); continue; }
      if (!label(node.name)) throw new QboDiscoveryError("qbo_discovery_validation");
      projects.push({ key: "project:" + node.id, id: node.id, name: label(node.name), customerId: node.customer.id,
        active: !["COMPLETED", "CANCELLED", "CLOSED", "INACTIVE"].includes(node.status), kind: "project" });
    }
    const next = data.pageInfo.hasNextPage ? data.pageInfo.endCursor : undefined;
    if (data.pageInfo.hasNextPage &&
        (typeof next !== "string" || !next || next.length > 1024 || next === after || !data.edges.length))
      throw new QboDiscoveryError("qbo_discovery_pagination", 409);
    return { projects, excludedProjects, after: next as string | undefined, examined: data.edges.length as number };
  }
  async projects(access: string, realm: string, customers: Set<string>, signal: AbortSignal) {
    const projects: QboSourceProject[] = [];
    const seen = new Set<string>();
    const cursors = new Set<string>();
    const excludedProjects = new Set<string>();
    let after: string | undefined;
    for (let page = 0; page < 20; page++) {
      const result = await this.projectPage(access, realm, customers, signal, after);
      for (const project of result.projects) {
        if (seen.has(project.key)) throw new QboDiscoveryError("qbo_discovery_pagination", 409);
        seen.add(project.key);
        projects.push(project);
      }
      for (const key of result.excludedProjects) {
        if (seen.has(key)) throw new QboDiscoveryError("qbo_discovery_pagination", 409);
        seen.add(key);
        excludedProjects.add(key);
      }
      if (!result.after) return { projects, excludedProjects: [...excludedProjects] };
      if (cursors.has(result.after)) throw new QboDiscoveryError("qbo_discovery_pagination", 409);
      cursors.add(result.after);
      after = result.after;
    }
    throw new QboDiscoveryError("qbo_discovery_scope_limit", 422);
  }
}
