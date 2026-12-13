import type { Delivery } from "./delivery";
import type { ServiceArea } from "./portfolio";
import type { TimeMapping } from "./time";

export const initialCodes: Record<string, string> = { HR: "hr", HLTH: "health", CFW: "cfw", FIN: "finance" };
export type ProjectKind = "engagement" | "project";
export type Recognition = {
  original: string; code: string; family: string; suffix?: string; departmentCode?: string;
  sequence?: string; kind?: ProjectKind; name: string; areaId?: string;
  recognition: "standard" | "legacy" | "unknown" | "department-needed"; reason?: string;
};

/** Prefix only. Descriptions and provider ancestry are never identity keys. */
export function recognizeWorkOrder(original: string, codes: Record<string, string> = initialCodes): Recognition {
  const value = original.trim().replace(/[‐‑‒–—−]/g, "-");
  const familyMatch = /^WO\s*(\d{1,16})(?=$|[\s.:-])/i.exec(value);
  if (!familyMatch) return { original, family: "", code: "", name: original.trim(), recognition: "unknown", reason: "No standard work order prefix." };
  const family = "WO" + familyMatch[1];
  const tail = value.slice(familyMatch[0].length);
  const suffix = /^\s*-\s*([A-Za-z][A-Za-z0-9]{0,15})(?:\s*\.\s*(\d{1,10}))?(?=$|[\s:-])/i.exec(tail);
  const department = suffix?.[1].toUpperCase();
  const sequence = suffix?.[2];
  const legacy = /^\.(\d+)(?=$|[\s:-])/.exec(tail);
  const legacyCode = family + (legacy ? "." + legacy[1] : "");
  const describe = (offset: number) => tail.slice(offset).replace(/^[\s:·-]+/, "").trim();
  if (!suffix || !department || (department === "GEN" && sequence) ||
      (!sequence && department !== "GEN" && department !== "DSHBRD" && !Object.hasOwn(codes, department) && /\s+-\s+/.test(value))) {
    return { original, family, code: legacyCode, name: describe(legacy?.[0].length ?? 0) || legacyCode,
      recognition: "legacy", reason: "Keep the source identity. Confirm its reporting hierarchy individually." };
  }
  const classification = department + (sequence ? "." + sequence : "");
  const code = family + "-" + classification;
  const base = { original, code, family, suffix: classification, name: describe(suffix[0].length) || code };
  if (department === "GEN") return { ...base, kind: "engagement", recognition: "standard" };
  const areaId = Object.hasOwn(codes, department) ? codes[department] : undefined;
  return { ...base, departmentCode: department, sequence, kind: "project", areaId,
    recognition: areaId ? "standard" : "department-needed", ...(!areaId && { reason: "Confirm a reusable department rule for " + department + "." }) };
}

export type PlanStatus = "Ready" | "Already linked" | "New project" | "Rename detected" | "Department needed" | "Parent needed" | "Mapping conflict" | "Review required";
export interface Proposal extends Recognition {
  job: string; status: PlanStatus; previous?: string; existing?: string; currentParent?: string; currentArea?: string;
  published?: boolean; target?: string; parent?: string; department?: string; parentId?: string; parentJob?: string;
  action?: "prepare" | "link" | "acknowledge"; linked: boolean;
}
type Candidate = { id: string; name: string; delivery?: Delivery; workOrderReference?: string; published: boolean; status: string; timeAnchorOnly?: boolean };
const exact = (s: string) => s.normalize("NFKC").trim().toUpperCase();

export function proposals(mappings: TimeMapping[], projects: Candidate[], areas: ServiceArea[], custom?: Record<string, string>) {
  const rules = { ...initialCodes, ...custom };
  const plan: Proposal[] = mappings.map(m => {
    const p = recognizeWorkOrder(m.sourceName ?? "", rules);
    return { ...p, job: m.jobcodeId, previous: m.aliases?.at(-1), status: "Review required", linked: m.mappingState === "linked" };
  });
  const byId = new Map(projects.map(p => [p.id, p]));
  const mappingsByJob = new Map(mappings.map(m => [m.jobcodeId, m]));
  const stop = (p: Proposal, status: PlanStatus, reason: string) => {
    delete p.action; p.status = status; p.reason = reason;
  };
  const evaluate = (p: Proposal) => {
    const m = mappingsByJob.get(p.job)!;
    const current = byId.get(m.projectId);
    const candidates = projects.filter(project => !project.timeAnchorOnly && project.id !== m.anchorId && (
      project.delivery?.pendingTimeJobcodeId === p.job || project.delivery?.workOrderIds?.includes(p.job) ||
      p.kind && (recognizeWorkOrder(project.workOrderReference || project.name, rules).code === p.code ||
        exact(project.name) === exact(p.name))));
    const existing = p.linked || current?.delivery ? current : candidates.length === 1 ? candidates[0] : undefined;
    p.target = existing?.id ?? m.anchorId;
    p.existing = existing?.name;
    p.published = existing?.published;
    p.currentParent = byId.get(existing?.delivery?.parentId ?? "")?.name;
    p.currentArea = areas.find(area => area.id === existing?.delivery?.areaId)?.name;
    p.department = areas.find(area => area.id === p.areaId)?.name;
    const parent = plan.find(other => other.family === p.family && other.kind === "engagement");
    if (p.kind === "project" && parent) {
      p.parent = parent.existing ?? parent.name;
      p.parentId = parent.target;
      if (parent.action && parent.action !== "acknowledge") p.parentJob = parent.job;
    }
    if (p.code && plan.some(other => other !== p && other.code === p.code))
      return stop(p, "Mapping conflict", "The same code appears on different source IDs. Review both identities separately.");
    if (m.failed || m.sourceState !== "active")
      return stop(p, "Review required", "Inactive, missing or incomplete source. Keep protected history.");
    if (!p.kind) return stop(p, p.linked ? "Already linked" : "Review required", p.reason!);
    if (p.kind === "project" && !p.department)
      return stop(p, "Department needed", "Choose a department for " + p.departmentCode + ".");
    if (p.kind === "project" && (!parent?.target || !parent.action && parent.status !== "Already linked"))
      return stop(p, "Parent needed", "Review the " + p.family + "-GEN parent first.");
    if (!p.linked && (candidates.length > 1 || current?.delivery && candidates.length ||
        mappings.some(other => other.jobcodeId !== p.job && (other.projectId === p.target ||
          (other.aliases ?? []).some(label => recognizeWorkOrder(label, rules).code === p.code)))))
      return stop(p, "Mapping conflict", "Check possible duplicates and prior source IDs before choosing an existing project.");
    if (existing && (existing.status === "closed" || existing.status === "cancelled" ||
        existing.delivery?.kind !== p.kind || existing.delivery.parentId !== p.parentId || existing.delivery.areaId !== p.areaId ||
        existing.delivery.pendingTimeJobcodeId && existing.delivery.pendingTimeJobcodeId !== p.job))
      return stop(p, "Mapping conflict", "The suggested hierarchy differs from the existing project. Review its setup before linking.");
    if (p.linked) {
      if (!existing) return stop(p, "Review required", "Review the missing destination before confirming.");
      // Enrolled pre-catalogue links may point at a real project without
      // a reviewed classification. Keep that exact project and source anchor.
      if (!m.reviewed) {
        p.status = p.previous ? "Rename detected" : "Ready";
        p.action = "link";
        p.reason = "Confirm the existing association for staff classification. Source and project IDs stay unchanged.";
        return;
      }
      if (p.previous && m.acceptedName !== p.original) {
        p.status = "Rename detected"; p.action = "acknowledge";
      } else p.status = "Already linked";
      return;
    }
    if (!m.canReview || !p.target || p.name.length > 200 || (current && !current.delivery && !current.timeAnchorOnly))
      return stop(p, "Review required", "Confirm this existing source and project individually.");
    p.action = existing ? "link" : "prepare";
    p.status = p.previous ? "Rename detected" : existing ? "Ready" : "New project";
  };
  for (const kind of ["engagement", "project", undefined]) {
    const rows = plan.filter(p => p.kind === kind);
    for (const row of rows) evaluate(row);
    for (const row of rows) if (row.target && rows.some(other => other !== row && other.target === row.target) && !row.linked)
      stop(row, "Mapping conflict", "Multiple work orders suggest the same project.");
  }
  return plan;
}

export type Impact = { seconds: number; automatic: number; manual: number; split: number; eligible: number; total: number; conflicts: number; eligibleSeconds: number };
export type PlanRow = Proposal & { impact: Impact };
export type Reconciliation = { version: string; rows: PlanRow[]; rules: Record<string, string>; canManage: boolean };
