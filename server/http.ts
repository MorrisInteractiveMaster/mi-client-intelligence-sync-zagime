import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { ReportingBackend } from "./backend";
import { requestIdentity } from "./request-identity";
import { serveFrontend } from "./static-frontend";
import { projectRequest } from "./project-http";
import { QboInvoices } from "./qbo-invoices";
import { QboDiscoveryError } from "./qbo-diagnostics";
import { invoiceRequest } from "./qbo-invoices-http";
import { invoiceSchedulePath } from "./qbo-invoice-scheduler";
import type { ProjectBackend } from "./project-workspace";
import type { TimeSync } from "./time-sync";
const MAX_BYTES = 16384;
export class RequestLimit {
  private entries = new Map<string, { count: number; until: number }>();
  constructor(
    private readonly maximum = 60,
    private readonly now = () => Date.now(),
  ) {}
  accept(ip: string) {
    const now = this.now();
    for (const [k, v] of this.entries)
      if (v.until <= now) this.entries.delete(k);
    let v = this.entries.get(ip);
    if (!v) {
      if (this.entries.size >= 10000) return false;
      v = { count: 0, until: now + 60000 };
      this.entries.set(ip, v);
    }
    return ++v.count <= this.maximum;
  }
}
function send(res: ServerResponse, status: number, body: unknown) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'",
  });
  res.end(JSON.stringify(body));
}
async function body(req: IncomingMessage) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json")
    throw Error("Invalid content type");
  if (Number(req.headers["content-length"] ?? 0) > MAX_BYTES)
    throw Error("Payload too large");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BYTES) throw Error("Payload too large");
    chunks.push(chunk);
  }
  try {
    const b = JSON.parse(Buffer.concat(chunks).toString());
    if (
      !b ||
      typeof b !== "object" ||
      Array.isArray(b) ||
      Object.keys(b).some((k) =>
        ["__proto__", "prototype", "constructor"].includes(k),
      )
    )
      throw Error();
    return b;
  } catch {
    throw Error("Invalid JSON");
  }
}
const only = (value: Record<string, unknown>, keys: string[]) => {
  if (Object.keys(value).some((k) => !keys.includes(k)))
    throw Error("Invalid payload fields");
};
export function apiServer(
  backend: ReportingBackend,
  options: { allowedOrigin?: string; limit?: RequestLimit; frontend?: string; previewOnly?: boolean; projects?: ProjectBackend; time?: TimeSync; invoices?: QboInvoices; authorizeInvoiceSchedule?: (authorization: string) => Promise<string> } = {},
) {
  const limit = options.limit ?? new RequestLimit();
  const invoices = options.invoices ?? (options.projects && new QboInvoices(options.projects.store));
  return createServer((req, res) => requestIdentity.run({}, async () => {
    try {
      if (
        req.headers.origin === options.allowedOrigin &&
        options.allowedOrigin
      ) {
        res.setHeader("access-control-allow-origin", options.allowedOrigin);
        res.setHeader("vary", "Origin");
      }
      // Public GET/HEAD assets must work with the browser's module/font Origin
      // header even while the protected API is inactive or has no allowed origin.
      if (options.frontend && await serveFrontend(req, res, options.frontend)) return;
      if (req.headers.origin && req.headers.origin !== options.allowedOrigin)
        return send(res, 403, { error: "forbidden" });
      // Static assets cannot consume the protected API's budget.
      if (!limit.accept(req.socket.remoteAddress ?? "unknown"))
        return send(res, 429, { error: "rate_limited" });
      if (
        (req.url === "/healthz" || req.url === "/health") &&
        req.method === "GET"
      )
        return send(res, 200, { status: options.previewOnly ? "inactive-preview" : "ready" });
      if (req.method === "OPTIONS") {
        res.setHeader("access-control-allow-methods", "GET,POST,PATCH");
        res.setHeader(
          "access-control-allow-headers",
          "Authorization,Content-Type,Idempotency-Key,X-Morris-Microsoft-Identity,X-Morris-Microsoft-Access",
        );
        return send(res, 204, null);
      }
      const authorization = req.headers.authorization ?? "";
      if (options.previewOnly) return send(res, 503, { error: "staging_not_activated" });
      if (req.url?.split("?")[0] === invoiceSchedulePath) {
        if (!invoices || !options.authorizeInvoiceSchedule) return send(res, 404, { error: "not_found" });
        if (req.method !== "POST" || req.url !== invoiceSchedulePath || req.headers["transfer-encoding"] ||
            Number(req.headers["content-length"] ?? 0) !== 0) return send(res, 400, { error: "invalid_request" });
        const actor = await options.authorizeInvoiceSchedule(authorization);
        await invoices.syncScheduled(actor);
        return send(res, 200, { status: "ok" });
      }
      const idToken = req.headers["x-morris-microsoft-identity"];
      const accessToken = req.headers["x-morris-microsoft-access"];
      if (idToken !== undefined || accessToken !== undefined) {
        if (typeof idToken !== "string" || typeof accessToken !== "string" || idToken.length > 16000 || accessToken.length > 16000)
          throw Error("Unauthenticated");
        requestIdentity.getStore()!.proof = { idToken, accessToken };
      }
      if (!/^Bearer [^\s]{1,8192}$/.test(authorization))
        return send(res, 401, { error: "unauthenticated" });
      if ((req.url?.length ?? 0) > 2048) throw Error("Invalid URL");
      if (options.projects) {
        const disconnected = new AbortController();
        const cancel = () => disconnected.abort();
        res.once("close", cancel);
        try {
          const result = (invoices && await invoiceRequest(invoices, options.projects, req, () => body(req), disconnected.signal)) ??
            await projectRequest(options.projects, req, () => body(req), options.time, disconnected.signal);
          if (res.destroyed) return;
          if ("pdf" in result && Buffer.isBuffer(result.pdf)) {
            res.writeHead(200, {
              "content-type": "application/pdf",
              "content-length": result.pdf.length,
              "content-disposition": (result.attachment ? "attachment" : "inline") + '; filename="quickbooks-invoice.pdf"',
              "cache-control": "private, no-store",
              "content-security-policy": "default-src 'none'; frame-ancestors 'none'; sandbox",
              "x-content-type-options": "nosniff",
              ...(result.proof && { "x-invoice-pdf-review": result.proof }),
            });
            res.end(result.pdf);
            return;
          }
          return send(res, result.status, result.body);
          return;
        } finally {
          res.off("close", cancel);
        }
      }
      const url = new URL(req.url!, "http://local");
      const staff =
        /^\/api\/tenants\/([-a-zA-Z0-9_]{1,128})\/(workspace|sources|audits)(?:\/([-a-zA-Z0-9_]{1,128})\/(history))?$/.exec(
          url.pathname,
        );
      const pageQuery = () => {
        if (
          [...url.searchParams.keys()].some(
            (k) => !["month", "limit", "cursor", "agreementId"].includes(k),
          ) ||
          [...url.searchParams.keys()].some(
            (k) => url.searchParams.getAll(k).length !== 1,
          )
        )
          throw Error("Invalid query");
        return {
          month: url.searchParams.get("month") ?? "",
          limit: Number(url.searchParams.get("limit") ?? 20),
          ...(url.searchParams.has("cursor")
            ? { cursor: url.searchParams.get("cursor")! }
            : {}),
          ...(url.searchParams.has("agreementId")
            ? { agreementId: url.searchParams.get("agreementId")! }
            : {}),
        };
      };
      if (staff && req.method === "GET") {
        const [, t, r, sourceId] = staff;
        if (r === "workspace" && !sourceId) {
          if (url.search) throw Error("Invalid query");
          return send(res, 200, await backend.workspace(authorization, t));
        }
        if (r === "sources" || r === "audits")
          return send(
            res,
            200,
            await backend.staffPage(
              authorization,
              t,
              sourceId ? "history" : r as "sources" | "audits",
              { ...pageQuery(), ...(sourceId ? { sourceId } : {}) },
            ),
          );
      }
      const match =
        /^\/api\/tenants\/([-a-zA-Z0-9_]{1,128})\/(report|projects|allocations)(?:\/([-a-zA-Z0-9_]{1,128}))?(?:\/(publication))?$/.exec(
          url.pathname,
        );
      if (!match) return send(res, 404, { error: "not_found" });
      const [, tenant, resource, id, publication] = match;
      if (req.method === "GET" && resource === "projects" && !id)
        return send(
          res,
          200,
          await backend.staffPage(
            authorization,
            tenant,
            "projects",
            pageQuery(),
          ),
        );
      if (req.method === "GET" && resource === "report" && !id) {
        if (
          [...url.searchParams.keys()].some(
            (k) => !["month", "agreementId"].includes(k),
          )
        )
          throw Error("Invalid query");
        return send(
          res,
          200,
          await backend.readPublished(authorization, tenant, {
            month: url.searchParams.get("month") ?? "",
            ...(url.searchParams.has("agreementId")
              ? { agreementId: url.searchParams.get("agreementId")! }
              : {}),
          }),
        );
      }
      if (
        req.method === "PATCH" &&
        resource === "allocations" &&
        id &&
        !publication
      ) {
        const b = await body(req);
        only(b, ["expectedRevision", "portions"]);
        if (!Number.isSafeInteger(b.expectedRevision) || b.expectedRevision < 1)
          throw Error("Invalid revision");
        return send(
          res,
          200,
          await backend.allocateTime(
            authorization,
            tenant,
            id,
            b.expectedRevision,
            b.portions,
          ),
        );
      }
      if (req.method === "POST" && resource === "projects" && !id) {
        const b = await body(req);
        only(b, ["agreementId", "departmentId", "name", "plan"]);
        if (
          typeof b.name !== "string" ||
          b.name.length > 200 ||
          typeof b.agreementId !== "string" ||
          typeof b.departmentId !== "string" ||
          !b.plan ||
          typeof b.plan !== "object" ||
          Array.isArray(b.plan)
        )
          throw Error("Invalid project");
        only(b.plan, ["basis", "minutes"]);
        if (
          !["monthly", "fixed"].includes(b.plan.basis) ||
          !Number.isSafeInteger(b.plan.minutes) ||
          b.plan.minutes < 0 ||
          b.plan.minutes > 60000000
        )
          throw Error("Invalid plan");
        return send(
          res,
          201,
          await backend.createProject(
            authorization,
            tenant,
            b,
            typeof req.headers["idempotency-key"] === "string"
              ? req.headers["idempotency-key"]
              : "",
          ),
        );
      }
      if (req.method === "PATCH" && resource === "projects" && id) {
        const b = await body(req);
        only(
          b,
          publication
            ? ["expectedRevision", "published"]
            : ["expectedRevision", "patch"],
        );
        if (!Number.isSafeInteger(b.expectedRevision) || b.expectedRevision < 1)
          throw Error("Invalid revision");
        return send(
          res,
          200,
          publication
            ? await backend.publishProject(
                authorization,
                tenant,
                id,
                b.expectedRevision,
                b.published,
              )
            : await backend.editProject(
                authorization,
                tenant,
                id,
                b.expectedRevision,
                b.patch,
              ),
        );
      }
      return send(res, 405, { error: "method_not_allowed" });
    } catch (e) {
      if (res.destroyed) return;
      if (e instanceof QboDiscoveryError) return send(res, e.status, { error: e.code });
      const msg = e instanceof Error ? e.message : "";
      const [status, error] =
        msg === "Source month too large"
          ? [503, "source_month_too_large"]
          : msg === "Source period too large"
          ? [503, "source_period_too_large"]
          : msg === "WordPress team is temporarily unavailable"
          ? [503, "wordpress_unavailable"]
          : msg === "Project draft pending"
          ? [409, "project_draft_pending"]
          : msg === "Employee profile already linked"
          ? [409, "employee_profile_already_linked"]
          : msg.startsWith("QBO ") ? [503, "invoices_unavailable"]
          : msg === "Time sync busy" || msg === "Time mapping conflict"
          ? [409, "time_conflict"]
          : options.projects && msg === "Invalid reporting summary"
          ? [503, "temporarily_unavailable"]
          : msg === "Unauthenticated"
          ? [401, "unauthenticated"]
          : msg === "Platform publication approval required"
          ? [403, "publication_approval_required"]
          : msg === "Forbidden" || msg === "Forbidden fields"
            ? [403, "forbidden"]
            : msg === "Migration required" || msg === "Revision conflict" ||
                msg === "Idempotency conflict" ||
                msg === "Source conflict"
              ? [
                  409,
                  msg === "Migration required" ? "migration_required" : msg === "Idempotency conflict"
                    ? "idempotency_conflict"
                    : msg === "Source conflict"
                      ? "source_conflict"
                      : "revision_conflict",
                ]
              : msg === "Payload too large"
                ? [413, "payload_too_large"]
                : msg.startsWith("Invalid") ||
                    msg.startsWith("Missing") ||
                    msg === "Allocated time exceeds source duration"
                  ? [400, "invalid_request"]
                  : [503, "temporarily_unavailable"];
      send(res, status as number, { error });
    }
  }));
}
