import type { DocumentReference } from "firebase-admin/firestore";
import { key } from "../server/firestore-store";
import { sourceRecordId } from "../server/contracts";
import { portfolioRef } from "../server/portfolio";
import { reconcileTimeCatalog, type CatalogJob } from "../server/time-catalog";
import { newPortfolio } from "../src/projects/portfolio";
import { timeProjectTotal } from "../server/time-totals";
import { timeDetailsRef } from "../server/time-details";

export const inventory = ["WO1267-GEN — Regular Consulting", "WO1267-HR.1 — HR Policy Review",
  "WO1267-HLTH.1 — Health Consulting", "WO1267-HLTH.2 — Advisory Health Department", "WO1267-CFW.1 — CFW Consulting",
  "WO1267-DSHBRD — Dashboard Development", "WO1268-GEN — Finance Department Advisory Support",
  "WO1268-FIN.1 — Financial Consulting", "WO1268-FIN.2 — FMB/FNFA Certification", "WO1411 — 2 Day Facilitated Session & Org Review"];

export async function seedInventory(root: DocumentReference, count = 67) {
  if (!root.id.startsWith("synthetic-") || !process.env.FIRESTORE_EMULATOR_HOST) throw Error("Emulator only");
  const account = "97", parent = "71", catalog = key("quickbooks-time-customer", account, parent);
  const anchor = (job:string) => "time-" + key(account,job);
  const ref = root.collection("timeRuns").doc(catalog);
  const portfolio = (await portfolioRef(root).get()).get("portfolio") ?? newPortfolio();
  portfolio.directory.push({ id: "consultant", name: "Jamie Parker", active: true, role:"Lead", projectIds:[], order:0,
    responsibility:"", internalContact:"", publicContact:"", areaId:"hr", visible:false });
  await portfolioRef(root).set({portfolio});
  await ref.set({ customerBound: true, run: "demo", expires: Date.now() + 100000, status:"running" }, {merge:true});
  const jobs: CatalogJob[] = inventory.map((name,i) => ({name, active:true, parentId:parent, id:String(801+i), metadata:{state:"no-match"}}));
  const discover = () => reconcileTimeCatalog(root.firestore, root, account, catalog, jobs, "demo", Date.now, new AbortController().signal);
  jobs[0].name = "WO1267 – Regular Consulting";
  const added = await discover();
  jobs[0].name = inventory[0];
  await discover();
  await ref.update({run:null, expires:0, status:"complete"});
  const batch = root.firestore.batch();
  const rawIds: string[] = [];
  for (let i=0; i<count; i++) {
    const job = i === 0 ? "801" : "802";
    const externalId = String(8100 + i), id = sourceRecordId("quickbooks-time",account, externalId);
    const source = root.collection("rawTime").doc(id);
    const modifiedAt = "2026-11-14T16:00:00.000Z";
    batch.set(source,{schemaVersion:2, source:"quickbooks-time", sourceCompanyId:account, scopeProjectId:anchor(job),
      externalId, modifiedAt, deleted:false, record:{id, tenantId:root.id, revision:"v1", sourceWorkOrderId:job, seconds:901,
      date:"2026-11-" + String(i%13+1).padStart(2,"0"), description:"QuickBooks Time", sourcePersonId:""}});
    batch.set(timeDetailsRef(source,"v1"), { provider:"quickbooks-time", sourceRevision:"v1", sourceModifiedAt:modifiedAt,
      observedAt:modifiedAt, retrievedVia:"scoped-sync", personId:String(40+i%2), consultantName:i%2?"Jamie Parker":"Morgan Lee", notes:"Policy review and planning" });
    rawIds.push(id);
  }
  for (const job of ["801","802"]) for (const period of ["2026-11","lifetime"]) {
    batch.set(timeProjectTotal(root,anchor(job), period),{recorded:(job==="801"?1:count-1)*901,allocated:0});
  }
  await batch.commit();
  return {account, parent, catalog, ref, added, anchor, jobs, discover, rawIds};
}
