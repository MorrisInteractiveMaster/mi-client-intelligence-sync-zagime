export type QboCompany = { realm: string; name: string; currency: string };
export type QboCustomer = { id: string; name: string; parentId?: string; active: boolean };
export type QboCustomerSearchPage = {
  matches: QboCustomer[]; phase: "name" | "variants" | "inventory"; examined: number; total?: number; cursor: string | null;
};
export type QboSourceProject = {
  key: string; id: string; name: string; customerId: string; active: boolean; kind: "job" | "project";
};
export type QboProjectRow = QboSourceProject & {
  linked?: string; suggestions: string[]; newlyDiscovered: boolean;
};
export type QboDiscoveryProgress = {
  id: string; customer: string; stage: "customers" | "scope";
  pages: number; examined: number; discovered: number; error?: string;
};
export const qboDiscoveryMessages: Record<string, string> = {
  qbo_invoice_pdf_unavailable: "The original invoice PDF is temporarily unavailable. Try again or ask Morris to refresh and review it.",
  qbo_customer_search_expired: "This search checkpoint expired. Start the search again.",
  qbo_customer_search_changed: "The QuickBooks customer inventory changed during paging. Start a new search to check the current inventory.",
  qbo_customer_invalid: "QuickBooks could not verify the selected top-level customer. Search again and confirm the correct customer.",
  qbo_discovery_rate_limited: "QuickBooks is limiting requests. Wait a moment, then retry discovery.",
  qbo_discovery_timeout: "QuickBooks took too long to respond. Retry discovery from the last saved page.",
  qbo_discovery_provider: "QuickBooks could not return the requested metadata. Retry discovery shortly.",
  qbo_discovery_pagination: "The QuickBooks inventory changed during discovery. Retry to verify the inventory from the beginning.",
  qbo_discovery_validation: "QuickBooks returned inconsistent customer or project metadata. Retry discovery. If it repeats, ask an administrator to review the discovery logs.",
  qbo_discovery_scope_limit: "The verified customer or project scope exceeds the supported size. Ask an administrator to review this workspace’s scope.",
  qbo_discovery_token: "The existing QuickBooks session could not be refreshed. Retry discovery first. If this persists, ask an administrator to review the connection.",
  qbo_discovery_storage: "The workspace could not save discovery progress. Retry discovery from the last saved checkpoint.",
  qbo_discovery_required: "Complete customer discovery before syncing invoices.",
};
export type QboProjectChoice = { id: string; name: string; workOrder?: string };
export type QboSetup = {
  company: QboCompany; confirmed: boolean; root?: QboCustomer; binding?: string;
  projects: QboProjectRow[]; choices: QboProjectChoice[]; native: boolean; discoveredAt?: string;
  held?: number;
  discovery?: QboDiscoveryProgress;
};
