import { qboDiscoveryMessages } from "../src/projects/qbo-discovery";

export class QboDiscoveryError extends Error {
  constructor(readonly code: keyof typeof qboDiscoveryMessages, readonly status = 503, readonly providerStatus?: number) {
    super(code);
  }
}

export function qboDiagnostic(stage: "verification" | "refresh" | "customer-page" | "binding" | "projects", fields: {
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
