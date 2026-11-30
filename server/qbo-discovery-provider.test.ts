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
test("accent-insensitive partial search preserves names and treats punctuation literally", async () => {
  assert.equal(customerQueryTerm("ZAGIMĒ O'Brien 50%"), "zagime o'brien 50%");
  const who = "Zagimē O'Brien";
  const provider = new QboDiscoveryProvider(cfg, async input => {
    const url = new URL(String(input));
    assert.match(url.searchParams.get("query")!, /Active in \(true,false\).*startposition 101/);
    assert.doesNotMatch(url.searchParams.get("query")!, /like/i);
    return Response.json({ QueryResponse: { Customer: [
      { Id: "1", DisplayName: who, Active: true, Notes: "private", Balance: 12345 },
      { Id: "2", DisplayName: who + " Foundation" },
      { Id: "3", DisplayName: who + " Project", Job: true, ParentRef: { value: "2" } },
      { Id: "4", DisplayName: "Other" },
    ] } });
  });
  const result = await provider.search("token", "123", "ZAGIME O'BR", 2);
  assert.deepEqual(result.matches, [{ id: "1", name: who, active: true }, { id: "2", name: who + " Foundation", active: true }]);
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
