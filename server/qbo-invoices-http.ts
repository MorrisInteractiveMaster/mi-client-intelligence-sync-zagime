import type { IncomingMessage } from "node:http";
import type { ProjectBackend } from "./project-workspace";
import type { QboInvoices } from "./qbo-invoices";

export async function invoiceRequest(service: QboInvoices, backend: ProjectBackend, req: IncomingMessage, readBody: () => Promise<Record<string, unknown>>, signal: AbortSignal) {
  const url = new URL(req.url!, "http://localhost");
  const pdf = /^\/api\/v2\/tenants\/([-a-zA-Z0-9_]{1,128})\/invoices\/([a-f0-9]{1,64})\/pdf$/.exec(url.pathname);
  if (pdf) {
    if (req.method !== "GET") return { status: 405, body: { error: "method_not_allowed" } };
    const intents = url.searchParams.getAll("intent");
    const intent = intents[0] ?? "view";
    if (intents.length > 1 || [...url.searchParams.keys()].some(key => key !== "intent") ||
        (intent !== "view" && intent !== "download" && intent !== "print")) throw Error("Invalid PDF request");
    const who = await backend.identity(req.headers.authorization ?? "");
    const document = await service.pdf(pdf[1], who, pdf[2], intent, signal);
    return { status: 200, pdf: document.bytes, proof: document.proof, attachment: intent === "download" };
  }
  const match = /^\/api\/v2\/tenants\/([-a-zA-Z0-9_]{1,128})\/invoices(?:\/(connect|callback|sync|disconnect|approval|discovery|finance-access))?$/.exec(url.pathname);
  if (!match) return;
  const [, tenant, action] = match;
  const who = await backend.identity(req.headers.authorization ?? "");
  if (action === "finance-access" && req.method === "GET" && !url.search)
    return { status: 200, body: await service.financeProfiles(tenant, who) };
  if (!action && req.method === "GET") {
    const preview = url.searchParams.get("preview");
    const scope = url.searchParams.get("scope") ?? undefined;
    if (preview !== null && preview !== "published" && preview !== "draft" || scope && (!preview || !/^[-a-zA-Z0-9_]{1,128}$/.test(scope)) ||
      [...url.searchParams.keys()].some(k => !["preview", "scope"].includes(k) || url.searchParams.getAll(k).length !== 1))
      throw Error("Invalid invoice view");
    return { status: 200, body: await service.read(tenant, who, { preview: preview !== null, scope }) };
  }
  if (req.method !== "POST" || !action || url.search) return { status: 405, body: { error: "method_not_allowed" } };
  const input = await readBody();
  const fields = action === "callback" ? ["state", "realm", "code"] : action === "approval" ? ["id", "revision", "approved", "pdfReview"] :
    action === "discovery" ? ["action", "realm", "rootId", "term", "page", "bindingId", "source", "projectId", "discoveryId", "searchCursor", "exhaustive"] :
    action === "disconnect" ? ["confirm"] : action === "finance-access" ? ["profile", "tenantFinance", "expected"] : [];
  if (Object.keys(input).some(key => !fields.includes(key))) throw Error("Invalid invoice request");
  if (action === "disconnect" && input.confirm !== true) throw Error("Invalid invoice disconnect confirmation");
  const body = action === "finance-access" ? await service.changeFinanceAccess(tenant, who, input) : action === "discovery" ? await service.discovery(tenant, who, input) : action === "approval" ? await service.approve(tenant, who, input) : action === "callback" ? await service.callback(tenant, who, input) :
    action === "connect" ? await service.connect(tenant, who) : action === "sync" ? await service.sync(tenant, who) : await service.disconnect(tenant, who);
  return { status: 200, body };
}
