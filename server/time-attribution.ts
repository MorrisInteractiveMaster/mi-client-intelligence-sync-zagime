import { key } from "./firestore-store";
import { safeId } from "./contracts";
import { timeCatalogLimit } from "./time-client";
import type { TimeMappingRecord } from "./time-catalog";
import type { DocumentReference, Transaction } from "firebase-admin/firestore";

export type ReportingAnchors = Map<string, string[]>;

/** Read-time reporting destinations. The original ledger anchors remain intact. */
export async function reportingAnchors(tx: Transaction, root: DocumentReference, ids: readonly string[]): Promise<ReportingAnchors> {
  if (!ids.length) return new Map();
  const mappings = await tx.get(root.collection("timeMappings").where("reviewedAttribution", "==", true).limit(timeCatalogLimit + 1));
  if (mappings.size > timeCatalogLimit) throw Error("Time catalog capacity exceeded");
  const owners = new Map<string, string>();
  const selfAnchors = new Set<string>();
  for (const doc of mappings.docs) {
    const m = doc.data() as TimeMappingRecord;
    const identity = key(m.account, m.jobcodeId);
    const anchor = "time-" + identity;
    if (doc.id !== identity || !m.catalog) throw Error("Invalid reporting summary");
    const project = safeId(m.projectId);
    if (m.scopeProjectId === project) {
      // Enrolled legacy jobs can share one project ledger. It already contributes
      // once via the default self attribution, irrespective of job count.
      selfAnchors.add(project);
      continue;
    }
    if (m.scopeProjectId !== anchor || owners.has(anchor)) throw Error("Invalid reporting summary");
    owners.set(anchor, project);
  }
  for (const id of selfAnchors) if (owners.has(id)) throw Error("Invalid reporting summary");
  const result = new Map(ids.map(id => [id, owners.has(id) ? [] as string[] : [id]]));
  for (const [anchor, owner] of owners) result.get(owner)?.push(anchor);
  return result;
}
