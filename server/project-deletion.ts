import { randomUUID } from "node:crypto";
import type { ProjectStore } from "./project-workspace";
import { safeId, type VerifiedIdentity } from "./contracts";
import { draftRef } from "./project-drafts";
import { portfolioRef, readPortfolio } from "./portfolio";
import { timeProjectTotal } from "./time-totals";
import type { Project, ProjectDeletionReview } from "../src/projects/model";

const relationLimit = 10;
const publicationActions = new Set(["publication-changed", "project-created-and-published",
  "project-edited-and-published", "project-draft-published"]);

export async function reviewProjectDeletion(
  store: ProjectStore, tenant: string, identity: VerifiedIdentity, id: string,
  confirmation?: { expectedRevision: number; name: string },
): Promise<ProjectDeletionReview> {
  return store.db.runTransaction(async tx => {
    const { root, meta, platformAdmin } = await store.access(tx, tenant, identity);
    if (!platformAdmin) throw Error("Forbidden");
    const project = root.collection("projects").doc(safeId(id));
    const view = root.collection("projectViews").doc(id);
    const [record, visibility, revisionDraft] = await tx.getAll(project, view, draftRef(root, id));
    const data = record.data() as Project | undefined;
    if (data?.schemaVersion !== 2 || data.tenantId !== tenant || data.id !== id) throw Error("Forbidden");
    if (confirmation && (confirmation.expectedRevision !== meta.revision || confirmation.name !== data.name))
      throw Error("Revision conflict");
    if (visibility.get("tenantId") !== tenant || visibility.get("schemaVersion") !== 2 || visibility.get("id") !== id)
      throw Error("Invalid reporting summary");
    const has = async (collection: string, field: string, op: "==" | "array-contains" = "==") =>
      !(await tx.get(root.collection(collection).where(field, op, id).limit(1))).empty;
    const related = (collection: string, field: string) =>
      tx.get(root.collection(collection).where(field, "==", id).limit(relationLimit + 1));

    // Read only bounded dependencies. Project periods survive reassignment and
    // reversals even when their remaining seconds are zero.
    const [children, draftChildren, mapped, anchored, source, totals, history, automatic, parentAutomatic,
      parentNotes, parentHistory, members, audit, portfolio, finance, invoiceHistory] = await Promise.all([
      related("projects", "delivery.parentId"),
      related("projectDrafts", "content.delivery.parentId"),
      related("timeMappings", "projectId"),
      related("timeMappings", "scopeProjectId"),
      has("rawTime", "scopeProjectId"),
      tx.get(timeProjectTotal(root, id, "lifetime")),
      has("projectPeriods", "projectId"),
      has("automaticTimeAllocations", "projectId"),
      has("automaticTimeAllocations", "parentId"),
      has("allocationHeads", "annotations.parentId"),
      has("allocationRevisions", "annotations.parentId"),
      has("memberships", "projectIds", "array-contains"),
      tx.get(root.collection("audits").where("entityId", "==", id).limit(501)),
      readPortfolio(tx, root),
      tx.getAll(root.collection("invoiceIntegration").doc("connection"), root.collection("invoiceIntegration").doc("mirror"),
        { fieldMask: ["setup.binding.links", "rows"] }),
      has("invoiceAudit", "entityId"),
    ]);
    const childRows = [...children.docs, ...draftChildren.docs].map(doc => {
      if (doc.get("tenantId") !== tenant) throw Error("Invalid hierarchy");
      const draft = doc.ref.parent.id === "projectDrafts";
      return { id: safeId(doc.id), name: String(doc.get(draft ? "content.name" : "name") || "Review project"), draft };
    });
    const orders = new Map([...mapped.docs, ...anchored.docs].map(doc => [
      doc.id, String(doc.get("sourceJob.name") || doc.get("jobcodeId") || "Linked work order"),
    ]));
    const allocationHistory = history || parentNotes || parentHistory || visibility.get("lifetimeSeconds") !== 0;
    const linkedInvoice = invoiceHistory || Object.values(finance[0].get("setup.binding.links") ?? {}).includes(id)
      || (finance[1].get("rows") ?? []).some((row: { projectIds?: string[] }) => row.projectIds?.includes(id));
    const published = data.published || visibility.get("published") === true;
    const blockers: string[] = [];
    if (published || revisionDraft.exists || audit.docs.some(doc => publicationActions.has(doc.get("action"))))
      blockers.push("Published content or publication history");
    if (audit.size > 500) blockers.push("Extended audit history requires review");
    if (childRows.length) blockers.push("Child projects");
    if (orders.size || data.delivery?.workOrderIds?.length) blockers.push("QuickBooks Time mappings");
    if (source || totals.exists || data.source) blockers.push("Imported source records");
    if (automatic || parentAutomatic) blockers.push("Automatically classified time");
    if (allocationHistory) blockers.push("Manual allocations, splits or reporting history");
    if (linkedInvoice) blockers.push("Invoice records or project links");
    if (members) blockers.push("Client access assignments");
    const placement = portfolio.placements.find(item => item.id === id);
    const department = data.delivery?.areaId ?? placement?.areaId;
    const result: ProjectDeletionReview = {
      revision: meta.revision, name: data.name, kind: data.delivery?.kind ?? "project", published, blockers,
      code: data.workOrderReference || null,
      children: childRows.slice(0, relationLimit), moreChildren: childRows.length > relationLimit,
      workOrders: [...orders.values()].slice(0, relationLimit), moreWorkOrders: orders.size > relationLimit,
      placement: Boolean(placement), directoryLinks: portfolio.directory.filter(item => item.projectIds.includes(id)).length,
      pendingWorkOrder: Boolean(data.delivery?.pendingTimeJobcodeId),
      milestones: data.milestones?.length ?? 0, activeBlocker: data.delivery?.blocker?.active === true,
      parent: data.delivery?.parentId ?? null,
      department: portfolio.areas.find(item => item.id === department)?.name ?? null,
    };
    if (result.parent) {
      const parent = await tx.get(root.collection("projects").doc(safeId(result.parent)));
      if (parent.get("tenantId") === tenant) result.parent = parent.get("name");
    }
    if (!confirmation || blockers.length) return result;
    const revision = meta.revision + 1;
    if (!Number.isSafeInteger(revision)) throw Error("Invalid revision");
    if (result.placement || result.directoryLinks) {
      tx.update(portfolioRef(root), {
        "portfolio.placements": portfolio.placements.filter(item => item.id !== id),
        "portfolio.directory": portfolio.directory.map(item => ({ ...item, projectIds: item.projectIds.filter(key => key !== id) })),
      });
    }
    // Restricted production IAM disallows document deletion. Replace every
    // field, including the project schema, with a non-operational ID fence.
    // Never merge these writes. No original content is retained or restorable.
    tx.set(project, { purged: true });
    tx.set(view, { purged: true });
    tx.update(root, { revision });
    const event = randomUUID();
    tx.create(root.collection("audits").doc(event), {
      id: event, tenantId: tenant, entityId: id, actor: identity.subject,
      action: "project-permanently-deleted", at: new Date().toISOString(), revision,
    });
    return { ...result, revision, deleted: true };
  });
}
