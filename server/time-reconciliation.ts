import { createHash } from "node:crypto";
import { FieldPath, type DocumentReference, type Transaction } from "firebase-admin/firestore";
import { MAX_DELIVERY_PROJECTS, checkDeliveryStructure } from "../src/projects/delivery";
import { projectView, type Project } from "../src/projects/model";
import { initialCodes, proposals, type Impact, type PlanRow, type Reconciliation } from "../src/projects/reconciliation";
import { automaticTimeRef } from "./automatic-time";
import { sourceRecordId, type VerifiedIdentity } from "./contracts";
import { key } from "./firestore-store";
import { readPortfolio } from "./portfolio";
import type { ProjectStore } from "./project-workspace";
import { timeAudit, timeMapping, timeMappings, timeRun, timeSystemActor, type TimeMappingRecord } from "./time-catalog";
import { timeCatalogLimit } from "./time-client";
import { timeProjectTotal } from "./time-totals";

interface Scope { tenant: string; account: string; catalog: string; canManage: boolean }
type Command = { version: string; jobs: string[]; manager?: string } | { version: string; code: string; area: string };
type Anchor = Project & { timeAnchorOnly?: boolean };
const conflict = (): never => { throw Error("Time mapping conflict"); };

function command(body: Record<string, unknown>): Command {
  const { version, jobs, manager, code, area } = body;
  if (typeof version === "string" && /^[a-f0-9]{64}$/.test(version)) {
    if (Object.keys(body).length === 3 && typeof code === "string" && /^[A-Z][A-Z0-9]{0,15}$/.test(code) &&
        code !== "GEN" && typeof area === "string" && /^[-a-zA-Z0-9_]{1,128}$/.test(area)) return { version, code, area };
    if (Object.keys(body).every(k => ["version","jobs","manager"].includes(k)) && Array.isArray(jobs) &&
        jobs.length && jobs.length <= timeCatalogLimit && jobs.every(id => typeof id === "string" && /^\d{1,32}$/.test(id)) &&
        new Set(jobs).size === jobs.length && (manager === undefined || typeof manager === "string")) return { version, jobs, manager };
  }
  throw Error("Invalid Time request");
}

// One grouped pass over the enrolled inventory. No per-card history reads or writes.
async function inspectEntries(tx: Transaction, root: DocumentReference, mappings: TimeMappingRecord[], hash: ReturnType<typeof createHash>) {
  const byJob = new Map(mappings.map(m => [m.jobcodeId, m]));
  const counts = new Map<string, Impact>(mappings.map(m => [m.jobcodeId, {
    seconds: 0, manual: 0, split: 0, automatic: 0, eligible: 0, eligibleSeconds: 0, total: 0, conflicts: 0,
  }]));
  let scanned = 0;
  for (let start = 0; start < mappings.length; start += 25) {
    const query = root.collection("rawTime").where("record.sourceWorkOrderId","in",
      mappings.slice(start, start + 25).map(m => m.jobcodeId)).orderBy(FieldPath.documentId());
    let after: string | undefined;
    do {
      const docs = (await tx.get((after ? query.startAfter(after) : query).limit(160))).docs;
      scanned += docs.length;
      if (scanned > 12000) throw Error("Source period too large");
      const entries = docs.filter(doc => {
        const m = byJob.get(doc.get("record.sourceWorkOrderId"));
        if (!m || doc.get("source") !== "quickbooks-time" || doc.get("sourceCompanyId") !== m.account) return false;
        if (doc.get("record.tenantId") !== root.id || doc.get("scopeProjectId") !== m.scopeProjectId) throw Error("Forbidden");
        return true;
      });
      const refs = entries.flatMap(doc => [root.collection("allocationHeads").doc(doc.id), automaticTimeRef(root, doc.id)]);
      const state = refs.length ? await tx.getAll(...refs) : [];
      entries.forEach((doc, i) => {
        const raw = doc.get("record"), head = state[i*2], auto = state[i*2+1];
        const m = byJob.get(raw.sourceWorkOrderId)!;
        const impact = counts.get(m.jobcodeId)!;
        hash.update(JSON.stringify([doc.id, doc.updateTime, head.updateTime, auto.updateTime]));
        impact.total++;
        if (doc.get("deleted") === true) return;
        if (doc.get("schemaVersion") !== 2 || doc.get("deleted") !== false || raw.id !== doc.id ||
            typeof doc.get("externalId") !== "string" || doc.id !== sourceRecordId("quickbooks-time", m.account, doc.get("externalId")) ||
            !Number.isSafeInteger(raw.seconds) || raw.seconds < 0 || typeof raw.revision !== "string") {
          impact.conflicts++; return;
        }
        impact.seconds += raw.seconds;
        if (!Number.isSafeInteger(impact.seconds)) throw Error("Invalid reporting summary");
        if (head.exists) {
          impact.manual++;
          if (head.get("portions")?.length > 1) impact.split++;
          if (head.get("needsReview") || head.get("sourceRevision") !== raw.revision) impact.conflicts++;
        } else if (auto.exists && !auto.get("retired")) {
          if (auto.get("projectId") === m.projectId && auto.get("sourceRevision") === raw.revision &&
              auto.get("seconds") === raw.seconds && m.reviewedAttribution) impact.automatic++;
          else impact.conflicts++;
        } else if (raw.seconds > 0) {
          impact.eligible++;
          impact.eligibleSeconds += raw.seconds;
        }
      });
      after = docs.length === 160 ? docs.at(-1)?.id : undefined;
    } while (after);
  }
  return counts;
}

export async function reconcileInventory(store: ProjectStore, who: VerifiedIdentity, scope: Scope, now: () => number,
  body?: Record<string, unknown>): Promise<Reconciliation & { classifiedJobs?: string[] }> {
  const change = body && command(body);
  const { tenant, account, catalog, canManage } = scope;
  if (change && !canManage) throw Error("Forbidden");
  return store.db.runTransaction(async tx => {
    const { root, staff, meta } = await store.access(tx, tenant, who);
    if (!staff) throw Error("Forbidden");
    const [binding, records, nodes, portfolio, drafts] = await Promise.all([
      tx.get(timeRun(root, catalog)), tx.get(timeMappings(root, catalog)),
      tx.get(root.collection("projects").where("schemaVersion", "==", 2).limit(MAX_DELIVERY_PROJECTS + 1)),
      readPortfolio(tx, root),
      tx.get(root.collection("projectDrafts").where("state","==","draft").limit(MAX_DELIVERY_PROJECTS + 1)
        .select("tenantId", "projectId", "content.delivery.pendingTimeJobcodeId")),
    ]);
    if (binding.get("customerBound") !== true) throw Error("Forbidden");
    if (drafts.size > MAX_DELIVERY_PROJECTS || nodes.size > MAX_DELIVERY_PROJECTS || records.size > timeCatalogLimit) throw Error("Reporting capacity exceeded");
    const hash = createHash("sha256");
    hash.update(JSON.stringify([tenant, account, catalog, meta.revision, binding.updateTime, portfolio.areas]));
    const projects = nodes.docs.map(doc => {
      const p = doc.data() as Anchor;
      if (p.id !== doc.id || p.tenantId !== tenant) throw Error("Forbidden");
      hash.update(JSON.stringify([doc.id, doc.updateTime]));
      return p;
    });
    const byId = new Map(projects.map(p => [p.id, p]));
    const pendingJobs = new Set<string>();
    for (const doc of drafts.docs) {
      if (doc.get("tenantId") !== tenant || doc.get("projectId") !== doc.id || !byId.has(doc.id)) throw Error("Forbidden");
      hash.update(JSON.stringify([doc.id, doc.updateTime]));
      const pending = doc.get("content.delivery.pendingTimeJobcodeId");
      if (pending) pendingJobs.add(pending);
    }
    const inventory = records.docs.map(doc => {
      const m = doc.data() as TimeMappingRecord;
      if (m.account !== account || m.catalog !== catalog || doc.id !== key(account, m.jobcodeId) ||
          m.sourceJob?.id !== m.jobcodeId || !m.scopeProjectId || !byId.has(m.scopeProjectId) || !byId.has(m.projectId))
        throw Error("Forbidden");
      hash.update(JSON.stringify([doc.id, doc.updateTime]));
      return m;
    });
    // V5 registered unused, private system drafts at the same canonical IDs.
    // Only untouched source records can be adopted in place.
    const legacy = new Set<string>();
    for (const m of inventory) {
      const p = byId.get(m.scopeProjectId!)!;
      if (!p.timeAnchorOnly && p.createdBy === timeSystemActor && p.updatedBy === timeSystemActor &&
          p.id === "time-" + key(account,m.jobcodeId) && !p.delivery && !p.source && !p.published &&
          !p.milestones?.length && !p.updates?.length && !p.internalNotes && !p.description && p.status === "planned") {
        p.timeAnchorOnly = true;
        legacy.add(p.id);
      }
    }
    const refs = inventory.flatMap(m => [
      root.collection("syncCheckpoints").doc(key("quickbooks-time", account, m.jobcodeId)),
      timeProjectTotal(root, m.scopeProjectId!, "lifetime"),
    ]);
    const states = refs.length ? await tx.getAll(...refs) : [];
    for (const s of states) hash.update(JSON.stringify([s.id, s.updateTime]));
    const mappings = inventory.map((m, i) => {
      const anchor = "time-" + key(account, m.jobcodeId);
      const registered = m.projectId === anchor && !m.reviewedAttribution;
      const job = m.sourceJob!;
      return {
        jobcodeId: m.jobcodeId, sourceName: job.name, projectId: m.projectId, anchorId: m.scopeProjectId,
        sourceState: job.missing ? "missing" as const : job.active ? "active" as const : "inactive" as const,
        aliases: m.aliases, acceptedName: m.acceptedName, reviewed: m.reviewedAttribution,
        mappingState: registered ? "registered" as const : "linked" as const,
        canReview: registered && m.scopeProjectId === anchor,
        failed: states[i*2].get("failed") === true || binding.get("errorStage") === "discovery",
      };
    });
    const rules = { ...initialCodes, ...binding.get("departmentCodes") };
    const impacts = await inspectEntries(tx, root, inventory, hash);
    const rows: PlanRow[] = proposals(mappings, projects, portfolio.areas, rules).map((p,i) => {
      const impact = impacts.get(p.job)!;
      if (p.kind !== "project") {
        impact.eligible = 0; impact.eligibleSeconds = 0;
      }
      if (p.action && (pendingJobs.has(p.job) || drafts.docs.some(doc => doc.id === p.target))) {
        delete p.action;
        p.status = "Review required";
        p.reason = "Review the pending project revision first. Publish or discard it before reconciling.";
      }
      if (p.target && inventory[i].scopeProjectId !== "time-" + key(account,p.job) &&
          inventory[i].scopeProjectId !== p.target) {
        delete p.action;
        p.status = "Mapping conflict"; p.reason = "This source has a different historical reporting destination. Review it separately.";
      }
      if ((mappings[i].canReview && (states[i*2+1].get("recorded") ?? 0) !== impact.seconds) || impact.conflicts) {
        delete p.action;
        p.status = "Mapping conflict"; p.reason = "Reconcile source totals and corrections in Time Allocation first.";
      }
      return { ...p, impact };
    });
    for (const child of rows) {
      if (child.kind === "project" && child.action && rows.some(parent => parent.kind === "engagement" && parent.family === child.family && !parent.action && parent.status !== "Already linked")) {
        delete child.action;
        child.status = "Parent needed";
        child.reason = "Resolve the parent work order conflict before confirming this delivery project.";
      }
    }
    const snapshot = { rows, rules, canManage, version: hash.digest("hex") };
    if (!change) return snapshot;
    if (change.version !== snapshot.version || (binding.get("expires") ?? 0) > now()) return conflict();
    const stamp = new Date(now()).toISOString();
    let revision = meta.revision;
    if ("code" in change) {
      if (!portfolio.areas.some(a => a.id === change.area)) return conflict();
      tx.update(binding.ref, { ["departmentCodes." + change.code]: change.area });
      timeAudit(tx, root, who.subject, change.code, "time-department-rule-reviewed", ++revision, stamp);
      tx.update(root, { revision });
      return snapshot;
    }
    const selected = rows.filter(p => change.jobs.includes(p.job));
    if (selected.length !== change.jobs.length || selected.some(p => !p.action || !p.target || p.parentJob && !change.jobs.includes(p.parentJob))) return conflict();
    const ready = selected.filter(p => p.action === "prepare");
    const manager = portfolio.directory.find(person => person.active && person.id === change.manager);
    if (ready.length && !manager) throw Error("Invalid project manager");
    const views = ready.length ? await tx.getAll(...ready.map(p => root.collection("projectViews").doc(p.target!))) : [];
    const graph = new Map(projects.map(p => [p.id, p.delivery]));
    const prepared = ready.map((p,i) => {
      const source = byId.get(p.target!)!;
      if (!source.timeAnchorOnly || source.createdBy !== timeSystemActor || source.published || source.delivery ||
        !legacy.has(source.id) && views[i].get("timeAnchorOnly") !== true || views[i].get("published") !== false || views[i].get("tenantId") !== tenant || views[i].get("lifetimeSeconds") !== 0)
        return conflict();
      const { timeAnchorOnly: _flag, ...base } = source;
      const draft: Project = { ...base, name: p.name, workOrderReference: p.code, updatedBy: who.subject, updatedAt: stamp,
        delivery: { structure: 3, kind: p.kind!, type: "hourly", managerIds: [manager!.id], teamIds: [],
          ...(p.kind === "project" && { parentId: p.parentId!, areaId: p.areaId! }) } };
      graph.set(draft.id, draft.delivery);
      return draft;
    });
    // An unrelated legacy orphan must not stop reconciliation of a valid
    // family. Check the entire connected component of every changed project,
    // including existing children and ancestors, without editing other trees.
    const touched = new Set(selected.map(row => row.target!));
    let previousSize = -1;
    while (previousSize !== touched.size) {
      previousSize = touched.size;
      for (const [id, node] of graph) {
        const parent = node?.parentId;
        if (parent && (touched.has(id) || touched.has(parent))) {
          touched.add(parent);
          touched.add(id);
        }
      }
    }
    checkDeliveryStructure(new Map([...graph].filter(([id]) => touched.has(id))));
    const classifiedJobs: string[] = [];
    for (const p of selected) {
      if (!p.action || !p.target || p.parentJob && !change.jobs.includes(p.parentJob)) return conflict();
      const ref = timeMapping(root, account, p.job);
      if (p.action !== "acknowledge" && p.kind === "project") {
        tx.create(root.collection("timeHistoricalClassifications").doc(ref.id), {
          cutoff: binding.readTime, total: p.impact.total, examined: 0, classified: 0, unchanged: 0, conflicts: 0, seconds: 0, done: false,
        });
        classifiedJobs.push(p.job);
      }
      tx.update(ref, { projectId: p.target, reviewedAttribution: true, acceptedName: p.original });
      timeAudit(tx, root, who.subject, p.target, "time-reconciled-" + p.action, ++revision, stamp);
    }
    for (const draft of prepared) {
      tx.set(root.collection("projects").doc(draft.id), draft);
      tx.set(root.collection("projectViews").doc(draft.id), projectView(draft, 0));
    }
    tx.update(root, { revision });
    return { ...snapshot, classifiedJobs };
  }, change ? { maxAttempts: 2 } : { readOnly: true });
}
