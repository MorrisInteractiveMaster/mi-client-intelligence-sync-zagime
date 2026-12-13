import test from "node:test";
import assert from "node:assert/strict";
import { firebaseRuntime } from "../server/firebase";
import { ProjectStore } from "../server/project-workspace";
import { seedProjectSynthetic } from "../server/project-operator";
import { TimeClient } from "../server/time-client";
import { TimeSync } from "../server/time-sync";
import { reconcileTimeCatalog, type CatalogJob } from "../server/time-catalog";
import { timeProjectTotal } from "../server/time-totals";
import { sourceRecordId } from "../server/contracts";
import { key } from "../server/firestore-store";
import { restrictQboFirestore } from "./qbo-firestore-role";
import { seedInventory } from "./reconciliation-fixture";

test("Enrolled catalogue → reviewed family → private drafts → resumable classification under the six-permission role", async () => {
  const runtime = firebaseRuntime("emulator","demo-mi-security","mi-client-staging");
  const tenant = "synthetic-reconciliation", root = runtime.db.collection("tenants").doc(tenant);
  const who = { subject:"time-operator", staffTenantId:tenant, corporatePolicy:true, issuer:"test", audience:"test",
    expiresAt:Date.now()+100000, disabled:false, revoked:false };
  try {
    await seedProjectSynthetic(runtime.db, tenant, true);
    const guard = restrictQboFirestore(runtime.db);
    const {account,parent,anchor,added,rawIds,jobs,discover,ref} = await seedInventory(root);
    const store = new ProjectStore(runtime.db, "time-operator");
    const service = new TimeSync(store, { tenant, account, customerParentId:parent, admin:who.subject, from:"2026-01-01",
      userId:"42", clientUrl:"fixture" }, new TimeClient(async () => { throw Error("No provider calls"); }));
    const plan = () => service.reconcile(tenant,who);
    const before = await plan();
    assert.equal(added,10);
    assert.equal(before.rows.length,10);
    assert.equal(before.rows.find(r=>r.job==="801")?.previous, "WO1267 – Regular Consulting");
    assert.equal(before.rows.find(r=>r.job==="806")?.status,"Department needed");
    assert.equal(before.rows.find(r=>r.job==="810")?.status,"Review required");
    assert.equal(before.rows.find(r=>r.job==="804")?.impact.total,0);
    assert.equal((await store.page(tenant,who,"projects",{month:"2026-11",limit:25,search:""})).projects?.length,2);
    const change = { version:before.version, jobs:["801","802"], manager:"consultant" };
    await assert.rejects(service.reconcile("synthetic-outside",who),/Forbidden/);
    await assert.rejects(service.reconcile(tenant,{...who,subject:"staff"},change),/Forbidden/);
    await assert.rejects(service.reconcile(tenant,{...who,corporatePolicy:false}),/Forbidden/);
    await assert.rejects(service.reconcile(tenant,who,{...change,jobs:["802"]}),/conflict/);
    const revision = root.collection("projectDrafts").doc("synthetic-delivery");
    await revision.set({ state:"draft", tenantId:tenant, projectId:revision.id, content:{delivery:{pendingTimeJobcodeId:"802"}} });
    const protectedPlan = await plan();
    assert.equal(protectedPlan.rows.find(p=>p.job==="802")?.action,undefined);
    await assert.rejects(service.reconcile(tenant,who,{...change,version:protectedPlan.version}),/conflict/);
    await revision.set({ state:"discarded", tenantId:tenant, projectId:revision.id });
    const head = root.collection("allocationHeads").doc(rawIds[1]);
    const split = {sourceRevision:"v1",revision:2,portions:[{projectId:"synthetic-planning",seconds:400},{projectId:"synthetic-delivery",seconds:501}]};
    await head.set(split);
    await assert.rejects(service.reconcile(tenant,who,change),/conflict/);
    const latest = await plan();
    assert.equal(latest.rows.find(p=>p.job==="802")?.impact.split,1);
    await service.reconcile(tenant, who, {version:latest.version,code:"DSHBRD",area:"miscellaneous"});
    const ready = await plan();
    const all = { ...change,version:ready.version,jobs:ready.rows.filter(p=>p.action).map(p=>p.job) };
    assert.equal(all.jobs.length,9);
    const applied = await service.reconcile(tenant,who,all);
    assert.equal(applied.classifiedJobs?.length,7);
    await assert.rejects(service.reconcile(tenant,who,all),/conflict/);
    assert.equal((await plan()).rows.filter(p=>p.action).length,0);
    const project = await root.collection("projects").doc(anchor("802")).get();
    assert.equal(project.get("delivery.parentId"),anchor("801"));
    assert.equal(project.get("delivery.areaId"),"hr");
    assert.equal(project.get("published"),false);
    assert.equal((await root.collection("projects").doc(anchor("806")).get()).get("delivery.areaId"),"miscellaneous");
    const batch = await service.applyHistoricalMapping(tenant,who,"802");
    assert.equal(batch.progress?.examined,60);
    const finish = await service.applyHistoricalMapping(tenant,who,"802");
    assert.equal(finish.progress?.done,true);
    assert.equal(finish.progress?.seconds,65*901);
    assert.equal((await service.applyHistoricalMapping(tenant,who,"802")).classified,0);
    assert.deepEqual((await head.get()).data(),split);
    for (const id of rawIds.slice(0,2)) assert.equal((await root.collection("automaticTimeAllocations").doc(id).get()).exists,false);
    assert.equal((await root.collection("automaticTimeAllocations").get()).size,65);
    assert.equal((await service.status(tenant,who,"2026-11")).recordedSeconds,67*901);
    jobs[1].name = "WO1267-FIN.9 — Reclassified";
    await ref.update({run:"demo",expires:Date.now()+90000});
    assert.equal(await discover(),0);
    await ref.update({run:null,expires:0});
    assert.equal((await plan()).rows.find(r=>r.job==="802")?.status,"Mapping conflict");
    assert.equal((await root.collection("timeMappings").doc(key(account,"802")).get()).get("projectId"),anchor("802"));
    assert.deepEqual(guard.denied,[]);
  } finally { await runtime.close(); }
});

test("reviewing enrolled legacy jobs keeps a shared project ledger readable and counted once", async () => {
  const runtime = firebaseRuntime("emulator", "demo-mi-security", "mi-client-staging");
  const tenant = "synthetic-legacy-attribution", root = runtime.db.collection("tenants").doc(tenant);
  const who = { subject: "time-operator", staffTenantId: tenant, corporatePolicy: true, issuer: "test", audience: "test",
    expiresAt: Date.now() + 100000, disabled: false, revoked: false };
  const account = "97", customerParentId = "71", catalog = key("quickbooks-time-customer", account, customerParentId);
  const parent = "synthetic-planning", delivery = "synthetic-delivery", month = "2026-11";
  try {
    await seedProjectSynthetic(runtime.db, tenant, true);
    const guard = restrictQboFirestore(runtime.db);
    const setup = runtime.db.batch();
    const run = root.collection("timeRuns").doc(catalog);
    setup.set(run, { customerBound: true, run: "legacy", expires: Date.now() + 90000 });
    const settings = { type: "hourly", structure: 3, managerIds: [], teamIds: [] };
    setup.update(root.collection("projects").doc(parent), { delivery: { ...settings, kind: "engagement" } });
    setup.update(root.collection("projects").doc(delivery), { delivery: { ...settings, kind: "project", parentId: parent, areaId: "hr" } });
    const jobs: CatalogJob[] = ["WO300-GEN", "WO300-HR.1", "WO300-HR.2"].map((name, index) =>
      ({ name, id: String(920 + index), parentId: customerParentId, active: true, metadata: { state: "no-match" } }));
    for (const [index, job] of jobs.entries()) {
      // Before customer enrolment, mappings held only the original project ID.
      setup.set(root.collection("timeMappings").doc(key(account, job.id)),
        { account, jobcodeId: job.id, projectId: index ? delivery : parent });
      if (!index) continue;
      const externalId = String(5000 + index), id = sourceRecordId("quickbooks-time", account, externalId);
      setup.set(root.collection("rawTime").doc(id), {
        schemaVersion: 2, source: "quickbooks-time", sourceCompanyId: account, scopeProjectId: delivery,
        externalId, modifiedAt: "2026-11-14T16:00:00.000Z", deleted: false,
        record: { id, tenantId: tenant, revision: "v1", sourceWorkOrderId: job.id, seconds: 601 * index,
          date: month + "-14", description: "QuickBooks Time", sourcePersonId: "" },
      });
    }
    for (const period of [month, "lifetime"]) setup.set(timeProjectTotal(root, delivery, period), { recorded: 1803, allocated: 0 });
    await setup.commit();
    assert.equal(await reconcileTimeCatalog(runtime.db, root, account, catalog, jobs, "legacy", Date.now, new AbortController().signal), 0);
    await run.update({ run: null, expires: 0 });
    const store = new ProjectStore(runtime.db, who.subject);
    const service = new TimeSync(store, { tenant, account, customerParentId, admin: who.subject, from: "2026-01-01",
      userId: "42", clientUrl: "fixture" }, new TimeClient(async () => { throw Error("No provider calls"); }));
    const preview = await service.reconcile(tenant, who);
    assert.ok(preview.rows.every(row => row.action === "link"));
    const result = await service.reconcile(tenant, who, { version: preview.version, jobs: jobs.map(job => job.id) });
    for (const job of result.classifiedJobs!) await service.applyHistoricalMapping(tenant, who, job);
    const page = await store.page(tenant, who, "projects", { month, limit: 25, search: "" });
    assert.equal(page.projects?.length, 2);
    const row = page.projects?.find(project => project.id === delivery);
    assert.equal(row?.seconds, 1803);
    assert.equal(row?.workOrderEffort?.lifetimeRecordedSeconds, 1803);
    assert.deepEqual(row?.pendingMappedEffort, { monthly: 1803, lifetime: 1803 });
    assert.equal((await service.status(tenant, who, month)).recordedSeconds, 1803);
    assert.deepEqual(guard.denied, []);
  } finally { await runtime.close(); }
});
