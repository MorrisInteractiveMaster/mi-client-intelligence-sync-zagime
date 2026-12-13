import test from "node:test";
import assert from "node:assert/strict";
import { inspectDeliverySnapshot } from "../scripts/inspect-delivery-snapshot";
import { deliveryDefaults } from "../src/projects/delivery";

test("compatibility diagnostics retain recorded time and identities across a project-only upgrade", () => {
  const fixture = {
    projects: [{ id: "root", schemaVersion: 2 }, { id: "child", schemaVersion: 2 }],
    timeMappings: [{ account: "fixture", jobcodeId: "123", projectId: "root" }],
    rawTime: [{ record: { id: "entry", seconds: 3600, revision: "1", sourceWorkOrderId: "123" } }],
    allocationHeads: [{ sourceId: "entry", portions: [{ projectId: "child", seconds: 1200 }] }],
  };
  const before = inspectDeliverySnapshot(fixture);
  const after = inspectDeliverySnapshot({ ...fixture, projects: [
    fixture.projects[0], { ...fixture.projects[1], delivery: { ...deliveryDefaults, parentId: "root" } },
  ] });
  assert.equal(before.sourceIdentityDigest, after.sourceIdentityDigest);
  assert.equal(after.recordedSeconds, 3600);
  assert.equal(after.automaticSeconds, null);
  const enriched = { ...fixture, allocationHeads: [],
    timeMappings: [{ ...fixture.timeMappings[0], reviewedAttribution:true,
      sourceJob:{ name:"WO91-HLTH.2 – Advice", id:"123", active:true, missing:false }, aliases:["WO91.1 Advisory"] }],
    automaticTimeAllocations:[{ sourceId:"entry", account:"fixture", jobcodeId:"123", projectId:"root", sourceRevision:"1", seconds:3600 }] };
  const report = inspectDeliverySnapshot(enriched);
  assert.equal(report.automaticSeconds,3600);
  assert.equal(report.remainingSeconds,0);
  assert.equal(report.catalogue[0].previousCode,"WO91.1");
  assert.equal(report.catalogue[0].area,"health");
  assert.equal(report.sourceIdentityDigest,before.sourceIdentityDigest);
  assert.equal(inspectDeliverySnapshot({...enriched,allocationHeads:fixture.allocationHeads}).remainingSeconds,2400);
  assert.throws(() => inspectDeliverySnapshot({...enriched,automaticTimeAllocations:enriched.automaticTimeAllocations.concat(enriched.automaticTimeAllocations)}), /classification/);
  assert.equal(after.unallocatedSeconds, 2400);
  assert.throws(() => inspectDeliverySnapshot({ ...fixture, rawTime: [
    { record: { ...fixture.rawTime[0].record, seconds: 1100 } },
  ] }), /corrected source duration/);
});
