import type { QboCustomer } from "../src/projects/qbo-discovery";
import assert from "node:assert/strict";
import test from "node:test";
import { customerHierarchy, customerQueryTerm, QboDiscoveryProvider } from "./qbo-discovery-provider";
import { qboConfig, QboInvoicesProvider } from "./qbo-invoices-provider";

const env = {
  QBO_INVOICES_ENABLED: "true", QBO_INVOICES_TENANT: "fixture", ALLOWED_ORIGIN: "https://portal.example.test",
  QBO_INVOICES_CLIENT_ID: "synthetic", QBO_INVOICES_CLIENT_SECRET: "synthetic",
  QBO_INVOICES_TOKEN_KEY: Buffer.alloc(32, 7).toString("base64"),
};
const cfg = qboConfig(env, "production")!;
const root = { id: "1", name: "Zagimē Nation", active: true };
const moved = { id: "3", name: "WO300", parentId: "90", active: true };
const historical = { id: "2", name: "WO200.1", parentId: "1", active: false };

test("discovery configuration needs neither a realm nor customer IDs and refuses an unrestricted invoice request", async () => {
  assert.deepEqual([cfg.realm, cfg.customerIds, cfg.currency], ["", [], ""]);
  const client = new QboInvoicesProvider(cfg, async () => { throw Error("Unexpected provider call"); });
  await assert.rejects(client.invoices("token"), /scope unavailable/);
  assert.throws(() => qboConfig({ ...env, QBO_INVOICES_CUSTOMER_IDS: "1" }, "production"));
});
type SearchCustomer = { Id: string; DisplayName: string; Active?: boolean; Job?: boolean; ParentRef?: { value: string } };

const largeInventory: SearchCustomer[] = Array.from({ length: 10_040 }, (_, i) => ({
  Id: String(40000 + i), DisplayName: "Morris test account " + i.toString().padStart(5, "0"),
}));
largeInventory[0].DisplayName = "Aardvark Consulting";
largeInventory[5000].DisplayName = "Morris Central O'Brien 50%";
largeInventory[5010].DisplayName = "Morris Central O'Brien 500";
for (let i = 20; i < 40; i++) Object.assign(largeInventory[i], {
  Job: true, ParentRef: { value: largeInventory[i === 20 ? 0 : i - 1].Id },
});
largeInventory[10036] = { Id: "92001", DisplayName: "Zagimē Anishinabēk Nation — branch", Job: true, ParentRef: { value: "92002" } };
largeInventory[10039] = { Id: "92002", DisplayName: "Zagimē Anishinabēk Nation", Active: false };

function searchFixture({ filtered = true, fail }: { filtered?: boolean | "unsupported"; fail?: (offset: number) => Response | undefined } = {}) {
  const queries: string[] = [];
  const provider = new QboDiscoveryProvider(cfg, async input => {
    const query = new URL(String(input)).searchParams.get("query")!;
    queries.push(query);
    assert.match(query, /from Customer where Active in \(true,false\)/);
    if (/^select count\(\*\)/.test(query)) return Response.json({ QueryResponse: { totalCount: largeInventory.length } });
    const start = Number(/startposition (\d+)/.exec(query)![1]);
    const size = Number(/maxresults (\d+)/.exec(query)![1]);
    const pattern = /DisplayName like '(.*?)' orderby/.exec(query)?.[1];
    if (pattern && filtered === "unsupported") return new Response(null, { status: 400 });
    const failure = !pattern && fail?.(start);
    if (failure) return failure;
    const matcher = pattern && new RegExp("^" + pattern.replace(/\\(['\\])/g, "$1").replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll("%", ".*") + "$", "iu");
    const inventory = !matcher ? largeInventory : filtered ? largeInventory.filter(row => matcher.test(row.DisplayName)) : [];
    return Response.json({ QueryResponse: { Customer: inventory.slice(start - 1, start - 1 + size), startPosition: start } });
  });
  return { provider, queries };
}

async function completeSearch(provider: QboDiscoveryProvider, term: string, exhaustive = false) {
  const matches = new Map<string, QboCustomer>();
  let page = await provider.search("token", "123", term, undefined, exhaustive);
  for (let calls = 1; ; calls++) {
    for (const row of page.matches) matches.set(row.id, row);
    if (!page.next) return { matches: [...matches.values()], calls, page };
    assert.ok(calls < 20, "search failed to terminate");
    page = await provider.search("token", "123", term, page.next, exhaustive);
  }
}

test("targeted searches find records across 10,040 customer identities and preserve exact names", async () => {
  const { provider, queries } = searchFixture();
  assert.equal(customerQueryTerm("ZAGIMĒ O'Brien 50%"), "zagime o'brien 50%");
  for (const term of ["Zagime", "Zagimē", "Anishinabek", "Anishinabēk", "Nation"]) {
    const result = await completeSearch(provider, term);
    assert.deepEqual(result.matches, [{ id: "92002", name: "Zagimē Anishinabēk Nation", active: false }]);
    assert.ok(result.calls <= 2);
  }
  for (const [term, id] of [["aarDVark", "40000"], ["O'Brien 50%", "45000"], ["Anishinabēk", "92002"]]) {
    const result = await completeSearch(provider, term);
    assert.deepEqual(result.matches.map(row => row.id), [id]);
  }
  assert.ok(queries.every(query => query.includes("DisplayName like")));
  assert.ok(queries.some(query => query.includes("O\\'Brien")));
});

test("fallback reaches every part of the inventory and reuses only a verified minimal identity index", async () => {
  const { provider, queries } = searchFixture({ filtered: false });
  const result = await completeSearch(provider, "Zagime");
  assert.deepEqual(result.matches.map(row => row.id), ["92002"]);
  assert.equal(result.page.examined, 10040);
  assert.equal(result.page.total, 10040);
  assert.equal(queries.filter(query => query.startsWith("select count")).length, 2);
  const fallback = queries.filter(query => query.endsWith("maxresults 1000"));
  assert.equal(fallback.length, 11);
  assert.ok(fallback.at(-1)?.includes("startposition 10001"));
  const before = queries.length;
  for (const [term, id] of [["Aardvark", "40000"], ["O'Brien 50%", "45000"], ["Nation", "92002"]]) {
    assert.deepEqual((await completeSearch(provider, term)).matches.map(row => row.id), [id]);
  }
  assert.ok(queries.slice(before).every(query => query.includes("DisplayName like")));
});

test("an unsupported name filter still completes the search, including the genuine no-match state", async () => {
  const { provider } = searchFixture({ filtered: "unsupported" });
  const found = await completeSearch(provider, "Anishinabek");
  assert.deepEqual(found.matches.map(row => row.id), ["92002"]);
  assert.equal(found.page.examined, largeInventory.length);
  const empty = await completeSearch(provider, "Unknown customer");
  assert.deepEqual(empty.matches, []);
  assert.equal(empty.page.examined, largeInventory.length);
  assert.ok(empty.calls <= 2);
});

test("browse advances through a page containing only nested jobs and detects the exact final page", async () => {
  const { provider } = searchFixture();
  assert.deepEqual(await provider.browse("token", "123", 2), { matches: [], more: true });
  const final = await provider.browse("token", "123", 502);
  assert.equal(final.more, false);
  assert.equal(final.matches.at(-1)?.name, "Zagimē Anishinabēk Nation");
});

test("search retries a rate limited checkpoint across instances and rejects incomplete inventory", async () => {
  const limited = searchFixture({ fail: start => start === 1001 ? new Response(null, { status: 429, headers: { "Retry-After": "30" } }) : undefined });
  const first = await limited.provider.search("token", "123", "Zagime", undefined, true);
  assert.equal(first.examined, 1000);
  assert.deepEqual(first.matches, []);
  assert.ok(first.next);
  await assert.rejects(limited.provider.search("token", "123", "Zagime", first.next, true), { code: "qbo_discovery_rate_limited" });
  const restarted = searchFixture();
  let step = await restarted.provider.search("token", "123", "Zagime", first.next, true);
  assert.equal(step.examined, 2000);
  while (step.next) step = await restarted.provider.search("token", "123", "Zagime", step.next, true);
  assert.deepEqual(step.matches.map(row => row.id), ["92002"]);
  assert.match(restarted.queries[0], /startposition 1001/);
  const broken = searchFixture({ fail: start => start === 1001 ? Response.json({ QueryResponse: {} }) : undefined });
  await assert.rejects(broken.provider.search("token", "123", "Zagime", first.next, true), { code: "qbo_customer_search_changed" });
});

test("hierarchy traverses by stable IDs and excludes reparented branches", () => {
  assert.deepEqual(customerHierarchy([root, moved, historical, { ...moved, id: "5", parentId: "2" }], "1").map(r => r.id), ["1", "2", "5"]);
  assert.throws(() => customerHierarchy([{ ...root, parentId: "9" }], "1"), /root customer changed/);
  assert.throws(() => customerHierarchy([root, root], "1"), /paging/);
});
test("partial customer or native-project pagination rejects the entire inventory", async () => {
  let page = 0;
  const customers = new QboDiscoveryProvider(cfg, async input => {
    if (String(input).endsWith("/customer/1")) return Response.json({ Customer: { Id: "1", DisplayName: root.name } });
    return ++page === 1 ? Response.json({ QueryResponse: {
      Customer: Array.from({ length: 100 }, (_, i) => ({ Id: String(i + 20), FullyQualifiedName: "Other:" + i })) } }) :
      new Response(null, { status: 500 });
  });
  await assert.rejects(customers.customers("token", "123", "1", AbortSignal.timeout(5000)), /qbo_discovery_provider/);
  page = 0;
  const native = new QboDiscoveryProvider({ ...cfg, nativeProjects: true }, async () => {
    if (++page === 2) return Response.json({ data: {}, errors: [{ message: "scope not available" }] });
    return Response.json({ data: { projectManagementProjects: { edges: [{ node: { id: "18", name: "Project", account: { id: "123" },
      customer: { id: "1" } } }], pageInfo: { hasNextPage: true, endCursor: "page2" } } } });
  });
  await assert.rejects(native.projects("token", "123", new Set(["1"]), AbortSignal.timeout(5000)), /qbo_discovery_validation/);
});
test("persistent page offsets can reach descendants beyond 2,500 unrelated or malformed records", async () => {
  let calls = 0;
  const provider = new QboDiscoveryProvider(cfg, async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/customer/1")) return Response.json({ Customer: { Id: "1", DisplayName: "Zagimē O'Brien", ParentRef: null } });
    const query = url.searchParams.get("query")!;
    assert.ok(query.includes("FullyQualifiedName like 'Zagimē O\\'Brien:%'"));
    const start = Number(/startposition (\d+)/.exec(query)?.[1]);
    calls++;
    const rows = start < 2601 ? Array.from({ length: 100 }, (_, i) => ({ Id: String(start + i + 100), ParentRef: null,
      FullyQualifiedName: "Unrelated:Project" })) : [
      { Id: "2", DisplayName: "Historical", Active: false, ParentRef: { value: "1" }, FullyQualifiedName: "Zagimē O'Brien:Historical" },
      { Id: "3", DisplayName: "Nested", ParentRef: { value: "2" }, FullyQualifiedName: "Zagimē O'Brien:Historical:Nested" },
    ];
    return Response.json({ QueryResponse: { Customer: rows, startPosition: start } });
  });
  const rows = await provider.customers("token", "123", "1", AbortSignal.timeout(5000));
  assert.equal(calls, 27);
  assert.deepEqual(rows.map(row => [row.id, row.active]), [["1", true], ["2", false], ["3", true]]);
});
test("metadata retries a short rate limit but returns long limits and slow timeouts without advancing", async () => {
  let calls = 0;
  const provider = new QboDiscoveryProvider(cfg, async () => ++calls === 1 ?
    new Response(null, { status: 429, headers: { "Retry-After": "0" } }) : Response.json({ QueryResponse: {} }));
  assert.deepEqual((await provider.descendantPage("token", "123", root, 1)).records, []);
  assert.equal(calls, 2);
  const rate = new QboDiscoveryProvider(cfg, async () => new Response(null, { status: 429, headers: { "Retry-After": "30" } }));
  await assert.rejects(rate.descendantPage("token", "123", root, 2), { code: "qbo_discovery_rate_limited", status: 429, providerStatus: 429 });
  const slow = new QboDiscoveryProvider(cfg, async (_url, options) => new Promise<Response>((_resolve, reject) => {
    options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true });
  }));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20);
  try {
    await assert.rejects(slow.descendantPage("token", "123", root, 2, controller.signal), { code: "qbo_discovery_timeout" });
  } finally { clearTimeout(timer); }
});
test("a malformed candidate or inconsistent page cursor cannot verify an empty hierarchy", async () => {
  let envelope: unknown = { Customer: [{ Id: "2", DisplayName: "Candidate", ParentRef: null, FullyQualifiedName: "Zagimē Nation:Candidate" }] };
  const provider = new QboDiscoveryProvider(cfg, async () => Response.json({ QueryResponse: envelope }));
  await assert.rejects(provider.descendantPage("token", "123", root, 1), { code: "qbo_discovery_validation" });
  envelope = { Customer: [], startPosition: 1, maxResults: 0 };
  assert.equal((await provider.descendantPage("token", "123", root, 1)).more, false);
  envelope = { Customer: [{ Id: "2" }], startPosition: 1 };
  await assert.rejects(provider.descendantPage("token", "123", root, 2), { code: "qbo_discovery_pagination" });
  envelope = { Invoice: [{ Id: "2" }] };
  await assert.rejects(provider.descendantPage("token", "123", root, 2), { code: "qbo_discovery_pagination" });
  envelope = { Customer: [null] };
  await assert.rejects(provider.descendantPage("token", "123", root, 1), { code: "qbo_discovery_validation" });
});

test("native inventory fails closed when a project changes ownership between pages", async () => {
  let page = 0;
  const provider = new QboDiscoveryProvider({ ...cfg, nativeProjects: true }, async () => {
    page++;
    const node = { id: "18", name: "A project", account: { id: "123" }, customer: { id: page === 1 ? "1" : "900" } };
    return Response.json({ data: { projectManagementProjects: {
      edges: [{ node }], pageInfo: { hasNextPage: page === 1, endCursor: "page-two" },
    } } });
  });
  await assert.rejects(provider.projects("token", "123", new Set(["1"]), AbortSignal.timeout(5000)),
    { code: "qbo_discovery_pagination" });
});
