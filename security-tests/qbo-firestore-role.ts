import type { Firestore } from "firebase-admin/firestore";

const permissions = new Set([
  "datastore.databases.get",
  "datastore.databases.getMetadata",
  "datastore.entities.create",
  "datastore.entities.get",
  "datastore.entities.list",
  "datastore.entities.update",
]);

const reads: Record<string, string[]> = {
  getDatabase: ["datastore.databases.getMetadata"],
  beginTransaction: ["datastore.databases.get"],
  rollback: ["datastore.databases.get"],
  getDocument: ["datastore.entities.get"],
  batchGetDocuments: ["datastore.entities.get"],
  runQuery: ["datastore.entities.get", "datastore.entities.list"],
  runAggregationQuery: ["datastore.entities.get", "datastore.entities.list"],
  listDocuments: ["datastore.entities.get", "datastore.entities.list"],
  listCollectionIds: ["datastore.entities.list"],
};

type Write = {
  delete?: string;
  update?: { name?: string; fields?: Record<string, unknown> };
  transform?: unknown;
  currentDocument?: { exists?: boolean; updateTime?: unknown };
};
type RpcRequest = { writes?: Write[] };
type EmulatorRpc = {
  request(method: string, payload: RpcRequest, ...options: unknown[]): Promise<unknown>;
  requestStream(method: string, bidirectional: boolean, payload: RpcRequest, ...options: unknown[]): Promise<unknown>;
};

// Intercept the Admin SDK RPCs before the emulator sees them. The emulator
// executes the real transaction and enforces its normal preconditions.
export function restrictQboFirestore(db: Firestore) {
  const transport = db as unknown as EmulatorRpc;
  const request = transport.request.bind(transport);
  const requestStream = transport.requestStream.bind(transport);
  const denied: string[] = [];
  let failInvalidation = false;
  function requirePermissions(required: string[]) {
    for (const permission of required) {
      if (permissions.has(permission)) continue;
      denied.push(permission);
      throw Object.assign(new Error("Permission denied by the simulated production role"), { code: 7 });
    }
  }
  function authorize(method: string, payload: RpcRequest) {
    if (method === "deleteDocument") requirePermissions(["datastore.entities.delete"]);
    if (method !== "commit" && method !== "batchWrite") {
      requirePermissions(Object.hasOwn(reads, method) ? reads[method] : ["unapproved-rpc:" + method]);
      return;
    }
    const writes = payload.writes ?? [];
    if (!writes.length) requirePermissions(["datastore.databases.get"]);
    for (const write of writes) {
      if (write.delete !== undefined) requirePermissions(["datastore.entities.delete"]);
      if (!write.update && !write.transform) requirePermissions(["unapproved-write"]);
      if (write.currentDocument?.exists === false) requirePermissions(["datastore.entities.create"]);
      else if (write.currentDocument?.exists === true || write.currentDocument?.updateTime)
        requirePermissions(["datastore.entities.update"]);
      else requirePermissions(["datastore.entities.create", "datastore.entities.update"]);
    }
    if (failInvalidation && writes.some(write =>
      write.update?.name?.endsWith("/invoiceIntegration/mirror") && write.update.fields?.invalidated)) {
      failInvalidation = false;
      throw Object.assign(new Error("Simulated storage rejection for the entire commit"), { code: 7 });
    }
  }
  transport.request = async (method, payload, ...options) => {
    authorize(method, payload);
    return request(method, payload, ...options);
  };
  transport.requestStream = async (method, bidirectional, payload, ...options) => {
    authorize(method, payload);
    return requestStream(method, bidirectional, payload, ...options);
  };
  return { denied, failNextInvalidation: () => { failInvalidation = true; } };
}
