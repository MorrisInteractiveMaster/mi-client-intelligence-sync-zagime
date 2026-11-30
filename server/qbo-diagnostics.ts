import { qboDiscoveryMessages } from "../src/projects/qbo-discovery";

export class QboDiscoveryError extends Error {
  constructor(readonly code: keyof typeof qboDiscoveryMessages, readonly status = 503, readonly providerStatus?: number) {
    super(code);
  }
}

export function qboDiagnostic(stage: "verification" | "refresh" | "customer-page" | "binding" | "projects" | "disconnect", fields: {
  outcome: "ok" | "failed" | "retry";
  durationMs?: number;
  operation?: string;
  page?: number;
  examined?: number;
  code?: string;
  providerStatus?: number;
}) {
  console.info(JSON.stringify({ event: "qbo_discovery", stage, ...fields }));
}

export type QboStorageOperation = "read" | "approval" | "connect" | "claim" | "write" |
  "discovery-checkpoint" | "binding-finalization" | "token-rotation" | "sync" | "disconnect";

const storageClasses = new Map<string | number, string>([
  [7, "permission-denied"], ["permission-denied", "permission-denied"],
  [10, "transaction-conflict"], ["aborted", "transaction-conflict"],
  [3, "invalid-document-data"], ["invalid-argument", "invalid-document-data"],
  [4, "storage-timeout"], ["deadline-exceeded", "storage-timeout"],
  [9, "failed-precondition"], ["failed-precondition", "failed-precondition"],
  [14, "storage-unavailable"], ["unavailable", "storage-unavailable"],
  [6, "transaction-conflict"], ["already-exists", "transaction-conflict"],
  [8, "storage-resource-exhausted"], ["resource-exhausted", "storage-resource-exhausted"],
]);

export function qboStorageFailure(operation: QboStorageOperation, error: unknown): boolean {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  const normalized = typeof code === "string" ? code.toLowerCase().replace(/^firestore\//, "").replaceAll("_", "-") : code;
  const invalidData = error instanceof Error && /^Value for argument "(?:data|dataOrField)" is not a valid/.test(error.message);
  const classification = invalidData ? "invalid-document-data" :
    typeof normalized === "number" || typeof normalized === "string" ? storageClasses.get(normalized) : undefined;
  if (!classification) return false;
  console.info(JSON.stringify({ event: "qbo_storage", operation, classification }));
  return true;
}
