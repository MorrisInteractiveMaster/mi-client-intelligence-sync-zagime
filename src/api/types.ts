import type { Allocation, DeliveryProject } from "../reporting/model";
import type { TimeEntrySortField, TimeGrouping, TimePeriod, TimeSortOrder, TimeWindow } from "../projects/time-history";
import type { SortDirection } from "../projects/sort";
export interface Workspace {
  corporateStaff?: true;
  role: "administrator" | "editor" | "client";
  canCreate: boolean;
  revision: number;
  tenant: { id: string; name: string };
  agreements: { id: string; name: string }[];
  departments: { id: string; name: string; agreementId: string }[];
}
export const sourceExportPageSize = 500;

export interface PageQuery {
  sourceExport?: true;
  search?: string;
  month: string;
  limit: number;
  cursor?: string;
  agreementId?: string;
  sourceId?: string;
  sourceFilters?: SourceFilters;
}
export interface StaffProject
  extends Omit<DeliveryProject, "internalNotes" | "trainingSessions"> {
  seconds: number;
  lifetimeSeconds: number;
}
export interface StaffSource {
  provider?: "quickbooks-time";
  modifiedAt?: string;
  deleted?: boolean;
  needsReview?: boolean;
  approval?: "unknown" | "pending" | "submitted" | "approved" | "rejected";
  id: string;
  date: string;
  seconds: number;
  description: string;
  sourceWorkOrderId: string;
  workOrderName?: string;
  sourceProjectId?: string;
  reportingProjectId?: string;
  reportingParentId?: string;
  mappingStatus?: SourceMappingStatus;
  automaticClassification?: { projectId: string; parentId: string; areaId: string; seconds: number; reportingDescription?: string };
  classifiedSeconds?: number;
  approvedAutomaticSeconds?: number;
  sourcePersonId?: string;
  consultantName?: string;
  originalNotesState?: "populated" | "empty" | "unavailable" | "not-retrieved";
  wordpressProfile?: { id: number; name: string; title?: string; photo?: string; alt?: string };
  annotations?: AllocationAnnotations;
  sourceRevision: string;
  allocationRevision: number;
  portions: Allocation[];
  unallocatedSeconds: number;
  conflict: boolean;
}
export const sourceStatuses = ["allocated", "partial", "unallocated", "review", "deleted"] as const;
export const sourceMappingLabels = {
  unmapped: "Unmapped", parent: "Parent mapped", delivery: "Delivery Project mapped",
  pending: "Pending confirmation", conflict: "Mapping conflict", review: "Requires review",
} as const;
export type SourceMappingStatus = keyof typeof sourceMappingLabels;
export type SourceStatus = typeof sourceStatuses[number];
export const sourceQueues = {
  exceptions: "Needs attention", remaining: "Remaining time", mapping: "Mapping review",
  corrections: "Source corrections", automatic: "Awaiting approval", all: "All entries",
} as const;
export type SourceQueue = keyof typeof sourceQueues;
export interface SourceFilters {
  queue?: SourceQueue;
  sort?: TimeEntrySortField;
  direction?: SortDirection;
  workOrder?: string;
  consultant?: string;
  consultants?: string;
  provenance?: "automatic" | "manual" | "unclassified";
  selection?: "bulk" | "automatic";
  area?: string;
  project?: string;
  parent?: string;
  mapping?: SourceMappingStatus;
  from?: string;
  through?: string;
  status?: SourceStatus | "queue";
  period?: TimePeriod;
  start?: string;
  end?: string;
  order?: TimeSortOrder;
  group?: TimeGrouping;
  entry?: string;
}
export interface SourceHours {
  recordedSeconds: number;
  allocatedSeconds: number;
  unallocatedSeconds: number;
  attributedSeconds?: number;
  remainingAtParentSeconds?: number;
  classifiedSeconds?: number;
  automaticallyClassifiedSeconds?: number;
  approvedAutomaticSeconds?: number;
}
export interface SourceHoursGroup extends SourceHours {
  id: string | null;
  label: string;
  wordpressProfile?: StaffSource["wordpressProfile"];
}
export interface SourceSummary {
  visibleColumns?: { consultant: boolean; notes: boolean };
  monthTotal: number;
  queues?: Record<SourceQueue, number>;
  matched: number;
  counts: Record<SourceStatus, number> & { total: number; remaining: number };
  workOrders: { id: string; label: string }[];
  consultants: { id: string; label: string; profile?: { id: number; name: string } }[];
  period: TimeWindow;
  hours: SourceHours & {
    byConsultant: SourceHoursGroup[];
    byMorrisProfile?: SourceHoursGroup[];
    byWorkOrder: SourceHoursGroup[];
    byPeriod: SourceHoursGroup[];
  };
}
export function sourceStatus(source: Pick<StaffSource, "deleted" | "needsReview" | "conflict" | "unallocatedSeconds" | "seconds">): SourceStatus {
  if (source.deleted) return "deleted";
  if (source.needsReview || source.conflict) return "review";
  if (!source.unallocatedSeconds) return "allocated";
  return source.unallocatedSeconds === source.seconds ? "unallocated" : "partial";
}
export const canSelectTimeForBulk = (source: StaffSource) => source.seconds > 0 && !source.conflict &&
  !source.deleted && !source.needsReview && !source.portions.length && !source.automaticClassification;
export interface HistoryRow {
  revision: number;
  at: string;
  actor?: string;
  portions: Allocation[];
  annotations?: AllocationAnnotations;
  sourceRevision?: string;
}
export interface AllocationAnnotations {
  reportingDescription: string;
  internalNote: string;
  parentId?: string;
  areaId?: string;
}
export interface StaffPage {
  audits?: { id: string; action: string; entityId: string; actor: string; at: string; revision: number }[];
  revision: number;
  projects?: StaffProject[];
  sources?: StaffSource[];
  history?: HistoryRow[];
  nextCursor?: string;
}
