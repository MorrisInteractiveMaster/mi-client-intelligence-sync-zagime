import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { firebaseRuntime } from "../server/firebase";
import { ProjectStore } from "../server/project-workspace";
import { reviewProjectDeletion } from "../server/project-deletion";
import { seedProjectSynthetic } from "../server/project-operator";
import { portfolioRef } from "../server/portfolio";
import { newPortfolio } from "../src/projects/portfolio";
import { restrictQboFirestore } from "./qbo-firestore-role";
import type { VerifiedIdentity } from "../server/contracts";
import type { Delivery } from "../src/projects/delivery";

test("restricted IAM erases an unused parent and delivery project, cleans private links and fences creation retries", async () => {
  const runtime = firebaseRuntime("emulator", "demo-mi-security", "mi-client-staging");
  const tenant = "synthetic-deletion-lifecycle";
  const root = runtime.db.collection("tenants").doc(tenant);
  const now = Date.parse("2026-11-20T16:00:00Z");
  const owner: VerifiedIdentity = { subject: "owner", staffTenantId: tenant, corporatePolicy: true,
    issuer: "fixture", audience: "fixture", disabled: false, revoked: false, expiresAt: now + 60000 };
  const store = new ProjectStore(runtime.db, owner.subject);
  const review = (id: string) => reviewProjectDeletion(store, tenant, owner, id);
  const remove = (id: string, name: string, expectedRevision: number) =>
    reviewProjectDeletion(store, tenant, owner, id, { name, expectedRevision });
  const month = "2026-11";
  const list = async (search = "") => (await store.page(tenant, owner, "projects", { month, limit: 25, search })).projects!;
  const content = (name: string, delivery: Delivery) => ({
    name, status: "planned", progress: 0, description: "", internalNotes: "Never preserve me",
    workOrderReference: "Practice only", plan: { basis: "fixed", targetSeconds: 0 }, delivery,
  });
  const parent: Delivery = { managerIds: ["lead"], teamIds: [], type: "hourly", structure: 3, kind: "engagement" };
  const prepare = (name: string, delivery = parent) => {
    const idempotency = now + "-" + randomUUID();
    return () => store.save(tenant, owner, content(name, delivery), { idempotency }, now);
  };
  try {
    await seedProjectSynthetic(runtime.db, tenant, true);
    const role = restrictQboFirestore(runtime.db);
    const portfolio = newPortfolio();
    portfolio.directory.push({ id: "lead", name: "Alex", role: "", responsibility: "", internalContact: "",
      publicContact: "", projectIds: ["synthetic-delivery"], active: true, visible: true, areaId: "hr", order: 0 });
    await portfolioRef(root).set({ portfolio });
    const before = await list();
    const newParent = prepare("Rehearsal parent");
    const { id: parentId } = await newParent();
    const original = await review(parentId);
    const newChild = prepare("Rehearsal delivery", { ...parent, kind: "project", parentId, areaId: "hr" });
    const { id: childId } = await newChild();
    await assert.rejects(remove(parentId, original.name, original.revision), /Revision conflict/);
    const blocked = await review(parentId);
    assert.deepEqual(blocked.blockers, ["Child projects"]);
    assert.deepEqual(blocked.children, [{ id: childId, name: "Rehearsal delivery", draft: false }]);
    assert.equal((await remove(parentId, blocked.name, blocked.revision)).deleted, undefined);
    assert.equal((await list("Rehearsal")).length, 2);

    portfolio.directory[0].projectIds.push(childId);
    portfolio.placements.push({ id: childId, areaId: "hr", engagementId: "", leadId: "lead", teamIds: [],
      start: "", target: "", attention: "Private rehearsal", publishDates: false, archived: false });
    await portfolioRef(root).set({ portfolio });
    const child = await review(childId);
    assert.deepEqual(child.blockers, []);
    assert.equal(child.parent, original.name);
    assert.equal(child.department, "HR");
    assert.equal(child.code, "Practice only");
    assert.equal(child.directoryLinks, 1);
    assert.equal(child.placement, true);
    await assert.rejects(remove(childId, child.name.toLowerCase(), child.revision), /Revision conflict/);
    assert.equal((await remove(childId, child.name, child.revision)).deleted, true);
    const updatedPortfolio = (await store.portfolio(tenant, owner, undefined, month)).portfolio;
    assert.deepEqual(updatedPortfolio.placements, []);
    assert.deepEqual(updatedPortfolio.directory[0].projectIds, ["synthetic-delivery"]);
    assert.equal((await list()).some(project => project.delivery?.parentId === parentId), false);

    const cleared = await review(parentId);
    assert.deepEqual(cleared.blockers, []);
    assert.equal((await remove(parentId, cleared.name, cleared.revision)).deleted, true);
    assert.deepEqual(await list("Rehearsal"), []);
    assert.deepEqual(await list(), before);
    const preview = await store.report(tenant, owner, month, { mode: "draft" }, now);
    assert.equal(preview.projects.length, before.length);
    assert.doesNotMatch(JSON.stringify(preview), /Rehearsal/);
    for (const id of [childId, parentId]) {
      for (const collection of ["projects", "projectViews"])
        assert.deepEqual((await root.collection(collection).doc(id).get()).data(), { purged: true });
      await assert.rejects(store.detail(tenant, owner, id), /Forbidden/);
      await assert.rejects(review(id), /Forbidden/);
    }
    await assert.rejects(newParent(), /Revision conflict/);
    await assert.rejects(newChild(), /Revision conflict/);
    const events = await root.collection("audits").where("action", "==", "project-permanently-deleted").get();
    assert.equal(events.size, 2);
    assert.doesNotMatch(JSON.stringify(events.docs.map(doc => doc.data())), /Rehearsal|Never preserve|Practice/);

    const { id } = await prepare("Protected work")();
    await root.collection("invoiceIntegration").doc("connection").set({ setup: { binding: { links: { source: id } } } });
    assert.deepEqual((await review(id)).blockers, ["Invoice records or project links"]);
    await root.collection("invoiceIntegration").doc("connection").set({ disconnected: true });
    await root.collection("invoiceIntegration").doc("mirror").set({ rows: [{ projectIds: [id] }] });
    assert.deepEqual((await review(id)).blockers, ["Invoice records or project links"]);
    await root.collection("invoiceIntegration").doc("mirror").set({ invalidated: true });
    await root.collection("timeMappings").doc("time-job").set({ projectId: id, sourceJob: { name: "Work order" } });
    assert.deepEqual((await review(id)).workOrders, ["Work order"]);
    await root.collection("automaticTimeAllocations").doc("time").set({ parentId: id, seconds: 3600 });
    await root.collection("allocationRevisions").doc("revision").set({ annotations: { parentId: id } });
    await root.collection("rawTime").doc("entry").set({ scopeProjectId: id, deleted: true });
    await root.collection("projectDrafts").doc("draft-child").set({ tenantId: tenant, content: {
      name: "Pending reparenting", delivery: { parentId: id },
    } });
    const protectedWork = await review(id);
    assert.equal(protectedWork.children[0].draft, true);
    assert.deepEqual(protectedWork.blockers, ["Child projects", "QuickBooks Time mappings", "Imported source records",
      "Automatically classified time", "Manual allocations, splits or reporting history"]);
    assert.equal((await remove(id, protectedWork.name, protectedWork.revision)).deleted, undefined);
    assert.equal((await store.detail(tenant, owner, id)).project.name, protectedWork.name);
    assert.deepEqual(role.denied, []);
  } finally { await runtime.close(); }
});
