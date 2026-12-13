import { PRODUCTION_DATABASE, assertProjectDatabase, assertProductionTenant } from "./database-target";
import { Timestamp } from "firebase-admin/firestore";
import { timeTotalsWrite } from "./time-totals";
import { corporateMembership } from "./request-identity";
import { readWorkspace, readStaffPage } from "./staff-read";
import { createHash } from "node:crypto";
import type { Firestore, Transaction } from "firebase-admin/firestore";
import {
  checkedAllocationSeconds,
  demo,
  type Allocation,
  type ReportingState,
  type DeliveryProject,
  type ReportingScope,
} from "../src/reporting/model";
import type { BulkAllocationEntry } from "../src/projects/bulk-allocation";
import { canAllocateToDelivery } from "../src/projects/delivery";
import type { AllocationAnnotations } from "../src/api/types";
import { approvedMember, canAccessProject } from "./authorization";
import { readPortfolio } from "./portfolio";
import { automaticTimeRef } from "./automatic-time";
import { portalSettings } from "../src/projects/control";
import {
  safeId,
  type TenantStore,
  type TenantRecord,
  type TransactionPlan,
  type Membership,
} from "./contracts";
export const key = (...parts: string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");
type AllocationReview = { expectedSourceRevision: string; annotations: AllocationAnnotations };
type AllocationWrite =
  | { mode: "manual"; expectedRevision: number; portions: Allocation[]; review?: AllocationReview }
  | { mode: "bulk"; projectId: string; entry: BulkAllocationEntry; receipt: { id: string; hash: string }; approveAutomatic?: true };
const empty = (tenant: ReportingState["tenant"]): ReportingState => ({
  ...demo(),
  tenant,
  agreements: [],
  departments: [],
  budgets: [],
  projects: [],
  raw: [],
  allocations: [],
  links: [],
  team: [],
  assignments: [],
  milestones: [],
  blockers: [],
  publications: [],
  audits: [],
});
const bounded = async (tx: Transaction, q: FirebaseFirestore.Query) => {
  const result = await tx.get(q.limit(101));
  if (result.size > 100) throw Error("Reporting capacity exceeded");
  return result.docs;
};
/** All histories are separate documents. Generic mutations load only targeted metadata, never source records or growing history. */
export class FirestoreTenantStore implements TenantStore {
  constructor(readonly db: Firestore, private readonly expectedSchemaVersion?: number, private readonly platformAdminUid?: string) {}
  async base(tx: Transaction, tenantId: string, subject: string) {
    safeId(tenantId);
    const target = this.db.databaseId === PRODUCTION_DATABASE ? assertProjectDatabase(this.db) : undefined;
    if (target) {
      if (this.expectedSchemaVersion !== 2) throw Error("Forbidden");
      assertProductionTenant(target, tenantId);
    }
    const root = this.db.doc(`tenants/${tenantId}`);
    const staff = corporateMembership(tenantId, subject);
    const [tenant, membership] = staff ? [await tx.get(root), undefined] : await tx.getAll(
      root, root.collection("memberships").doc(key(subject)));
    if (!tenant.exists || (!staff && !membership?.exists)) throw Error("Forbidden");
    const d = tenant.data()!;
    if (target) assertProductionTenant(target, tenantId, d);
    if (this.expectedSchemaVersion !== undefined && d.schemaVersion !== this.expectedSchemaVersion)
      throw Error("Migration required");
    if (!Number.isSafeInteger(d.revision) || d.revision < 1)
      throw Error("Invalid persisted revision");
    const record: TenantRecord = {
      revision: d.revision,
      state: empty({ id: tenantId, name: d.name }),
      memberships: staff ? [] : [membership!.data() as Membership],
      audits: [],
      checkpoints: [],
    };
    approvedMember(record, tenantId, subject);
    return { root, record };
  }
  async transaction<T>(
    tenantId: string,
    work: (record: TenantRecord) => T | Promise<T>,
    plan?: TransactionPlan,
  ): Promise<T> {
    if (!plan) throw Error("Firestore transaction plan required");
    return this.db.runTransaction(
      async (tx) => {
        const { root, record } = await this.base(tx, tenantId, plan.subject);
        const member = approvedMember(record, tenantId, plan.subject);
        const idem = plan.idempotency;
        const idemRef = idem
          ? root.collection("idempotency").doc(idem.id)
          : undefined;
        if (!plan.projectId && !idem)
          throw Error("Invalid missing idempotency key");
        if (idemRef) {
          if (
            member.role === "client" ||
            (member.role !== "administrator" &&
              (member.projectIds !== "all-authorized-agreements" ||
                !member.agreementIds.includes(plan.agreementId!)))
          )
            throw Error("Forbidden");
          const prior = await tx.get(idemRef);
          if (prior.exists) {
            if (prior.data()!.payloadHash !== idem!.payloadHash)
              throw Error("Idempotency conflict");
            return prior.data()!.result as T;
          }
        }
        let target: DeliveryProject | undefined;
        if (plan.projectId) {
          safeId(plan.projectId);
          const doc = await tx.get(
            root.collection("projects").doc(plan.projectId),
          );
          if (!doc.exists) throw Error("Forbidden");
          target = doc.data() as DeliveryProject;
          record.state.projects = [target];
        }
        const agreementId = target?.agreementId ?? plan.agreementId;
        const departmentId = target?.departmentId ?? plan.departmentId;
        if (!agreementId || !departmentId)
          throw Error("Invalid transaction scope");
        safeId(agreementId);
        safeId(departmentId);
        const [agreement, department] = await tx.getAll(
          root.collection("agreements").doc(agreementId),
          root.collection("departments").doc(departmentId),
        );
        if (!agreement.exists || !department.exists)
          throw Error("Invalid agreement or department");
        record.state.agreements = [{ ...agreement.data(), caps: [] } as any];
        record.state.departments = [department.data() as any];
        const budgets = await bounded(
          tx,
          root
            .collection("departmentBudgets")
            .where("agreementId", "==", agreementId)
            .where("departmentId", "==", departmentId),
        );
        if (!budgets.length) throw Error("Invalid department budget");
        record.state.budgets = budgets.map((d) => d.data() as any);
        const caps = await bounded(
          tx,
          root
            .collection("agreementCapRevisions")
            .where("agreementId", "==", agreementId),
        );
        record.state.agreements[0].caps = caps.map((d) => d.data() as any);
        const old = structuredClone(record);
        const result = await work(record);
        if (JSON.stringify(old) === JSON.stringify(record)) return result;
        // Interactive API must never mutate source, allocations, memberships, checkpoints or existing audits.
        const protectedState = (r: TenantRecord) => ({
          ...r,
          state: { ...r.state, projects: [] },
          revision: 0,
          audits: [],
        });
        if (
          JSON.stringify(protectedState(old)) !==
            JSON.stringify(protectedState(record)) ||
          record.revision !== old.revision + 1 ||
          record.audits.length !== 1
        )
          throw Error("Unsupported persistent mutation");
        for (const p of record.state.projects) {
          if (
            JSON.stringify(old.state.projects.find((x) => x.id === p.id)) ===
            JSON.stringify(p)
          )
            continue;
          const viewRef = root.collection("projectViews").doc(p.id); // preserve lifetime separately by merge; hours are not editable here
          tx.set(root.collection("projects").doc(p.id), p);
          tx.set(
            viewRef,
            {
              id: p.id,
              name: p.name,
              agreementId: p.agreementId,
              departmentId: p.departmentId,
              progress: p.progress,
              plan: p.plan,
              published: p.published,
              ...(!old.state.projects.some((x) => x.id === p.id)
                ? { lifetimeSeconds: 0 }
                : {}),
            },
            { merge: true },
          );
        }
        if (idemRef)
          tx.create(idemRef, {
            payloadHash: idem!.payloadHash,
            result,
            actor: plan.subject,
            operation: "create-project",
            createdAt: Timestamp.fromMillis(idem!.now),
            expiresAt: Timestamp.fromMillis(idem!.now + 30 * 86400000),
          });
        const audit = record.audits[0];
        tx.create(root.collection("audits").doc(audit.id), audit);
        tx.update(root, { revision: record.revision });
        return result;
      },
      { maxAttempts: 3 },
    );
  }
  async workspace(tenantId: string, subject: string) {
    return readWorkspace(this, tenantId, subject);
  }
  async staffPage(
    tenantId: string,
    subject: string,
    resource: "projects" | "sources" | "history" | "audits",
    query: import("../src/api/types").PageQuery,
  ) {
    return readStaffPage(this, tenantId, subject, resource, query);
  }
  async readPublished(
    tenantId: string,
    subject: string,
    scope: ReportingScope,
  ) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(scope.month))
      throw Error("Invalid reporting month");
    return this.db.runTransaction(
      async (tx) => {
        const { root, record } = await this.base(tx, tenantId, subject);
        const m = approvedMember(record, tenantId, subject);
        if (
          scope.agreementId &&
          m.role !== "administrator" &&
          !m.agreementIds.includes(scope.agreementId)
        )
          throw Error("Forbidden");
        const viewDocs = await bounded(
          tx,
          scope.agreementId
            ? root
                .collection("projectViews")
                .where("agreementId", "==", scope.agreementId)
            : root.collection("projectViews").where("published", "==", true),
        );
        const visible = viewDocs
          .map((d) => d.data())
          .filter((p) => p.published === true && canAccessProject(m, p as any));
        const agreements = (await bounded(tx, root.collection("agreements")))
          .map((d) => d.data())
          .filter(
            (a) =>
              (!scope.agreementId || scope.agreementId === a.id) &&
              (m.role === "administrator" || m.agreementIds.includes(a.id)),
          );
        const periods = visible.length
          ? await tx.getAll(
              ...visible.map((p) =>
                root.collection("projectPeriods").doc(key(scope.month, p.id)),
              ),
            )
          : [];
        const counts = new Map(
          periods
            .filter((d) => d.exists)
            .map((d) => [d.data()!.projectId, d.data()!.seconds]),
        );
        const projects = visible.map((p) => {
          const seconds = counts.get(p.id) ?? 0;
          if (
            !Number.isSafeInteger(seconds) ||
            seconds < 0 ||
            !Number.isSafeInteger(p.lifetimeSeconds) ||
            p.lifetimeSeconds < seconds
          )
            throw Error("Invalid reporting summary");
          return {
            id: p.id,
            name: p.name,
            agreementId: p.agreementId,
            departmentId: p.departmentId,
            progress: p.progress,
            plan: { basis: p.plan.basis, minutes: p.plan.minutes },
            seconds,
            lifetimeSeconds: p.lifetimeSeconds,
          };
        });
        const caps = (
          await bounded(
            tx,
            root
              .collection("agreementCapRevisions")
              .where("month", "==", scope.month),
          )
        ).map((d) => d.data());
        const budgets = (
          await bounded(
            tx,
            root
              .collection("departmentBudgets")
              .where("month", "==", scope.month),
          )
        ).map((d) => d.data());
        const departments = (
          await bounded(tx, root.collection("departments"))
        ).map((d) => d.data());
        const result = agreements.map((a) => {
          const capMinutes =
            caps
              .filter((c) => c.agreementId === a.id)
              .sort((x, y) => y.revision - x.revision)[0]?.minutes ?? 0;
          const ds = budgets
            .filter((b) => b.agreementId === a.id)
            .map((b) => ({
              id: b.departmentId,
              agreementId: a.id,
              name:
                departments.find((d) => d.id === b.departmentId)?.name ?? "",
              minutes: b.minutes,
              seconds: projects
                .filter(
                  (p) =>
                    p.agreementId === a.id && p.departmentId === b.departmentId,
                )
                .reduce((n, p) => n + p.seconds, 0),
            }));
          return {
            id: a.id,
            name: a.name,
            capMinutes,
            reserveMinutes: capMinutes - ds.reduce((n, d) => n + d.minutes, 0),
            seconds: projects
              .filter((p) => p.agreementId === a.id)
              .reduce((n, p) => n + p.seconds, 0),
            departments: ds,
          };
        });
        return {
          revision: record.revision,
          month: scope.month,
          tenant: record.state.tenant,
          agreements: result,
          projects,
          totalSeconds: projects.reduce((n, p) => n + p.seconds, 0),
          departments: result.flatMap((a) => a.departments),
        };
      },
      { maxAttempts: 3 },
    );
  }
  async allocateReporting(
    tenantId: string,
    subject: string,
    sourceId: string,
    expectedRevision: number,
    portions: Allocation[],
    now: number,
    review?: AllocationReview,
  ) {
    safeId(sourceId);
    if (review && (this.expectedSchemaVersion !== 2 || typeof review.expectedSourceRevision !== "string" ||
      !review.expectedSourceRevision || review.expectedSourceRevision.length > 256 ||
      !review.annotations || typeof review.annotations !== "object" || Array.isArray(review.annotations) ||
      Object.keys(review.annotations).some(key => !["reportingDescription", "internalNote", "parentId", "areaId"].includes(key)) ||
      typeof review.annotations.reportingDescription !== "string" || review.annotations.reportingDescription.length > 1000 ||
      typeof review.annotations.internalNote !== "string" || review.annotations.internalNote.length > 4000 ||
      [review.annotations.parentId, review.annotations.areaId].some(value => value !== undefined && (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(value)))))
      throw Error("Invalid allocation annotations");
    if (
      !Array.isArray(portions) ||
      portions.length > 10 ||
      portions.some(
        (p) =>
          !p ||
          typeof p.description !== "string" ||
          p.description.length > 1000 ||
          Object.keys(p).some(
            (k) => !["projectId", "seconds", "description"].includes(k),
          ),
      )
    )
      throw Error("Invalid allocation");
    if (new Set(portions.map((p) => p.projectId)).size !== portions.length)
      throw Error("Invalid duplicate allocation project");
    portions.forEach((p) => safeId(p.projectId));
    return this.writeAllocation(tenantId, subject, sourceId, now, { mode: "manual", expectedRevision, portions, review });
  }
  async allocateBulkEntry(
    tenantId: string,
    subject: string,
    projectId: string,
    entry: BulkAllocationEntry,
    receipt: { id: string; hash: string },
    now: number,
    approveAutomatic?: true,
  ) {
    if (this.expectedSchemaVersion !== 2) throw Error("Forbidden");
    safeId(projectId);
    return this.writeAllocation(tenantId, subject, safeId(entry.sourceId), now, { mode: "bulk", projectId, entry, receipt, approveAutomatic });
  }
  private async writeAllocation(
    tenantId: string,
    subject: string,
    sourceId: string,
    now: number,
    input: AllocationWrite,
  ) {
    const bulk = input.mode === "bulk" ? input : undefined;
    const review = input.mode === "manual" ? input.review : undefined;
    return this.db.runTransaction(
      async (tx) => {
        const { root, record } = await this.base(tx, tenantId, subject);
        const m = approvedMember(record, tenantId, subject);
        if (m.role === "client" || ((review || bulk) && m.role !== "administrator")) throw Error("Forbidden");
        if (bulk?.approveAutomatic && subject !== this.platformAdminUid &&
          portalSettings((await tx.get(root)).get("portalSettings")).ownerPublishes) throw Error("Forbidden");
        if (input.mode === "manual" && record.revision !== input.expectedRevision)
          throw Error("Revision conflict");
        const receiptRef = bulk ? root.collection("idempotency").doc(bulk.receipt.id) : undefined;
        if (receiptRef) {
          const prior = (await tx.get(receiptRef)).data();
          if (prior) {
            if (prior.payloadHash !== bulk!.receipt.hash) throw Error("Idempotency conflict");
            return { revision: record.revision, changed: false };
          }
        }
        const rawRef = root.collection("rawTime").doc(sourceId);
        const headRef = root.collection("allocationHeads").doc(sourceId);
        const [source, headDoc] = await tx.getAll(rawRef, headRef);
        if (!source.exists) throw Error("Forbidden");
        if (this.expectedSchemaVersion === 2) {
          const envelope = source.data()!;
          if (envelope.schemaVersion !== 2) throw Error("Forbidden");
          if (envelope.deleted === true) throw Error(bulk ? "Bulk entry not eligible" : "Source conflict");
          if (envelope.record?.id !== sourceId || typeof envelope.record?.revision !== "string" || !envelope.record.revision || !/^\d{4}-\d{2}-\d{2}$/.test(envelope.record.date) || new Date(envelope.record.date).toISOString().slice(0, 10) !== envelope.record.date) throw Error("Invalid source");
          const scoped = await tx.get(root.collection("projects").doc(safeId(envelope.scopeProjectId)));
          if (!scoped.exists || scoped.data()!.schemaVersion !== 2 || scoped.data()!.tenantId !== tenantId) throw Error("Forbidden");
        }
        const raw = source.data()!.record;
        const expectedSourceRevision = bulk?.entry.expectedSourceRevision ?? review?.expectedSourceRevision;
        if (expectedSourceRevision !== undefined && expectedSourceRevision !== raw.revision) throw Error("Source conflict");
        if (
          raw.tenantId !== tenantId ||
          !/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(raw.date)
        )
          throw Error("Invalid source");
        const head = headDoc.data() ?? {
          revision: 0,
          portions: [],
          appliedPortions: [],
        };
        if (m.role !== "administrator" && !headDoc.exists)
          throw Error("Forbidden");
        if (
          head.sourceRevision !== undefined &&
          head.sourceRevision !== raw.revision
        )
          throw Error("Source conflict");
        const previous = head.appliedPortions ?? head.portions;
        if (!Array.isArray(head.portions) || head.portions.length > 10 || !Array.isArray(previous) || previous.length > 10)
          throw Error("Reporting capacity exceeded");
        if (bulk && head.revision !== bulk.entry.expectedAllocationRevision) throw Error("Bulk allocation revision conflict");
        const automatic = this.expectedSchemaVersion === 2 && source.get("source") === "quickbooks-time"
          ? await tx.get(automaticTimeRef(root, sourceId)) : undefined;
        if (bulk && !bulk.approveAutomatic && automatic?.get("sourceRevision") === raw.revision) throw Error("Bulk entry not eligible");
        const account = source.get("sourceCompanyId");
        const mapped = automatic && typeof account === "string" && typeof raw.sourceWorkOrderId === "string"
          ? (await tx.get(root.collection("timeMappings").doc(key(account, raw.sourceWorkOrderId)))).data()
          : undefined;
        let verifiedParent: string | undefined;
        if (mapped?.reviewedAttribution === true && mapped.account === account &&
          mapped.jobcodeId === raw.sourceWorkOrderId && mapped.scopeProjectId === source.get("scopeProjectId")) {
          const target = (await tx.get(root.collection("projects").doc(safeId(mapped.projectId)))).data();
          if (target?.tenantId !== tenantId || target.schemaVersion !== 2 || target.id !== mapped.projectId) throw Error("Forbidden");
          verifiedParent = target.delivery?.kind === "engagement" ? target.id : target.delivery?.parentId;
        }
        if (bulk && (head.needsReview || head.portions.length || previous.length || raw.seconds === 0)) throw Error("Bulk entry not eligible");
        const classification = bulk?.approveAutomatic ? automatic?.data() : undefined;
        if (automatic?.exists && !automatic.get("retired") && input.mode === "manual" && input.portions.length && subject !== this.platformAdminUid &&
          portalSettings((await tx.get(root)).get("portalSettings")).ownerPublishes) throw Error("Forbidden");
        if (bulk?.approveAutomatic && (headDoc.exists || !classification ||
          classification.provenance !== "reviewed-quickbooks-time-mapping" ||
          classification.sourceRevision !== raw.revision || classification.seconds !== raw.seconds ||
          classification.account !== account || classification.jobcodeId !== raw.sourceWorkOrderId ||
          classification.projectId !== bulk.projectId || mapped?.projectId !== bulk.projectId ||
          !verifiedParent || classification.parentId !== verifiedParent)) throw Error("Bulk entry not eligible");
        const portions: Allocation[] = input.mode === "bulk"
          ? [{ projectId: input.projectId, seconds: raw.seconds, description: "" }]
          : input.portions;
        checkedAllocationSeconds(portions, raw.seconds);
        const annotations = classification ? { parentId: verifiedParent, areaId: classification.areaId,
          reportingDescription: typeof classification.reportingDescription === "string" ? classification.reportingDescription.slice(0, 1000) : "",
          internalNote: "" } : review?.annotations ?? head.annotations;
        if (verifiedParent && review?.annotations.parentId && review.annotations.parentId !== verifiedParent)
          throw Error("Invalid allocation parent");
        if (review?.annotations.parentId) {
          const parent = (await tx.get(root.collection("projects").doc(review.annotations.parentId))).data();
          if (parent?.schemaVersion !== 2 || parent.tenantId !== tenantId || parent.id !== review.annotations.parentId)
            throw Error("Invalid allocation parent");
        }
        if (review?.annotations.areaId) {
          const portfolio = await readPortfolio(tx, root);
          if (!portfolio.areas.some(area => area.id === review.annotations.areaId)) throw Error("Invalid allocation department");
        }
        if (m.role !== "administrator" && !previous.length)
          throw Error("Forbidden");
        const ids = [
          ...new Set<string>(
            [...previous, ...portions].map((p) => p.projectId),
          ),
        ];
        const ps = ids.length
          ? await tx.getAll(
              ...ids.map((id) => root.collection("projects").doc(id)),
            )
          : [];
        const extraIntended = [
          ...new Set<string>(head.portions.map((p: any) => p.projectId)),
        ].filter((id) => !ids.includes(id));
        if (m.role !== "administrator" && extraIntended.length) {
          const intended = await tx.getAll(
            ...extraIntended.map((id) =>
              root.collection("projects").doc(safeId(id)),
            ),
          );
          if (
            intended.some(
              (d) => !d.exists || !canAccessProject(m, d.data() as any),
            )
          )
            throw Error("Forbidden");
        }
        if (ps.some((d) => !d.exists || !canAccessProject(m, d.data() as any)))
          throw Error("Forbidden");
        if (this.expectedSchemaVersion === 2 && ps.some(d => d.data()!.schemaVersion !== 2 || d.data()!.tenantId !== tenantId || d.data()!.id !== d.id)) throw Error("Forbidden");
        for (const [position, project] of ps.entries()) {
          const id = ids[position];
          const intended = portions.find(part => part.projectId === id)?.seconds ?? 0;
          const applied = previous.find((part: Allocation) => part.projectId === id)?.seconds ?? 0;
          const delivery = project.data()!.delivery;
          if (project.get("timeAnchorOnly") === true && intended > applied) throw Error("Invalid allocation target");
          if (classification && (delivery?.areaId !== classification.areaId ||
            ["cancelled", "closed"].includes(project.get("status")))) throw Error("Bulk entry not eligible");
          if (verifiedParent && intended > applied && (delivery?.kind !== "project" || delivery.parentId !== verifiedParent || !delivery.areaId))
            throw Error(bulk ? "Bulk entry not eligible" : "Invalid allocation target");
          if (canAllocateToDelivery(project.data()!.delivery)) continue;
          if (intended > applied) throw Error(bulk ? "Bulk entry not eligible" : "Invalid allocation target");
        }
        if (
          JSON.stringify(head.portions) === JSON.stringify(portions) &&
          JSON.stringify(previous) === JSON.stringify(portions) &&
          !head.needsReview &&
          JSON.stringify(head.annotations) === JSON.stringify(annotations)
        )
          return { revision: record.revision, changed: false };
        const month = raw.date.slice(0, 7);
        const views = ids.length
          ? await tx.getAll(
              ...ids.map((id) => root.collection("projectViews").doc(id)),
            )
          : [];
        const periods = ids.length
          ? await tx.getAll(
              ...ids.map((id) =>
                root.collection("projectPeriods").doc(key(month, id)),
              ),
            )
          : [];
        const writeTimeTotals = source.data()!.source === "quickbooks-time"
          ? await timeTotalsWrite(tx, root, [{ project: safeId(source.data()!.scopeProjectId), month, recorded: 0, allocated: portions.reduce((n, p) => n + p.seconds, 0) - previous.reduce((n: number, p: { seconds: number }) => n + p.seconds, 0) }])
          : undefined;
        writeTimeTotals?.();
        const revision = head.revision + 1;
        tx.create(
          root
            .collection("allocationRevisions")
            .doc(key(sourceId, String(revision))),
          {
            sourceId,
            revision,
            portions,
            sourceRevision: raw.revision,
            ...(annotations ? { annotations } : {}),
            ...(classification && { provenance: "approved-automatic" }),
            actor: subject,
            at: new Date(now).toISOString(),
          },
        );
        tx.set(headRef, {
          revision,
          portions,
          appliedPortions: portions,
          sourceRevision: raw.revision,
          ...(annotations ? { annotations } : {}),
          ...(classification && { provenance: "approved-automatic" }),
        });
        if (automatic?.exists && !automatic.get("retired")) tx.set(automatic.ref, { retired: true });
        ids.forEach((id, i) => {
          if (!views[i].exists) throw Error("Invalid reporting summary");
          if (this.expectedSchemaVersion === 2 && (views[i].data()!.tenantId !== tenantId || views[i].data()!.id !== id || views[i].data()!.schemaVersion !== 2 || (periods[i].exists && (periods[i].data()!.projectId !== id || periods[i].data()!.month !== month)))) throw Error("Invalid reporting summary");
          const delta =
            portions
              .filter((p) => p.projectId === id)
              .reduce((n, p) => n + p.seconds, 0) -
            previous
              .filter((p: any) => p.projectId === id)
              .reduce((n: number, p: any) => n + p.seconds, 0);
          const lifetime = views[i].data()!.lifetimeSeconds + delta;
          const seconds = (periods[i].data()?.seconds ?? 0) + delta;
          if (
            !Number.isSafeInteger(lifetime) ||
            lifetime < 0 ||
            !Number.isSafeInteger(seconds) ||
            seconds < 0
          )
            throw Error("Invalid reporting summary");
          tx.update(views[i].ref, { lifetimeSeconds: lifetime });
          tx.set(root.collection("projectPeriods").doc(key(month, id)), {
            projectId: id,
            month,
            seconds,
          });
        });
        const nextRevision = record.revision + 1;
        const auditId = crypto.randomUUID();
        tx.create(root.collection("audits").doc(auditId), {
          id: auditId,
          tenantId,
          actor: subject,
          action: classification ? "automatic-time-approved" : "allocation-changed",
          entityId: sourceId,
          at: new Date(now).toISOString(),
          revision: nextRevision,
        });
        tx.update(root, { revision: nextRevision });
        if (receiptRef) {
          tx.create(receiptRef, {
            actor: subject,
            operation: "bulk-allocation-v2",
            payloadHash: bulk!.receipt.hash,
            createdAt: Timestamp.fromMillis(now),
            expiresAt: Timestamp.fromMillis(now + 30 * 86400000),
          });
        }
        return { revision: nextRevision, changed: true };
      },
      { maxAttempts: 3 },
    );
  }
}
