import assert from "node:assert/strict";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { chromium, firefox, webkit, type Page } from "playwright";
import type { Auth, UserRecord } from "firebase-admin/auth";
import type { ReportingBackend } from "../server/backend";
import { firebaseRuntime } from "../server/firebase";
import { key } from "../server/firestore-store";
import { apiServer, RequestLimit } from "../server/http";
import { seedProjectSynthetic } from "../server/project-operator";
import { ProjectBackend, ProjectStore } from "../server/project-workspace";
import { invoiceSchedulePath } from "../server/qbo-invoice-scheduler";
import { QboInvoices } from "../server/qbo-invoices";
import { QboInvoicesProvider } from "../server/qbo-invoices-provider";
import { projectView, type Project } from "../src/projects/model";
import { restrictQboFirestore } from "./qbo-firestore-role";

function pdfFixture() {
  const content = "BT /F1 22 Tf 55 702 Td (Synthetic QuickBooks invoice) Tj ET\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length " + content.length + " >>\nstream\n" + content + "endstream",
  ];
  let text = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = text.length;
    text += (index + 1) + " 0 obj\n" + object + "\nendobj\n";
    return offset;
  });
  return Buffer.from(text + "xref\n0 6\n0000000000 65535 f \n" +
    offsets.map(offset => String(offset).padStart(10, "0") + " 00000 n \n").join("") +
    "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" + text.length + "\n%%EOF\n");
}

test("invoice lifecycle and responsive workspaces use the restricted production Firestore permissions", { timeout: 280_000 }, async () => {
  const runtime = firebaseRuntime("emulator", "demo-mi-security", "mi-client-staging");
  const tenant = "synthetic-invoice-browser";
  const directory = await mkdtemp(join(tmpdir(), "mi-qbo-invoices-"));
  const root = runtime.db.collection("tenants").doc(tenant);
  await seedProjectSynthetic(runtime.db, tenant, true);
  const p1 = "synthetic-delivery", p2 = "synthetic-planning";
  for (const [id, name] of [[p1, "Board reporting"], [p2, "Regular consulting"]]) {
    const ref = root.collection("projects").doc(id);
    const project = { ...(await ref.get()).data(), name, published: true,
      workOrderReference: id === p1 ? "WO1268" : "WO1267" } as Project;
    await ref.set(project);
    await root.collection("projectViews").doc(id).set(projectView(project, 0));
  }
  for (const [id, projectIds] of [["client", [p1, p2]], ["limited", [p1]], ["empty", []], ["finance", []], ["unpublished", ["finance-private"]]] as const)
    await root.collection("memberships").doc(key(id)).set({
      schemaVersion: 2, tenantId: tenant, subject: id, role: "client", approved: true, enabled: true, projectIds,
    });
  const privateProject = { ...(await root.collection("projects").doc(p1).get()).data()!, id: "finance-private",
    name: "PRIVATE-FINANCE-PROJECT", published: false, workOrderReference: "WO400",
  } as Project;
  await root.collection("projects").doc(privateProject.id).set(privateProject);
  await root.collection("projectViews").doc(privateProject.id).set(projectView(privateProject, 0));
  const timeSentinel = root.collection("timeMappings").doc("invoice-isolation-check");
  await timeSentinel.set({ untouched: true });
  const restricted = restrictQboFirestore(runtime.db);
  const withoutDelete = { code: 7 };
  await assert.rejects(timeSentinel.delete(), withoutDelete);
  await assert.rejects(runtime.db.runTransaction(async tx => { tx.delete(timeSentinel); }), withoutDelete);
  assert.deepEqual(restricted.denied.splice(0), ["datastore.entities.delete", "datastore.entities.delete"]);
  const integration = root.collection("invoiceIntegration");
  const connectionRef = integration.doc("connection");
  const mirrorRef = integration.doc("mirror");
  const now = () => new Date("2026-11-27T16:00:00Z").getTime();
  const store = new ProjectStore(runtime.db, "owner");
  const projects = new ProjectBackend(store, { async verify(value) {
    const subject = value.slice(7);
    return { subject, issuer: "fixture", audience: "fixture", expiresAt: now() + (subject === "expired" ? -1 : 60_000), disabled: subject === "disabled-staff" || subject === "disabled-client", revoked: subject === "revoked-client",
      ...(["owner", "staff", "disabled-staff"].includes(subject) ? { corporatePolicy: true, staffTenantId: tenant } : {}),
      ...(subject === "other-staff" && { corporatePolicy: true, staffTenantId: "unrelated-tenant" }) };
  } }, { issuer: "fixture", audience: "fixture", now });
  const fixture = { Id: "1", DocNumber: "1024", TxnDate: "2026-11-01", DueDate: "2026-11-27", TotalAmt: 7800, Balance: 5800,
    CustomerRef: { value: "600", name: "Synthetic private customer" }, ProjectRef: { value: "31" },
    PrivateNote: "QBO-PRIVATE-NOTE", Line: [{ Description: "Related work order WO1267.", SalesItemLineDetail: { CustomerRef: { value: "601" } } }],
  };
  const paid = { ...fixture, Id: "2", DocNumber: "1018", Balance: 0, TxnDate: "2026-10-21", Line: [] };
  const unmapped = { ...fixture, Id: "4", DocNumber: "1031", ProjectRef: undefined, Line: [], DueDate: "2026-12-12" };
  const next = { ...fixture, Id: "3", DocNumber: "1030", TotalAmt: 2100, Balance: 2100, DueDate: "2026-12-04", Line: [] };
  let queryBarrier: Promise<void> | undefined;
  let reportQuery: (() => void) | undefined;
  const unresolved = Array.from({ length: 9 }, (_, index) => ({
    ...fixture, Id: String(51 + index), DocNumber: String(5000 + index), ProjectRef: { value: "700" + index },
    Balance: 0, TxnDate: "2026-02-01",
  }));
  let pdfChanged = false, pdfMoved = false, pdfRequests = 0;
  const extraRows = [
    { ...unmapped, Id: "60", DocNumber: "6000", TxnDate: "2026-08-10", DueDate: "2026-09-30", TotalAmt: 35_000, Balance: 35_000 },
    { ...paid, Id: "61", DocNumber: "6001", TxnDate: "2026-08-11", ProjectRef: { value: "32" } },
    { ...paid, Id: "62", DocNumber: "6002", TxnDate: "2026-08-12", CustomerRef: { value: "604", name: "Private project job" }, ProjectRef: undefined },
    { ...paid, Id: "63", DocNumber: "6003", TxnDate: "2026-08-13", CustomerRef: { value: "605", name: "Unmapped project job" }, ProjectRef: undefined },
  ];
  let fixtureRows = [fixture, paid, next, unmapped, ...unresolved, ...extraRows], refreshes = 0, grants = 0, disconnected = false, upstreamFailure = false, revokeFailure = false;
  const customers = [
    { Id: "600", DisplayName: "Zagimē Synthetic Nation", Active: true },
    { Id: "601", DisplayName: "WO1267 — Regular consulting", Job: true, ParentRef: { value: "600" }, Active: true },
    { Id: "602", DisplayName: "WO1267.1 — Historical review", Job: true, ParentRef: { value: "601" }, Active: false },
    { Id: "604", DisplayName: "Third scoped job", Job: true, ParentRef: { value: "601" }, Active: true },
    { Id: "605", DisplayName: "Fourth scoped job", Job: true, ParentRef: { value: "604" }, Active: true },
    { Id: "900", DisplayName: "Zagimē Synthetic Nation Foundation", Active: true },
  ];
  const qualified = (row: typeof customers[number], depth = 0): string => {
    const parent = customers.find(candidate => candidate.Id === row.ParentRef?.value);
    return parent && depth < 5 ? qualified(parent, depth + 1) + ":" + row.DisplayName : row.DisplayName;
  };
  const searchInventory = Array.from({ length: 10_040 }, (_, i) => ({
    Id: String(10000 + i), DisplayName: "Synthetic account " + i.toString().padStart(5, "0"), Active: true,
  }));
  let pauseCustomerSearch = true;
  const searchOffsets: number[] = [];
  let pauseDiscovery = true;
  const discoveryOffsets: number[] = [];
  const native = [
    { id: "31", name: "WO1268 — Board reporting", status: "OPEN", account: { id: "123" }, customer: { id: "600" } },
    { id: "32", name: "Native consulting", status: "OPEN", account: { id: "123" }, customer: { id: "601" } },
  ];
  const queriedCustomers: string[] = [];
  const cfg = {
    tenant, realm: "", customerIds: [], currency: "", clientId: "fixture", clientSecret: "fixture",
    key: Buffer.alloc(32, 1), sandbox: true, redirect: "", nativeProjects: true, mappings: [],
  };
  const provider = new QboInvoicesProvider(cfg, async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("tokens/bearer")) {
      const form = init?.body as URLSearchParams;
      if (form.get("grant_type") === "authorization_code") {
        assert.equal(form.get("code"), "synthetic-code");
        grants++;
      }
      else {
        assert.equal(form.get("refresh_token"), "synthetic-refresh-" + refreshes);
        refreshes++;
      }
      return Response.json({ access_token: "synthetic-access", refresh_token: "synthetic-refresh-" + refreshes });
    }
    if (url.pathname.endsWith("tokens/revoke")) {
      assert.equal(JSON.parse(String(init?.body)).token, "synthetic-refresh-" + refreshes);
      assert.deepEqual((await mirrorRef.get()).data(), { invalidated: true });
      assert.equal((await connectionRef.get()).get("token"), undefined);
      disconnected = true;
      return new Response(null, { status: revokeFailure ? 503 : 200 });
    }
    if (url.pathname.endsWith("/companyinfo/124")) return new Response(null, { status: 403 });
    if (url.pathname.endsWith("/companyinfo/123")) return Response.json({ CompanyInfo: { CompanyName: "Synthetic Morris Company" } });
    if (url.pathname.endsWith("/preferences")) return Response.json({ Preferences: { CurrencyPrefs: { HomeCurrency: { value: "CAD" } } } });
    const customerId = /\/customer\/(\d+)$/.exec(url.pathname)?.[1];
    if (customerId) return Response.json({ Customer: customers.find(row => row.Id === customerId) });
    if (url.pathname === "/graphql") {
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer synthetic-access");
      assert.ok(JSON.parse(String(init?.body)).variables.filter.customer.in.every((row: { id: string }) => /^\d+$/.test(row.id)));
      assert.match(String(init?.body), /query InvoiceProjects/);
      return Response.json({ data: { projectManagementProjects: { pageInfo: { hasNextPage: false }, edges: native.map(node => ({ node })) } } });
    }
    const documentRequest = /\/invoice\/(\d+)(\/pdf)?$/.exec(url.pathname);
    if (documentRequest) {
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer synthetic-access");
      const row = fixtureRows.find(row => row.Id === documentRequest[1]);
      if (!row) return new Response(null, { status: 404 });
      if (documentRequest[2]) {
        assert.equal(new Headers(init?.headers).get("accept"), "application/pdf");
        pdfRequests++;
        return new Response(new Uint8Array(pdfFixture()), { headers: { "content-type": "application/pdf" } });
      }
      return Response.json({ Invoice: { ...row, ...(pdfChanged && { PrivateNote: "Changed by provider" }),
        ...(pdfMoved && { CustomerRef: { value: "900" } }) } });
    }
    const query = url.searchParams.get("query")!;
    if (query.includes("from Customer")) {
      if (!query.includes("orderby FullyQualifiedName")) {
        const sorted = [...searchInventory, ...customers].sort((a, b) => a.DisplayName.localeCompare(b.DisplayName));
        if (query.startsWith("select count")) return Response.json({ QueryResponse: { totalCount: sorted.length } });
        const start = Number(/startposition (\d+)/.exec(query)![1]);
        const size = Number(/maxresults (\d+)/.exec(query)![1]);
        if (query.includes("DisplayName like")) return Response.json({ QueryResponse: {} });
        if (size === 1000) {
          searchOffsets.push(start);
          if (start === 1001 && pauseCustomerSearch) {
            await new Promise(resolve => setTimeout(resolve, 900));
            return new Response(null, { status: 429, headers: { "Retry-After": "30" } });
          }
        }
        return Response.json({ QueryResponse: { startPosition: start, Customer: sorted.slice(start - 1, start - 1 + size) } });
      }
      const start = Number(/startposition (\d+)/.exec(query)?.[1]);
      discoveryOffsets.push(start);
      if (pauseDiscovery && start === 101) {
        await new Promise(resolve => setTimeout(resolve, 650));
        return new Response(null, { status: 429, headers: { "Retry-After": "30" } });
      }
      const prefix = /FullyQualifiedName like '(.+):%'/.exec(query)?.[1] + ":";
      const children = customers.map(row => ({ ...row, FullyQualifiedName: qualified(row) }))
        .filter(row => row.FullyQualifiedName.startsWith(prefix));
      const unrelated = Array.from({ length: 100 - children.length }, () => ({ ParentRef: null, FullyQualifiedName: "Unrelated:Invalid" }));
      return Response.json({ QueryResponse: { startPosition: start, Customer: pauseDiscovery ? [...children, ...unrelated] : start > 1 ? [] : children } });
    }
    reportQuery?.();
    await queryBarrier;
    const match = /from Invoice where CustomerRef = '(\d+)'/.exec(query);
    assert.ok(match);
    queriedCustomers.push(match[1]);
    return upstreamFailure ? new Response(null, { status: 502 }) : Response.json({ QueryResponse: { Invoice: fixtureRows.filter(row => row.CustomerRef.value === match[1]) } });
  });
  const profiles: Pick<Auth, "getUsers"> = {
    async getUsers(identifiers) {
      const users = identifiers.flatMap(identifier => "uid" in identifier ? [{
        uid: identifier.uid, displayName: identifier.uid === "finance" ? "Taylor Finance" : "Fixture " + identifier.uid,
        email: identifier.uid + "@example.test", emailVerified: true, disabled: false,
        providerData: [{ providerId: "google.com", uid: identifier.uid }],
      } as UserRecord] : []);
      return { users, notFound: [] };
    },
  };
  const options = { projects, invoices: new QboInvoices(store, provider, now, profiles), frontend: directory,
    allowedOrigin: "", limit: new RequestLimit(2000),
    authorizeInvoiceSchedule: async (auth: string) => {
      if (auth !== "Bearer synthetic-schedule") throw Error("Unauthenticated");
      return "invoice-scheduler@example.invalid";
    } };
  const server = apiServer(undefined as unknown as ReportingBackend, options);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  options.allowedOrigin = origin;
  cfg.redirect = origin + "/qbo-invoice-callback.html";
  const call = (role: string, action = "", body?: Record<string, unknown>, scope = tenant) =>
    fetch(origin + "/api/v2/tenants/" + scope + "/invoices" + action, { headers: {
      Authorization: "Bearer " + role, ...(body && { "Content-Type": "application/json" }),
    }, ...(body && { method: "POST", body: JSON.stringify(body) }) });
  const invoicePdf = (role: string, id: string, intent = "view", scope = tenant) =>
    call(role, "/" + id + "/pdf?intent=" + intent, undefined, scope);
  const scheduled = (role = "synthetic-schedule") => fetch(origin + invoiceSchedulePath, { method: "POST", headers: { Authorization: "Bearer " + role } });
  try {
    assert.equal((await scheduled("owner")).status, 401);
    const buildWorkspace = (root: string, name: string) => build({
      stdin: { contents: `import React from "react"; import {createRoot} from "react-dom/client";
        import {PlatformApplication} from "./src/api/PlatformApplication"; import {SecuredApiClient} from "./src/api/client";
        import {ThemeSelector,usePlatformTheme} from "./src/api/PlatformTheme"; import {WorkspaceSessionControls,WorkspaceAccount} from "./src/api/WorkspaceToolbar"; import "./src/reporting/nordic.css"; import "./src/api/secure.css";
        import "./src/api/platform.css"; import "./src/api/platform-theme.css";
        const api = new SecuredApiClient(true, location.origin, async () => window.__role, undefined, undefined, "projects");
        const tenant = ${JSON.stringify(tenant)};
        function App({workspace}) { const {theme,appearance,change} = usePlatformTheme();
          return <WorkspaceSessionControls.Provider value={<><ThemeSelector theme={theme} onChange={change} compact /><WorkspaceAccount onSignOut={()=>{}} /></>}>
          <section className="nordic secure-shell platform-shell" data-theme={appearance} data-workspace="true">
            <PlatformApplication client={api} workspace={workspace} month="2026-11" unsaved={false} onUnsavedChange={()=>{}} onDenied={()=>{}} />
          </section></WorkspaceSessionControls.Provider>; }
        api.call(tenant, "workspace").then(workspace => createRoot(document.getElementById("root")).render(<App workspace={workspace}/>));`,
        resolveDir: root, loader: "jsx" },
      bundle: true, outfile: join(directory, name + ".js"), jsx: "automatic", external: ["/branding/*"],
      define: { "process.env.NODE_ENV": '"production"', "import.meta.env": '{"BASE_URL":"/"}' },
      loader: { ".woff2": "file", ".woff": "file" },
    });
    await buildWorkspace(process.cwd(), "test");
    const baseline = process.env.MI_INVOICE_BASELINE_ROOT;
    if (baseline) await buildWorkspace(baseline, "finance-baseline");
    await writeFile(join(directory, "index.html"), '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/test.css"><div id="root"></div><script src="/test.js" defer></script></html>');
    await cp(resolve("node_modules/pdfjs-dist/build/pdf.worker.min.mjs"), join(directory, "pdf.worker.min.mjs"));
    await cp(resolve("public/branding"), join(directory, "branding"), { recursive: true });
    for (const ext of ["html", "js"]) await cp(resolve("public/qbo-invoice-callback." + ext), join(directory, "qbo-invoice-callback." + ext));
    assert.equal((await call("stranger")).status, 403);
    assert.equal((await call("client", "/connect", {})).status, 403);
    assert.equal((await call("staff", "/connect", {})).status, 200);
    assert.equal((await (await call("staff")).json()).canManage, true);
    assert.equal((await (await call("client")).json()).canManage, undefined);
    assert.equal((await call("stranger", "/connect", {})).status, 403);
    assert.equal((await call("disabled-staff", "/connect", {})).status, 401);
    assert.equal((await call("other-staff", "/connect", {})).status, 403);
    assert.equal((await call("staff@morrisinteractive.ca", "/connect", {})).status, 403);
    assert.equal((await call("owner", "", undefined, "unrelated-tenant")).status, 403);
    assert.equal((await call("client", "?preview=published")).status, 403);
    const begin = await call("owner", "/connect", {});
    const state = new URL((await begin.json()).url).searchParams.get("state")!;
    assert.equal((await call("owner", "/callback", { realm: "124", state, code: "synthetic-code" })).status, 503);
    assert.equal((await call("owner", "/sync", {})).status, 503);
    assert.equal(queriedCustomers.length, 0);
    assert.equal((await call("owner", "/callback", { realm: "123", state, code: "incorrect-state", extra: "forbidden" })).status, 400);

    const evidence = resolve("test-results/platform-routes-browser/qbo-invoices");
    await mkdir(evidence, { recursive: true });
    const browser = await chromium.launch();
    try {
      const staff = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
      await staff.addInitScript(() => { Reflect.set(window, "__role", "staff"); });
      await staff.route("https://appcenter.intuit.com/**", route => {
        const state = new URL(route.request().url()).searchParams.get("state")!;
        return route.fulfill({ status: 302, headers: { location: cfg.redirect + "?code=synthetic-code&realmId=123&state=" + state } });
      });
      const page = await staff.newPage();
      const browserErrors: string[] = [];
      page.on("pageerror", error => browserErrors.push(error.message));
      page.on("console", message => { if (message.type() === "error") browserErrors.push(message.text()); });
      const invoiceRead = origin + "/api/v2/tenants/" + tenant + "/invoices";
      let finishLoading!: () => void;
      const delayed = new Promise<void>(resolve => { finishLoading = resolve; });
      await page.route(invoiceRead, async route => { await delayed; await route.continue(); });
      await page.goto(origin + "/workspace/invoices");
      await page.getByText("Loading invoices…", { exact: true }).waitFor();
      await page.screenshot({ path: join(evidence, "qbo-loading-verified-staff-1440.png") });
      finishLoading();
      try {
        const connect = page.getByRole("button", { name: "Connect QuickBooks Online", exact: true });
        await connect.waitFor({ timeout: 8000 });
        await page.screenshot({ path: join(evidence, "qbo-disconnected-verified-staff-1440.png") });
        await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
        for (const [width, height] of [[768, 1024], [390, 844]]) {
          await page.setViewportSize({ width, height });
          assert.ok(await connect.isVisible());
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          await page.screenshot({ path: join(evidence, "qbo-disconnected-verified-staff-dark-" + width + ".png") });
        }
        await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.unroute(invoiceRead);
        for (const state of [
          { name: "disabled", heading: "Integration disabled", configured: false, canManage: true },
          { name: "restricted", heading: "Administrator permission required", configured: true, canManage: false },
        ]) {
          await page.route(invoiceRead, route => route.fulfill({ json: { ...state, today: "2026-11-27", freshness: "unavailable", invoices: [] } }));
          await page.reload();
          await page.getByRole("heading", { name: state.heading, exact: true }).waitFor();
          assert.equal(await connect.count(), 0);
          await page.screenshot({ path: join(evidence, "qbo-" + state.name + "-1440.png") });
          await page.unroute(invoiceRead);
        }
        await page.route(invoiceRead, route => route.fulfill({ status: 503, json: { error: "unavailable" } }));
        await page.reload();
        await page.getByRole("alert").filter({ hasText: "Invoices could not be refreshed" }).waitFor();
        await page.screenshot({ path: join(evidence, "qbo-load-error-1440.png") });
        await page.unroute(invoiceRead);
        await page.getByRole("button", { name: "Retry", exact: true }).click();
        await connect.click();
      } catch (error) {
        throw new Error("Staff invoice screen did not load: " + JSON.stringify(browserErrors) + " " + (await page.locator("body").innerText()).slice(0, 1200), { cause: error });
      }
      await page.getByText("QuickBooks Online connected. Confirm the company and customer.").waitFor();
      const setup = page.getByRole("region", { name: "QuickBooks connection setup" });
      await setup.getByRole("heading", { name: "Synthetic Morris Company" }).waitFor();
      assert.equal(await page.getByRole("button", { name: "Sync invoices" }).isDisabled(), true);
      await setup.getByRole("button", { name: "Confirm company" }).click();
      await setup.getByRole("button", { name: "Browse Customers" }).click();
      await setup.getByRole("combobox", { name: "QuickBooks customer directory" }).waitFor();
      await setup.getByRole("searchbox", { name: "Search for a customer" }).fill("ZAGIME");
      assert.equal(await setup.getByRole("combobox", { name: "QuickBooks customer directory" }).count(), 0);
      await setup.getByRole("button", { name: "Search", exact: true }).click();
      await setup.getByText(/Checking company inventory: 1,000 of 10,046 records checked/).waitFor();
      assert.equal(await setup.getByText(/No matching customers/).count(), 0);
      await page.screenshot({ path: join(evidence, "qbo-search-inventory-progress-1440.png"), animations: "disabled" });
      await setup.getByRole("alert").filter({ hasText: "QuickBooks is limiting requests" }).waitFor();
      await page.screenshot({ path: join(evidence, "qbo-search-rate-limit-1440.png"), animations: "disabled" });
      pauseCustomerSearch = false;
      await setup.getByRole("button", { name: "Retry search" }).click();
      await setup.getByText("Search complete · 2 matching customers").waitFor();
      assert.deepEqual(searchOffsets, [1, 1001, 1001, 2001, 3001, 4001, 5001, 6001, 7001, 8001, 9001, 10001]);
      const picker = setup.getByRole("combobox", { name: "Matching QuickBooks customers" });
      assert.equal(await picker.inputValue(), "");
      assert.deepEqual(await picker.locator("option").allTextContents(), [
        "Select a customer", "Zagimē Synthetic Nation · Active · Ref. ending 600",
        "Zagimē Synthetic Nation Foundation · Active · Ref. ending 900",
      ]);
      const searchInput = await setup.getByRole("searchbox", { name: "Search for a customer" }).boundingBox();
      const searchButton = await setup.getByRole("button", { name: "Search", exact: true }).boundingBox();
      assert.ok(searchInput && searchButton);
      assert.ok(Math.abs((searchInput.y + searchInput.height) - (searchButton.y + searchButton.height)) <= 1);
      await page.screenshot({ path: join(evidence, "qbo-customer-discovery-1440.png"), fullPage: true, animations: "disabled" });
      await picker.selectOption("600");
      await page.setViewportSize({ width: 390, height: 844 });
      await picker.scrollIntoViewIfNeeded();
      await setup.getByText("Active · Ref. ending 600", { exact: true }).waitFor();
      assert.ok(await page.locator("body").evaluate(body => body.scrollWidth <= window.innerWidth));
      const mobilePicker = await picker.boundingBox();
      assert.ok(mobilePicker && mobilePicker.x >= 0 && mobilePicker.x + mobilePicker.width <= 390);
      await page.screenshot({ path: join(evidence, "qbo-customer-picker-390.png"), animations: "disabled" });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.evaluate(() => window.scrollTo(0, 0));
      page.once("dialog", dialog => dialog.accept());
      await setup.getByRole("button", { name: "Confirm customer binding" }).click();
      await setup.getByText(/1 customer page checked · 100 customer records examined/).waitFor();
      assert.equal(await page.getByRole("button", { name: "Sync invoices" }).isDisabled(), true);
      await page.screenshot({ path: join(evidence, "qbo-discovery-progress-1440.png") });
      await setup.getByRole("button", { name: "Retry discovery" }).waitFor();
      await setup.getByText(/QuickBooks is limiting requests/).waitFor();
      await page.screenshot({ path: join(evidence, "qbo-discovery-rate-limit-1440.png") });
      const checkpoint = (await (await call("staff")).json()).setup.discovery;
      assert.deepEqual([checkpoint.pages, checkpoint.examined], [1, 100]);
      assert.equal((await call("staff", "/sync", {})).status, 409);
      assert.equal((await (await call("client")).json()).setup, undefined);
      await page.reload();
      await setup.getByRole("button", { name: "Retry discovery" }).waitFor();
      pauseDiscovery = false;
      restricted.failNextInvalidation();
      await setup.getByRole("button", { name: "Retry discovery" }).click();
      await setup.getByText("The workspace could not save discovery progress. Retry discovery from the last saved checkpoint.").waitFor();
      const saved = await connectionRef.get();
      assert.equal(saved.get("setup.pendingDiscovery.stage"), "scope");
      assert.equal(saved.get("setup.pendingDiscovery.rows").length, 4);
      assert.equal(saved.get("setup.pendingDiscovery.id"), checkpoint.id);
      assert.equal(saved.get("setup.binding"), undefined);
      assert.equal(saved.get("setup.confirmed"), true);
      assert.ok(saved.get("token") && !saved.get("token").includes("synthetic-refresh"));
      assert.equal((await mirrorRef.get()).exists, false);
      assert.equal((await (await call("client")).json()).freshness, "unavailable");
      const grantsBeforeResume = grants;
      await setup.getByRole("button", { name: "Retry discovery" }).click();
      await page.locator(".mi-qbo-management:not([open])").waitFor();
      const manageQbo = page.getByText("Manage QuickBooks connection and project mappings", { exact: true });
      await manageQbo.click();
      await setup.getByText("6 discovered projects and jobs · 0 linked").waitFor();
      assert.equal(grants, grantsBeforeResume, "resuming a persisted checkpoint uses the existing OAuth grant");
      assert.equal((await connectionRef.get()).get("setup.pendingDiscovery"), null);
      assert.equal((await connectionRef.get()).get("setup.binding.id"), checkpoint.id);
      assert.deepEqual((await mirrorRef.get()).data(), { invalidated: true });
      assert.deepEqual(discoveryOffsets, [1, 101, 101]);
      assert.equal(queriedCustomers.length, 0);
      await setup.getByText(/Customer job · Historical/).waitFor();
      for (const [name, project] of [["WO1267 — Regular consulting", p2], ["WO1268 — Board reporting", p1]]) {
        const row = setup.getByRole("listitem").filter({ hasText: name });
        await row.getByRole("button", { name: "Link to Existing Project" }).click();
        assert.equal(await setup.getByRole("combobox", { name: "Platform project" }).inputValue(), project);
        await setup.getByRole("button", { name: "Confirm link" }).click();
        await row.getByText(/Linked to/).waitFor();
      }
      await page.setViewportSize({ width: 390, height: 844 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.screenshot({ path: join(evidence, "qbo-project-inventory-390.png"), fullPage: true, animations: "disabled" });
      await page.setViewportSize({ width: 1440, height: 900 });
      await setup.getByRole("listitem").filter({ hasText: "Historical review" }).getByRole("link", { name: "Create Project" }).click();
      const draft = page.getByRole("form", { name: "Create a project" });
      assert.equal(await draft.getByRole("textbox", { name: "Project name" }).inputValue(), "WO1267.1 — Historical review");
      await draft.getByRole("button", { name: "Cancel", exact: true }).click();
      await page.locator(".mi-qbo-management:not([open])").waitFor();
      await manageQbo.click();
      await setup.getByText("6 discovered projects and jobs · 3 linked").waitFor();
      assert.equal((await call("client", "/discovery", { action: "search", realm: "123", term: "Zagimē", page: 1 })).status, 403);
      const setupView = await (await call("owner")).json();
      assert.equal((await call("staff", "/discovery", { action: "link", realm: "123", bindingId: setupView.setup.binding,
        source: "job:604", projectId: "finance-private" })).status, 200);
      await page.getByRole("button", { name: "Sync invoices" }).click();
      await page.getByText("17 invoices synced from QuickBooks Online.").waitFor();
      if (await page.locator(".mi-qbo-management[open]").count()) await manageQbo.click();
      const reconciled = await (await call("owner")).json();
      assert.equal(reconciled.invoices.length, 17);
      assert.equal(reconciled.invoices.filter((row: { classification: string }) => row.classification === "verification").length, 10);
      assert.equal(reconciled.invoices.find((row: { id: string }) => row.id === "4").classification, "direct");
      assert.equal(reconciled.invoices.find((row: { id: string }) => row.id === "1").classification, "project");
      assert.equal(reconciled.invoices.reduce((total: number, row: { balance: number }) => total + row.balance, 0), 4_870_000);
      const unresolvedRow = reconciled.invoices.find((row: { id: string }) => row.id === "51");
      assert.equal((await call("staff", "/approval", { id: "51", revision: unresolvedRow.approval.revision, approved: true })).status, 400);
      assert.equal(reconciled.invoices.find((row: { id: string }) => row.id === "61").projects[0].id, p2);
      assert.equal((await call("staff", "/finance-access")).status, 403);
      assert.equal((await call("finance", "/finance-access")).status, 403);
      const financeGrant = { profile: key("finance"), expected: false, tenantFinance: true };
      const allFigures = (dashboard: typeof reconciled) => dashboard.invoices.map((row: { number: string; total: number; balance: number }) =>
        [row.number, row.total, row.balance]);
      assert.deepEqual((await mirrorRef.get()).get("approvals"), {});
      assert.deepEqual((await (await call("finance")).json()).invoices, []);
      const activeMembers = await root.collection("memberships").where("enabled", "==", true).get();
      const enable = (enabled: boolean) => Promise.all(activeMembers.docs.map(doc => doc.ref.update({ enabled })));
      await enable(false);
      const withoutProfiles = await (await call("staff", "?preview=published")).json();
      assert.deepEqual(allFigures(withoutProfiles), allFigures(reconciled));
      assert.equal((await call("finance")).status, 403);
      await enable(true);
      const withoutReports = await root.collection("projectViews").where("published", "==", true).get();
      const setPublished = (published: boolean) => Promise.all(withoutReports.docs.map(doc => doc.ref.update({ published })));
      await setPublished(false);
      assert.equal((await root.collection("projectViews").where("published", "==", true).get()).size, 0);
      const actors = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
      await actors.addInitScript(() => { Reflect.set(window, "__role", "owner"); });
      const ownerPage = await actors.newPage();
      await ownerPage.goto(origin + "/workspace/invoices");
      const accessTrigger = ownerPage.getByRole("button", { name: "Client finance access" });
      await accessTrigger.click();
      const drawer = ownerPage.getByRole("dialog", { name: "Client finance access" });
      await drawer.getByRole("searchbox", { name: "Find a client profile" }).fill("finance@example.test");
      await drawer.getByText("Taylor Finance", { exact: true }).waitFor();
      await ownerPage.screenshot({ path: join(evidence, "v635-finance-access-drawer-1440.png"), animations: "disabled" });
      await drawer.getByRole("button", { name: "Grant tenant finance access" }).click();
      await drawer.getByRole("button", { name: "Confirm change" }).click();
      await drawer.getByText("Tenant-wide invoice access granted.").waitFor();
      await ownerPage.keyboard.press("Escape");
      await drawer.waitFor({ state: "hidden" });
      assert.equal(await accessTrigger.evaluate(node => node === document.activeElement), true);
      await ownerPage.setViewportSize({ width: 390, height: 844 });
      await ownerPage.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
      await accessTrigger.click();
      await drawer.getByRole("searchbox", { name: "Find a client profile" }).waitFor();
      assert.match(await drawer.evaluate(node => getComputedStyle(node).transitionDuration), /0.2s/);
      const mobileDrawer = await drawer.evaluate(async node => {
        if (!(node instanceof HTMLDialogElement)) throw new Error("Finance access drawer is not a dialog");
        await Promise.allSettled(node.getAnimations().map(animation => animation.finished));
        const bounds = node.getBoundingClientRect();
        return { viewport: innerWidth, layout: node.offsetWidth, left: bounds.left, right: bounds.right };
      });
      assert.equal(mobileDrawer.viewport, 390);
      assert.ok(mobileDrawer.layout <= mobileDrawer.viewport && mobileDrawer.left >= -0.5 && mobileDrawer.right <= mobileDrawer.viewport + 0.5,
        JSON.stringify(mobileDrawer));
      await ownerPage.screenshot({ path: join(evidence, "v635-finance-access-drawer-390-dark.png"), animations: "disabled" });
      await drawer.getByRole("button", { name: "Close finance access" }).click();
      await drawer.waitFor({ state: "hidden" });
      await ownerPage.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
      await ownerPage.setViewportSize({ width: 1440, height: 1180 });
      await ownerPage.evaluate(() => window.scrollTo(0, 0));
      const staffFrame = await ownerPage.screenshot({ path: join(evidence, "v635-morris-invoices-1440.png"), animations: "disabled" });
      await ownerPage.getByRole("link", { name: "Preview client invoices" }).click();
      await ownerPage.getByText("17 matching invoices · 17 total").waitFor();
      await ownerPage.getByText("All verified customer invoices · Morris only").waitFor();
      assert.equal(await ownerPage.getByRole("button", { name: "Client finance access" }).count(), 0);
      const chooser = ownerPage.getByLabel("Finance preview", { exact: true });
      await chooser.selectOption(key("limited"));
      await ownerPage.getByText("2 matching invoices · 2 total").waitFor();
      await ownerPage.getByText("Client profile preview · Morris only").waitFor();
      await chooser.selectOption("");
      await ownerPage.getByText("17 matching invoices · 17 total").waitFor();
      await ownerPage.screenshot({ path: join(evidence, "v635-full-finance-preview-1440.png"), animations: "disabled" });
      const clientProof = await browser.newContext({ viewport: { width: 1440, height: 1180 }, reducedMotion: "reduce" });
      await clientProof.addInitScript(() => { Reflect.set(window, "__role", "finance"); });
      const proofPage = await clientProof.newPage();
      await proofPage.goto(origin + "/clients/zagime/invoices");
      await proofPage.getByText("17 matching invoices · 17 total").waitFor();
      assert.equal(await proofPage.getByRole("button", { name: "View invoice" }).count(), 0);
      const clientFrame = await proofPage.screenshot({ path: join(evidence, "v635-client-invoices-1440.png"), animations: "disabled" });
      const comparison = await clientProof.newPage();
      await comparison.setViewportSize({ width: 2160, height: 920 });
      await comparison.setContent('<body style="margin:0;background:#0e1f32;display:flex;color:white;font:18px system-ui">' +
        [["Morris invoices", staffFrame], ["Zagimē invoices", clientFrame]].map(([label, data]) =>
          '<section><header style="padding:6px 16px">' + label + '</header><img style="display:block;width:1080px" src="data:image/png;base64,' +
          (data as Buffer).toString("base64") + '"></section>').join("") + '</body>');
      await comparison.screenshot({ path: join(evidence, "v635-morris-and-zagime-side-by-side.png"), animations: "disabled" });
      await clientProof.close();
      await actors.close();
      assert.deepEqual((await mirrorRef.get()).get("approvals"), {});
      assert.equal((await call("owner", "/finance-access", financeGrant)).status, 409);
      const finance = await (await call("finance")).json();
      assert.deepEqual(allFigures(finance), allFigures(reconciled));
      assert.ok(finance.invoices.some((row: { number: string; classification: string }) => row.number === "1031" && row.classification === "direct"));
      assert.ok(finance.invoices.some((row: { number: string; classification: string }) => row.number === "6003" && row.classification === "verification"));
      assert.doesNotMatch(JSON.stringify(finance), /PRIVATE-FINANCE-PROJECT|finance-private|QBO-PRIVATE-NOTE|7000/);
      for (const mode of ["published", "draft"]) {
        assert.deepEqual((await (await call("owner", "?preview=" + mode + "&scope=" + key("finance"))).json()).invoices, finance.invoices);
        const full = await (await call("staff", "?preview=" + mode)).json();
        assert.deepEqual(allFigures(full), allFigures(reconciled));
        assert.doesNotMatch(JSON.stringify(full), /PRIVATE-FINANCE-PROJECT|finance-private|QBO-PRIVATE-NOTE|customerId|configured/);
        assert.equal((await call("finance", "?preview=" + mode)).status, 403);
      }
      assert.deepEqual((await (await call("unpublished")).json()).invoices.map((row: { number: string }) => row.number), ["6002"]);
      const membership = root.collection("memberships").doc(key("unpublished"));
      await membership.update({ enabled: false });
      assert.equal((await call("unpublished")).status, 403);
      assert.equal((await call("staff", "?preview=published&scope=" + key("unpublished"))).status, 403);
      assert.equal((await call("unknown")).status, 403);
      for (const role of ["disabled-client", "revoked-client"]) assert.equal((await call(role)).status, 401);
      await setPublished(true);
      const completePortfolio = fixtureRows;
      const conflict = { ...unresolved[0], Line: [{ Description: "Unrelated customer",
        SalesItemLineDetail: { CustomerRef: { value: "900" } } }] };
      native.push({ id: "7001", name: "Outside customer project", status: "OPEN", account: { id: "123" }, customer: { id: "900" } });
      fixtureRows = completePortfolio.map(row => row.Id === conflict.Id ? conflict : row);
      assert.equal((await scheduled()).status, 200);
      assert.equal((await (await call("staff")).json()).invoices.length, 17);
      for (const [role, query] of [["finance", ""], ["staff", "?preview=published"]]) {
        const safe = await (await call(role, query)).json();
        assert.equal(safe.invoices.length, 15);
        assert.ok(!safe.invoices.some((row: { number: string }) => row.number === "5000" || row.number === "5001"));
      }
      native.pop();
      // A previously excluded reference stays fenced after it disappears from metadata.
      assert.equal((await scheduled()).status, 200);
      assert.equal((await (await call("finance")).json()).invoices.length, 15);
      native.push({ id: "7001", name: "Verified customer project", status: "OPEN", account: { id: "123" }, customer: { id: "600" } });
      fixtureRows = completePortfolio;
      assert.equal((await scheduled()).status, 200);
      assert.deepEqual(allFigures(await (await call("finance")).json()), allFigures(reconciled));
      assert.deepEqual((await (await call("empty")).json()).invoices, []);
      assert.deepEqual(new Set(queriedCustomers), new Set(["600", "601", "602", "604", "605"]));
      await page.getByLabel("Invoice 1024", { exact: true }).waitFor();
      assert.equal(await page.getByRole("navigation", { name: "Morris workspace sections" }).getByRole("button", { name: "Invoices" }).getAttribute("aria-description"), "4 outstanding");
      await page.evaluate(() => window.scrollTo(0, 0));
      assert.equal(await page.locator(".mi-finance-ring strong").textContent(), "72%");
      await page.screenshot({ path: join(evidence, "staff-1440-light.png"), fullPage: true, animations: "disabled" });
      const aligned = await page.evaluate(() => {
        const sidebar = document.querySelector(".mi-workspace-sidebar")!.getBoundingClientRect();
        const content = document.querySelector(".mi-workspace-body")!.getBoundingClientRect();
        return Math.abs(sidebar.top - content.top) <= 2;
      });
      assert.equal(aligned, true, "workspace sidebar and content start together");
      await page.getByRole("button", { name: "Collapse navigation" }).click();
      assert.equal(await page.locator('.mi-workspace-sidebar button[aria-label="Invoices"] .mi-nav-notice').isVisible(), true);
      await page.getByRole("button", { name: "Expand navigation" }).click();
      for (const [width, height] of [[768, 1024], [390, 844]]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(() => window.scrollTo(0, 0));
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await page.screenshot({ path: join(evidence, "staff-" + width + "-light.png"), fullPage: true, animations: "disabled" });
      }
      await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
      for (const [width, height] of [[1440, 900], [768, 1024], [390, 844]]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(() => window.scrollTo(0, 0));
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.screenshot({ path: join(evidence, "staff-" + width + "-dark.png"), fullPage: true, animations: "disabled" });
      }
      await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
      await page.setViewportSize({ width: 1440, height: 900 });
      assert.equal((await (await call("client")).json()).invoices.length, 4);
      assert.equal((await call("owner", "/callback", { realm: "123", state, code: "synthetic-code" })).status, 403);
      const connection = (await root.collection("invoiceIntegration").doc("connection").get()).data()!;
      assert.equal(typeof connection.token, "string");
      assert.doesNotMatch(JSON.stringify(connection), /synthetic-refresh/);
      assert.equal((await invoicePdf("client", "1")).status, 403);
      assert.equal((await invoicePdf("expired", "1")).status, 401);
      const staffInvoice = page.getByLabel("Invoice 1024", { exact: true });
      await staffInvoice.getByRole("button", { name: "View invoice" }).click();
      const invoiceViewer = page.getByRole("dialog", { name: /Invoice 1024/ });
      const reviewedPdf = invoiceViewer.getByRole("button", { name: "Mark original PDF reviewed" });
      await reviewedPdf.waitFor();
      await invoiceViewer.getByRole("img", { name: "Invoice page 1 of 1" }).waitFor();
      await invoiceViewer.getByRole("button", { name: "Zoom in" }).click();
      await invoiceViewer.getByText("125%").waitFor();
      await invoiceViewer.getByRole("button", { name: "Full-screen preview" }).click();
      assert.ok((await invoiceViewer.boundingBox())!.width >= 1300);
      await page.screenshot({ path: join(evidence, "qbo-original-pdf-1440.png"), animations: "disabled" });
      await reviewedPdf.click();
      await staffInvoice.getByRole("button", { name: "Share reviewed PDF" }).click();
      await staffInvoice.getByRole("button", { name: "Withdraw PDF access" }).waitFor();
      const limited = (await (await call("limited")).json()).invoices;
      assert.deepEqual(limited.map((row: { number: string }) => row.number).sort(), ["1018", "1030"]);
      const client = await browser.newContext({ viewport: { width: 768, height: 1024 }, reducedMotion: "reduce" });
      await client.addInitScript(() => { Reflect.set(window, "__role", "client"); });
      const portal = await client.newPage();
      await portal.goto(origin + "/clients/zagime/invoices");
      const partial = portal.getByLabel("Invoice 1024", { exact: true });
      await partial.getByText("Outstanding", { exact: true }).waitFor();
      await partial.locator("summary").press("Enter");
      await partial.getByText(/Due .*27.*2026/).waitFor();
      await partial.getByRole("button", { name: "View invoice" }).click();
      await portal.getByRole("dialog").getByRole("img", { name: "Invoice page 1 of 1" }).waitFor();
      await portal.keyboard.press("Escape");
      await partial.locator("summary").click();
      await portal.setViewportSize({ width: 1440, height: 900 });
      await portal.screenshot({ path: join(evidence, "client-1440-light.png"), fullPage: true, animations: "disabled" });
      await portal.setViewportSize({ width: 768, height: 1024 });
      assert.equal(await portal.getByRole("button", { name: "Sync invoices" }).count(), 0);
      const published = await (await call("client")).json();
      assert.doesNotMatch(JSON.stringify(published), /QBO-PRIVATE-NOTE|Synthetic private customer|approval|customerId|connected|configured|token|audience|sourceProjects|setup/);
      const protectedId = published.invoices.find((r: { number: string }) => r.number === "1024").id;
      assert.notEqual(protectedId, "1");
      assert.equal((await invoicePdf("limited", protectedId)).status, 403);
      assert.equal((await invoicePdf("client", protectedId, "view", "unrelated-tenant")).status, 403);
      const approvedPdf = await invoicePdf("client", protectedId, "download");
      assert.equal(approvedPdf.status, 200);
      assert.equal(approvedPdf.headers.get("cache-control"), "private, no-store");
      assert.match(approvedPdf.headers.get("content-disposition")!, /^attachment/);
      assert.deepEqual(Buffer.from(await approvedPdf.arrayBuffer()), pdfFixture());
      assert.equal(approvedPdf.headers.get("x-invoice-pdf-review"), null);
      assert.equal((await invoicePdf("client", protectedId, "print")).status, 200);
      const initialRequests = pdfRequests;
      pdfMoved = true;
      assert.equal((await invoicePdf("client", protectedId)).status, 409);
      pdfMoved = false; pdfChanged = true;
      assert.equal((await invoicePdf("client", protectedId)).status, 409);
      pdfChanged = false;
      assert.equal(pdfRequests, initialRequests);
      const verified = reconciled.invoices.find((row: { id: string }) => row.id === "1");
      const review = (await invoicePdf("staff", "1")).headers.get("x-invoice-pdf-review");
      assert.ok(review);
      assert.equal((await call("staff", "/approval", { id: "1", revision: verified.approval.revision, approved: false })).status, 200);
      assert.equal((await invoicePdf("client", protectedId)).status, 403);
      assert.equal((await (await call("client")).json()).invoices.length, 4);
      assert.equal((await call("staff", "/approval", { id: "1", revision: verified.approval.revision, approved: true, pdfReview: review })).status, 200);
      const financial = portal.getByRole("region", { name: "Invoice summary" });
      await financial.getByText("Paid or credited to date").waitFor();
      assert.equal(await portal.getByText("Due today", { exact: true }).count(), 0);
      await portal.getByLabel("Search invoices").fill("regular consulting");
      await portal.getByText("2 matching invoices · 4 total").waitFor();
      await portal.getByRole("button", { name: "Clear filters" }).click();
      await portal.getByLabel("Payment status").selectOption("outstanding");
      await portal.getByText("2 matching invoices · 4 total").waitFor();
      await portal.getByText("Filter by month or project").click();
      await portal.getByLabel("Project", { exact: true }).selectOption(p2);
      await portal.getByText("1 matching invoice · 4 total").waitFor();
      await portal.getByLabel("Invoice month").selectOption("2026-11");
      await portal.reload();
      await portal.getByText("1 matching invoice · 4 total").waitFor();
      await portal.screenshot({ path: join(evidence, "client-768-light.png"), fullPage: true, animations: "disabled" });
      for (const appearance of ["light", "dark"] as const) {
        await portal.emulateMedia({ colorScheme: appearance, reducedMotion: "reduce" });
        await portal.locator("[data-theme=" + appearance + "]").first().waitFor();
        for (const [width, height] of [[1440, 900], [768, 1024], [390, 844]]) {
          await portal.setViewportSize({ width, height });
          assert.ok(await portal.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          await portal.screenshot({ path: join(evidence, "client-finance-" + width + "-" + appearance + ".png"), fullPage: true, animations: "disabled" });
        }
      }
      await portal.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
      await portal.setViewportSize({ width: 768, height: 1024 });
      const detailPortal = await client.newPage();
      await detailPortal.goto(origin + "/clients/zagime/projects/" + p2);
      const projectInvoices = detailPortal.getByRole("region", { name: "Project invoices" });
      await projectInvoices.getByText("Invoice 1024", { exact: true }).waitFor();
      await projectInvoices.getByText(/listed separately from project totals/).waitFor();
      await projectInvoices.getByRole("button", { name: "View invoice" }).waitFor();
      await detailPortal.screenshot({ path: join(evidence, "client-project-invoices-768.png"), fullPage: true, animations: "disabled" });
      await detailPortal.setViewportSize({ width: 1440, height: 900 });
      await detailPortal.goto(origin + "/clients/zagime/present?month=2026-11&chapter=13");
      const financeSlide = detailPortal.getByRole("dialog", { name: "Financial pulse" });
      await financeSlide.getByRole("heading", { name: "Financial pulse", exact: true }).waitFor();
      await financeSlide.getByRole("region", { name: "Invoice summary" }).getByText(/CAD\s+7,900\.00/).waitFor();
      assert.equal(await financeSlide.getByText(/CAD\s+48,700\.00/).count(), 0, "restricted client excludes unrelated portfolio balances");
      await detailPortal.screenshot({ path: join(evidence, "client-financial-pulse-presentation-1440.png"), animations: "disabled" });
      await detailPortal.close();
      const financeContext = await browser.newContext({ viewport: { width: 2560, height: 1440 }, reducedMotion: "reduce" });
      await financeContext.addInitScript(() => { Reflect.set(window, "__role", "finance"); });
      const financePage = await financeContext.newPage();
      await financePage.goto(origin + "/clients/zagime/invoices");
      const pulse = financePage.getByRole("region", { name: "Invoice summary" });
      await pulse.getByText(/CAD\s+48,700\.00/).waitFor();
      await pulse.getByText(/CAD\s+35,000\.00/).waitFor();
      assert.equal(await pulse.locator("dd").count(), 3);
      assert.equal(await pulse.getByRole("progressbar").count(), 1);
      assert.equal(await financePage.getByRole("heading", { name: "Monthly invoice issuance" }).count(), 0);
      assert.equal(await financePage.getByText(/Needs verification|Project verification required/).count(), 0);
      await financePage.getByLabel("Payment status").selectOption("overdue");
      await financePage.getByText("1 matching invoice · 17 total").waitFor();
      await financePage.getByLabel("Invoice 6000", { exact: true }).waitFor();
      await financePage.getByRole("button", { name: "Clear filters" }).click();
      await financePage.getByLabel("Invoice 6002", { exact: true }).waitFor();
      assert.equal(await financePage.getByText("PRIVATE-FINANCE-PROJECT").count(), 0);
      // Staff retain the advanced reconciliation tools.
      await page.getByRole("heading", { name: "Monthly invoice issuance" }).waitFor();
      await page.getByRole("button", { name: /^August 2026 ·/ }).click();
      await page.getByText("4 matching invoices · 17 total").waitFor();
      await page.getByRole("button", { name: "Clear filters" }).click();
      await page.getByRole("button", { name: "Show outstanding by issuance month" }).click();
      await page.getByRole("heading", { name: "Outstanding by issuance month" }).waitFor();
      await page.getByRole("button", { name: /31–60 days/ }).click();
      await page.getByText("1 matching invoice · 17 total").waitFor();
      await page.getByRole("button", { name: "Clear filters" }).click();
      await page.getByRole("button", { name: "Show invoice issuance" }).click();
      await page.getByRole("button", { name: "Cards", exact: true }).click();
      await page.getByLabel("Payment status").selectOption("partiallyPaid");
      await page.getByText("2 matching invoices · 17 total").waitFor();
      await page.getByRole("button", { name: "Clear filters" }).click();
      await page.getByRole("button", { name: "Table", exact: true }).click();
      assert.equal(await financePage.locator(".mi-qbo-management").count(), 0);
      const status = financePage.getByRole("navigation", { name: "Client workspace" }).getByRole("button", { name: "Invoices" });
      assert.equal(await status.getAttribute("aria-description"), "2 overdue or due today");
      const matrix = async (subject: Page, workspace: string) => {
        for (const appearance of ["system", "light", "dark"] as const) {
          await subject.getByLabel("Appearance", { exact: true }).selectOption(appearance);
          const colorScheme = appearance === "system" ? "dark" : appearance;
          await subject.emulateMedia({ colorScheme, reducedMotion: "reduce" });
          await subject.locator("[data-theme=" + colorScheme + "]").first().waitFor();
          for (const [width, height] of [[1366, 768], [1440, 900], [1920, 1080], [2560, 1440], [768, 1024], [390, 844], ...workspace === "client" ? [[320, 640], [375, 820], [1024, 768], [1280, 800]] : []]) {
            await subject.setViewportSize({ width, height });
            await subject.evaluate(() => window.scrollTo(0, 0));
            const geometry = await subject.evaluate(() => {
              const [kpis, charts] = [".mi-finance-kpis", ".mi-finance-grid"].map(selector =>
                Math.max(0, ...[...document.querySelectorAll(selector)].map(node => getComputedStyle(node).gridTemplateColumns.split(" ").length)));
              const pageWidth = document.documentElement.scrollWidth;
              return { kpis, charts, overflow: pageWidth > innerWidth,
                banners: document.querySelectorAll(".mi-invoices .mi-workspace-banner").length,
                clipped: [...document.querySelectorAll(".mi-finance-amount, .mi-ledger-columns span, .mi-balance-line dd")].some(node => node.scrollWidth > node.clientWidth),
                nearRegister: document.querySelector(".mi-client-ledger") ? document.querySelectorAll(".mi-ledger-item").length === 12 :
                  document.querySelector(".mi-invoice-register")!.getBoundingClientRect().top <
                  document.querySelector(".mi-finance-history")!.getBoundingClientRect().top };
            });
            assert.equal(geometry.overflow, false, workspace + " at " + width);
            assert.equal(geometry.banners, 1);
            assert.equal(geometry.clipped, false, workspace + " amounts at " + width);
            assert.ok(geometry.kpis <= 4 && geometry.charts <= 2 && geometry.nearRegister, JSON.stringify(geometry));
            assert.ok(geometry.kpis <= (width <= 768 ? 2 : 4));
            await subject.screenshot({ path: join(evidence, "v6-" + workspace + "-" + width + "-" + appearance + ".png"), fullPage: true, animations: "disabled" });
          }
        }
      };
      await matrix(page, "morris");
      await matrix(financePage, "client");
      await page.getByLabel("Appearance", { exact: true }).selectOption("system");
      await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
      await page.setViewportSize({ width: 1440, height: 900 });

      if (baseline) {
        for (const [actor, url] of [["staff", "/workspace/invoices"], ["finance", "/clients/zagime/invoices"]]) {
          const prior = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
          try {
            await prior.addInitScript(role => { Reflect.set(window, "__role", role); }, actor);
            await prior.route("**/test.js", route => route.fulfill({ path: join(directory, "finance-baseline.js"), contentType: "text/javascript" }));
            await prior.route("**/test.css", route => route.fulfill({ path: join(directory, "finance-baseline.css"), contentType: "text/css" }));
            const before = await prior.newPage();
            await before.goto(origin + url);
            await before.getByRole("heading", { name: "Portfolio balances" }).waitFor();
            await before.screenshot({ path: join(evidence, "v635-before-" + actor + "-1440-light.png"), fullPage: true, animations: "disabled" });
          } finally { await prior.close(); }
        }
      }
      const revoke = { profile: key("finance"), expected: true, tenantFinance: false };
      const financeId = (await (await call("finance")).json()).invoices.find((row: { number: string }) => row.number === "1024").id;
      assert.equal((await invoicePdf("finance", financeId)).status, 200);
      assert.equal((await call("owner", "/finance-access", revoke)).status, 200);
      assert.deepEqual((await (await call("finance")).json()).invoices, []);
      assert.equal((await invoicePdf("finance", financeId)).status, 403);
      assert.equal((await call("owner", "/finance-access", { ...revoke, expected: false, tenantFinance: true })).status, 200);
      await financeContext.close();

      for (const [engine, type] of [["firefox", firefox], ["webkit", webkit]] as const) {
        const mobile = await type.launch();
        try {
          const context = await mobile.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce", colorScheme: "dark" });
          await context.addInitScript(() => { Reflect.set(window, "__role", "client"); });
          const phone = await context.newPage();
          await phone.goto(origin + "/clients/zagime/invoices");
          await phone.getByLabel("Invoice 1024", { exact: true }).waitFor();
          assert.equal(await phone.locator(".platform-shell").getAttribute("data-theme"), "dark");
          assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
          await phone.getByRole("button", { name: "Workspace navigation" }).click();
          const mobileNav = phone.getByRole("dialog", { name: "Workspace menu" });
          assert.equal(await mobileNav.getByRole("button", { name: "Invoices" }).getAttribute("aria-description"), "1 overdue or due today");
          await mobileNav.getByRole("button", { name: "Close menu" }).click();
          await phone.screenshot({ path: join(evidence, "client-390-dark-" + engine + ".png"), fullPage: true, animations: "disabled" });
        } finally { await mobile.close(); }
      }

      upstreamFailure = true;
      assert.equal((await scheduled()).status, 503);
      await portal.reload();
      await portal.getByText("Balances may be out of date").waitFor();
      await portal.screenshot({ path: join(evidence, "client-stale-768-light.png"), fullPage: true, animations: "disabled" });
      await page.reload();
      await page.getByText("Balances may be out of date").waitFor();
      await page.screenshot({ path: join(evidence, "staff-stale-1440-light.png"), fullPage: true, animations: "disabled" });
      upstreamFailure = false;
      fixtureRows = [{ ...fixture, Balance: 0 }, paid, next, unmapped];
      assert.equal((await scheduled()).status, 200);
      await portal.goto(origin + "/clients/zagime/invoices");
      await portal.getByLabel("Invoice 1024", { exact: true }).getByText("Paid", { exact: true }).waitFor();
      assert.equal(await portal.locator('button[aria-label="Invoices"][aria-description]').count(), 0);
      await page.goto(origin + "/clients/zagime?month=2026-11&previewScope=" + key("client"));
      const previewMode = page.getByLabel("Preview mode");
      await previewMode.waitFor();
      const period = page.locator(".reporting-period__stepper");
      const distribution = page.getByRole("region", { name: "Project Portfolio Distribution" });
      await distribution.waitFor();
      await period.waitFor();
      await page.screenshot({ path: join(evidence, "staff-published-preview-1440-light.png"), fullPage: true, animations: "disabled" });
      const [stepperBox, previewBox] = await Promise.all([period.boundingBox(), previewMode.boundingBox()]);
      assert.ok(stepperBox && previewBox && Math.abs((stepperBox.y + stepperBox.height / 2) - (previewBox.y + previewBox.height / 2)) <= 2,
        "preview picker and reporting stepper share a center line");
      const [options, sortBox] = await Promise.all([
        distribution.getByRole("button", { name: "Departments" }).boundingBox(), distribution.getByLabel("Sort groups").boundingBox(),
      ]);
      assert.ok(options && sortBox && Math.abs((options.y + options.height / 2) - (sortBox.y + sortBox.height / 2)) <= 2,
        "portfolio grouping and sort controls share a center line");
      const signal = page.getByRole("button", { name: "Explain Blocked or at risk" });
      await signal.focus();
      const tooltip = page.getByRole("tooltip").filter({ hasText: /Counts approved projects with an active blocker/ });
      await tooltip.waitFor();
      const [popupBox, cardBox] = await Promise.all([tooltip.boundingBox(), signal.locator("..").boundingBox()]);
      assert.ok(popupBox && cardBox && (popupBox.y >= cardBox.y + cardBox.height || popupBox.y + popupBox.height <= cardBox.y),
        "help tooltip keeps the entire KPI card readable");
      await page.screenshot({ path: join(evidence, "staff-published-preview-1440-light.png"), fullPage: true, animations: "disabled" });
      await page.keyboard.press("Escape");
      const empty = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await empty.addInitScript(() => { Reflect.set(window, "__role", "empty"); });
      const noProjects = await empty.newPage();
      await noProjects.goto(origin + "/clients/zagime");
      await noProjects.getByText("No approved delivery projects yet").waitFor();
      assert.equal(await noProjects.getByRole("region", { name: "Project Portfolio Distribution" }).count(), 0);
      await noProjects.screenshot({ path: join(evidence, "client-empty-leadership-390.png"), fullPage: true, animations: "disabled" });
      await noProjects.goto(origin + "/clients/zagime/invoices");
      await noProjects.getByText("No invoices in your finance scope").waitFor();
      assert.equal(await noProjects.locator(".mi-balance-pulse").count(), 0);
      await noProjects.screenshot({ path: join(evidence, "client-empty-invoices-390.png"), fullPage: true, animations: "disabled" });
    } finally { await browser.close(); }

    const before = (await (await call("owner")).json()).invoices.find((row: { number: string }) => row.number === "1024");
    fixtureRows = [{ ...fixture, Balance: 0 }, paid, next];
    let unblock!: () => void;
    queryBarrier = new Promise<void>(resolve => { unblock = resolve; });
    const fetching = new Promise<void>(resolve => { reportQuery = resolve; });
    const scheduledSync = scheduled();
    await fetching;
    try {
      assert.equal((await call("owner", "/sync", {})).status, 409);
      assert.equal((await scheduled()).status, 409);
      assert.equal((await invoicePdf("staff", "1")).status, 409);
    } finally { unblock(); }
    assert.equal((await scheduledSync).status, 200);
    queryBarrier = undefined;
    reportQuery = undefined;
    assert.equal((await (await call("client")).json()).invoices.find((row: { number: string }) => row.number === "1024").balance, 0);
    upstreamFailure = true;
    assert.equal((await call("owner", "/sync", {})).status, 503);
    const stale = await (await call("client")).json();
    assert.equal(stale.invoices.length, 3, "failed refresh retains the last scoped mirror");
    assert.equal(stale.freshness, "stale");
    assert.equal(typeof stale.syncedAt, "string");
    upstreamFailure = false;
    fixtureRows = [{ ...fixture, TotalAmt: 6000 }, paid, next];
    assert.equal((await call("owner", "/sync", {})).status, 200);
    assert.equal((await call("owner", "/approval", { id: "1", approved: true, revision: before.approval.revision, pdfReview: "expired" })).status, 409);
    assert.equal((await (await call("client")).json()).invoices.length, 3);
    assert.equal((await (await call("client")).json()).freshness, "current");
    const reauthorization = await call("owner", "/connect", {});
    const reconnectState = new URL((await reauthorization.json()).url).searchParams.get("state")!;
    assert.equal((await call("owner", "/callback", { realm: "124", state: reconnectState, code: "synthetic-code" })).status, 403);
    assert.equal((await call("owner", "/callback", { realm: "123", state: reconnectState, code: "synthetic-code" })).status, 200);
    assert.equal((await (await call("client")).json()).invoices.length, 3);
    for (const id of ["ambiguous-a", "ambiguous-b"]) {
      const template = (await root.collection("projects").doc(p1).get()).data()!;
      await root.collection("projects").doc(id).set({ ...template, id, name: id, workOrderReference: "WO1411", published: false });
    }
    customers[1].DisplayName = "WO1267 — Renamed consulting";
    customers.push({ Id: "603", DisplayName: "WO1411 — Newly discovered", Job: true, ParentRef: { value: "602" }, Active: true });
    fixtureRows.push({ ...next, Id: "5", DocNumber: "1100", CustomerRef: { value: "603", name: "New scoped project" }, ProjectRef: undefined });
    assert.equal((await scheduled()).status, 200);
    const updated = await (await call("owner")).json();
    assert.ok(updated.setup.projects.some((row: { key: string; linked: string; name: string }) => row.key === "job:601" && row.linked === p2 && /Renamed/.test(row.name)));
    const newlyDiscovered = updated.setup.projects.find((row: { key: string }) => row.key === "job:603");
    assert.equal(newlyDiscovered.newlyDiscovered, true);
    assert.equal(newlyDiscovered.linked, undefined);
    assert.deepEqual(newlyDiscovered.suggestions, ["ambiguous-a", "ambiguous-b"]);
    assert.equal(updated.invoices.find((row: { number: string }) => row.number === "1100").approval.pdfApproved, false);
    assert.equal((await (await call("client")).json()).invoices.length, 3);
    assert.equal((await (await call("finance")).json()).invoices.length, 4);
    // A verified mover disappears even if the subsequent financial query fails.
    native[0].customer.id = "900";
    customers[1].ParentRef!.value = "900";
    upstreamFailure = true;
    assert.equal((await scheduled()).status, 503);
    assert.deepEqual((await (await call("client")).json()).invoices, []);
    upstreamFailure = false;
    native[0].customer.id = "600";
    fixtureRows = [{ ...next, TotalAmt: 0, Balance: 0, PrivateNote: "Voided — fixture" }];
    assert.equal((await scheduled()).status, 200);
    const verifiedEmpty = await (await call("owner")).json();
    assert.deepEqual(verifiedEmpty.invoices, [], "successful full mirror removes deleted and voided rows");
    assert.equal(verifiedEmpty.freshness, "current", "a verified empty mirror is distinct from invalidation");
    // A replacement must clear an actual approved snapshot, even when the
    // new scope later presents an invoice with the same provider ID.
    fixtureRows = [unmapped];
    assert.equal((await scheduled()).status, 200);
    const previous = await (await call("owner")).json();
    const invoice = previous.invoices.find((row: { id: string }) => row.id === "4");
    const directReview = (await invoicePdf("staff", "4")).headers.get("x-invoice-pdf-review");
    assert.ok(directReview);
    assert.equal((await call("staff", "/approval", { id: "4", approved: true, revision: invoice.approval.revision, pdfReview: directReview })).status, 200);
    assert.equal((await (await call("finance")).json()).invoices.length, 1);
    const binding = previous.setup.binding;
    const startReplacement = () => call("owner", "/discovery", { action: "bind", realm: "123", rootId: "900", bindingId: binding });
    const cancelled = await startReplacement();
    assert.equal(cancelled.status, 200);
    assert.equal((await call("owner", "/discovery", { action: "cancel-discovery", realm: "123", bindingId: binding,
      discoveryId: (await cancelled.json()).discovery.id })).status, 200);
    assert.equal((await (await call("finance")).json()).invoices.length, 1, "cancelling a replacement preserves the scoped snapshot");
    const change = await startReplacement();
    assert.equal(change.status, 200);
    const discoveryId = (await change.json()).discovery.id;
    assert.equal((await (await call("owner")).json()).setup.root.id, "600");
    assert.equal((await call("client", "/discovery", { action: "discover", realm: "123", bindingId: binding, discoveryId })).status, 403);
    for (let step = 0; step < 2; step++)
      assert.equal((await call("owner", "/discovery", { action: "discover", realm: "123", bindingId: binding, discoveryId })).status, 200);
    assert.deepEqual((await mirrorRef.get()).data(), { invalidated: true });
    for (const role of ["owner", "client"]) {
      const view = await (await call(role)).json();
      assert.deepEqual(view.invoices, []);
      assert.equal(view.freshness, "unavailable");
      assert.equal(view.syncedAt, undefined);
      if (role === "owner") {
        assert.equal(view.setup.root.id, "900");
        assert.equal(view.readyToSync, true);
        assert.equal(view.connected, true);
      }
    }
    fixtureRows = [{ ...unmapped, CustomerRef: { value: "900", name: "New customer" } }];
    upstreamFailure = true;
    assert.equal((await call("staff", "/sync", {})).status, 503);
    assert.deepEqual((await mirrorRef.get()).data(), { invalidated: true });
    assert.equal((await (await call("client")).json()).freshness, "unavailable");
    upstreamFailure = false;
    assert.equal((await call("staff", "/sync", {})).status, 200);
    assert.deepEqual((await mirrorRef.get()).get("approvals"), {});
    assert.equal((await (await call("owner")).json()).invoices[0].approval.pdfApproved, false);
    assert.deepEqual((await (await call("client")).json()).invoices, []);
    assert.equal((await (await call("finance")).json()).invoices.length, 1);
    assert.equal((await call("staff", "/disconnect", {})).status, 400);
    assert.equal((await call("client", "/disconnect", { confirm: true })).status, 403);
    assert.equal((await call("staff", "/disconnect", { confirm: true })).status, 200);
    const audit = (await root.collection("invoiceAudit").get()).docs.map(doc => doc.data());
    for (const action of ["qbo-authorization-started", "qbo-invoices-connected", "qbo-company-confirmed", "qbo-customer-searched",
      "qbo-customer-bound", "qbo-project-linked", "qbo-invoices-synced", "qbo-invoice-pdf-view", "qbo-pdf-access-granted", "qbo-pdf-access-revoked", "qbo-invoices-disconnected"]) {
      assert.ok(audit.some(item => item.actor === "staff" && item.action === action), action);
    }
    assert.equal(disconnected, true);
    assert.deepEqual((await mirrorRef.get()).data(), { invalidated: true });
    assert.deepEqual((await connectionRef.get()).data(), { busy: null });
    assert.equal((await (await call("staff")).json()).connected, false);
    assert.equal((await (await call("client")).json()).freshness, "unavailable");
    const reconnect = await call("owner", "/connect", {});
    const newState = new URL((await reconnect.json()).url).searchParams.get("state");
    assert.equal((await call("owner", "/callback", { realm: "123", state: newState, code: "synthetic-code" })).status, 200);
    const reconnected = await (await call("owner")).json();
    assert.equal(reconnected.connected, true);
    assert.equal(reconnected.setup.confirmed, false);
    assert.equal(reconnected.setup.root, undefined);
    assert.equal(reconnected.freshness, "unavailable");
    revokeFailure = true;
    const localDisconnect = await call("staff", "/disconnect", { confirm: true });
    assert.equal(localDisconnect.status, 200);
    assert.equal((await localDisconnect.json()).revoked, false);
    assert.deepEqual((await connectionRef.get()).data(), { busy: null });
    assert.deepEqual((await mirrorRef.get()).data(), { invalidated: true });
    assert.deepEqual(restricted.denied, [], "the complete application lifecycle must never attempt a forbidden RPC");
    assert.deepEqual((await timeSentinel.get()).data(), { untouched: true });
  } finally {
    await new Promise<void>(done => server.close(() => done()));
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  }
});
