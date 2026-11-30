import assert from "node:assert/strict";
import test from "node:test";
import { qboStorageFailure } from "./qbo-diagnostics";

test("QBO storage diagnostics emit only allowlisted classifications and operation names", t => {
  const log = t.mock.method(console, "info", (_message: string) => {});
  const cases = [
    [7, "permission-denied"],
    ["ABORTED", "transaction-conflict"],
    [3, "invalid-document-data"],
    ["firestore/deadline-exceeded", "storage-timeout"],
    [9, "failed-precondition"],
    [14, "storage-unavailable"],
  ] as const;
  for (const [code] of cases) {
    const error = Object.assign(new Error("sensitive raw storage response"), { code, details: "private invoice contents" });
    assert.equal(qboStorageFailure("binding-finalization", error), true);
  }
  assert.equal(qboStorageFailure("binding-finalization",
    new Error('Value for argument "data" is not a valid Firestore document. Private field contents')), true);
  assert.equal(qboStorageFailure("binding-finalization", Error("Forbidden")), false);
  assert.equal(qboStorageFailure("binding-finalization", { code: "untrusted-error-code" }), false);
  assert.deepEqual(log.mock.calls.map(call => JSON.parse(call.arguments[0])), [
    ...cases.map(([, classification]) => ({ event: "qbo_storage", operation: "binding-finalization", classification })),
    { event: "qbo_storage", operation: "binding-finalization", classification: "invalid-document-data" },
  ]);
});
