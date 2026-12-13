import test from "node:test";
import assert from "node:assert/strict";
import { proposals, recognizeWorkOrder } from "./reconciliation";
import { newPortfolio } from "./portfolio";
import type { TimeMapping } from "./time";
const cases = [
 ["WO1267-GEN", "engagement", undefined], ["WO1268-GEN","engagement",undefined],
 ["WO1267-HR.1","project","hr"], ["WO1267-HLTH.1","project","health"],
 ["WO1267-HLTH.2","project","health"], ["WO1267-CFW.1","project","cfw"],
 ["WO1268-FIN.1","project","finance"], ["WO1268-FIN.2","project","finance"],
] as const;
for (const [code, kind, areaId] of cases) test("Time recognizes " + code, () => {
  const label = "  " + code.toLowerCase().replace("-", " — ").replace(".", " . ") + " · Review  ";
  const parsed = recognizeWorkOrder(label);
  assert.equal(parsed.original, label);
  assert.equal(parsed.kind, kind);
  assert.equal(parsed.areaId, areaId);
  assert.equal(parsed.code, code);
  assert.equal(parsed.sequence, code.split(".")[1]);
});
test("Unapproved suffixes, legacy references and narrative mentions do not invent departments or parents", () => {
  assert.equal(recognizeWorkOrder("WO1267-DSHBRD").recognition, "department-needed");
  assert.equal(recognizeWorkOrder("WO1267-DSHBRD", { DSHBRD:"systems" }).areaId, "systems");
  assert.equal(recognizeWorkOrder("WO300-NEW.2").recognition,"department-needed");
  for (const label of ["WO1411", "WO1267.1 HR Policy Review", "WO1267 – Regular Consulting", "Other WO1267-GEN", "WO123-HR.1.2"]) {
    assert.equal(recognizeWorkOrder(label).kind, undefined);
  }
});
const mock = (sourceName: string, id: string): TimeMapping => ({ jobcodeId:id, sourceName, projectId:id, anchorId:id,
  canReview:true, sourceState:"active", mappingState:"registered" });
test("Missing parent, duplicates, recreated aliases, and conflicting matching projects require review", () => {
  const parent = mock("WO101-GEN", "1");
  const job = mock("WO101-FIN.4 - Analysis", "2");
  const { areas } = newPortfolio();
  assert.equal(proposals([job], [], areas)[0].status, "Parent needed");
  const result = proposals([parent, job, mock("wo101–fin.4", "3")], [], areas);
  assert.ok(result.slice(1).every(row => row.status === "Mapping conflict" && !row.action));
  const renamed = { ...mock("WO101-FIN.5", "4"), aliases:[job.sourceName!] };
  assert.equal(proposals([parent,job,renamed], [], areas)[1].status,"Mapping conflict");
  const delivery = { kind:"project" as const, parentId:"1", areaId:"finance", managerIds:[], teamIds:[], type:"hourly" as const };
  const project = { id:"reviewed", name:"Analysis", status:"planned", published:false, delivery };
  assert.equal(proposals([parent,job], [project], areas)[1].action,"link");
  assert.equal(proposals([parent,job], [project, {...project,id:"other"}], areas)[1].action,undefined);
  const legacy = proposals([parent,{...job,projectId:"reviewed",mappingState:"linked",reviewed:false}], [project], areas)[1];
  assert.equal(legacy.target,"reviewed");
  assert.equal(legacy.action,"link");
  assert.equal(legacy.parentJob,"1");
  assert.equal(proposals([parent,{...job,projectId:"reviewed",mappingState:"linked",reviewed:true}], [project], areas)[1].status,"Already linked");
});
