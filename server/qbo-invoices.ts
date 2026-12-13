import type { Auth, UserRecord } from "firebase-admin/auth";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import type { DocumentReference, DocumentSnapshot, ReadOnlyTransactionOptions, Transaction } from "firebase-admin/firestore";
import { deliveryDate } from "../src/projects/delivery";
import { invoiceFreshness, type Invoice, type InvoiceClass, type InvoiceView } from "../src/projects/invoices";
import type { VerifiedIdentity } from "./contracts";
import type { ProjectStore } from "./project-workspace";
import { assertProductionTenant, assertProjectDatabase } from "./database-target";
import { key } from "./firestore-store";
import type { QboCompany, QboCustomer, QboDiscoveryProgress, QboProjectChoice, QboSetup, QboSourceProject } from "../src/projects/qbo-discovery";
import { type CustomerSearchState, customerQueryTerm, verifiedDescendants } from "./qbo-discovery-provider";
import { QboDiscoveryError, qboDiagnostic, qboStorageFailure, type QboStorageOperation } from "./qbo-diagnostics";
import { numericQboId, type InvoiceSource, type QboInvoicesProvider } from "./qbo-invoices-provider";

type Approval = string | { revision: string; audience?: string[]; pdfRevision?: string };
type Mirror = { financeScopeVersion?: 1; scope: string; syncedAt: string; rows: InvoiceSource[]; approvals: Record<string, Approval> };
const revisionOf = (approval?: Approval) => typeof approval === "string" ? approval : approval?.revision;
const pdfRevisionOf = (approval?: Approval) => typeof approval === "object" ? approval.pdfRevision : undefined;
const audienceOf = (approval?: Approval) => typeof approval === "object" ? approval.audience : undefined;
type Authorize = (tx: Transaction) => Promise<{ root: DocumentReference; scope: string }>;
type Binding = {
  id: string; root: QboCustomer; customers: string[]; projects: QboSourceProject[];
  links: Record<string, string>; blockedProjectKeys?: string[]; discoveredAt?: string; newlyDiscovered: string[]; held?: number;
};
type PendingDiscovery = {
  id: string; root: QboCustomer; pages: number; examined: number; stage: QboDiscoveryProgress["stage"];
  rows: QboCustomer[]; started: number; error?: string;
  projects?: QboSourceProject[]; excludedProjects?: string[]; cursors?: string[];
  fingerprint?: string;
};
type Setup = { company: QboCompany; confirmed: boolean; native: boolean; binding?: Binding; pendingDiscovery?: PendingDiscovery | null };
function progress(pending: PendingDiscovery): QboDiscoveryProgress {
  const { id, root, stage, pages, examined, rows, error } = pending;
  return { id, customer: root.name, stage, pages, examined, discovered: rows.length + (pending.projects?.length ?? 0), ...(error && { error }) };
}
type Connection = {
  setup?: Setup;
  scope?: string; token?: string; lastFailedAt?: string; busy?: { id: string; expires: number };
  pending?: { hash: string; actor: string; expires: number };
};

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const invoiceRevision = (row: InvoiceSource) => digest(JSON.stringify([
  row.id, row.customerId, row.number, row.txnDate, row.dueDate, row.currency, row.total, row.projectIds,
  ...(row.sourceProjects ? [row.sourceProjects] : []),
]));
const shortId = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);

const workOrder = (name: string) => name.match(/(?:^|[^a-z0-9.])(WO[0-9]+(?:\.[0-9]+)*)(?![a-z0-9]|\.[a-z0-9])/gi)
  ?.map(match => match.trim().replace(/^[^w]/i, "").toUpperCase());
const singleWorkOrder = (name: string) => {
  const aliases = [...new Set(workOrder(name) ?? [])];
  return aliases.length === 1 ? aliases[0] : undefined;
};
function linkedPlatformProject(binding: Binding, key: string) {
  if (!binding.projects.some(project => project.key === key)) return undefined;
  if (binding.links[key]) return binding.links[key];
  const native = binding.projects.find(project => project.key === key && project.kind === "project");
  if (!native) return undefined;
  const job = binding.projects.find(project => project.kind === "job" && project.id === native.customerId);
  if (!job || !binding.links[job.key]) return undefined;
  const siblings = binding.projects.filter(project => project.kind === "project" && project.customerId === job.id);
  const workOrder = singleWorkOrder(job.name);
  return siblings.length === 1 || workOrder && singleWorkOrder(native.name) === workOrder &&
    siblings.filter(project => singleWorkOrder(project.name) === workOrder).length === 1 ? binding.links[job.key] : undefined;
}
function projectLinks(row: InvoiceSource, binding: Binding) {
  return [...new Set((row.sourceProjects ?? []).flatMap(source => linkedPlatformProject(binding, source) ?? []))].sort();
}

type FinanceGrant = { projectIds: readonly string[]; tenantFinance: boolean; member?: string };
function customerOwnsInvoice(row: InvoiceSource, binding: Binding) {
  if (!sourceAllowed(row, binding) || row.conflictingProjects) return false;
  return !row.sourceProjects?.some(key => binding.blockedProjectKeys?.includes(key) ||
    Object.hasOwn(binding.links, key) && !binding.projects.some(project => project.key === key) ||
    key.startsWith("job:") && !binding.customers.includes(key.slice(4)) ||
    key.startsWith("project:") && !numericQboId(key.slice(8)));
}

function canReadInvoice(row: InvoiceSource, binding: Binding | undefined, grant: FinanceGrant, approval: Approval | undefined, currentScope: boolean) {
  if (!binding || !customerOwnsInvoice(row, binding)) return false;
  if (grant.tenantFinance && currentScope) return true;
  if (unresolvedProject(row, binding)) return false;
  const classification = invoiceClass(row, binding);
  if (!currentScope && (classification === "verification" || revisionOf(approval) !== invoiceRevision(row))) return false;
  return classification === "project" ? row.projectIds.length > 0 && row.projectIds.every(id => grant.projectIds.includes(id)) :
    classification === "direct" && Boolean(grant.member && audienceOf(approval)?.includes(grant.member));
}

function sourceAllowed(row: InvoiceSource, binding?: Binding) {
  return !binding || binding.customers.includes(row.customerId);
}

function unresolvedProject(row: InvoiceSource, binding?: Binding) {
  return Boolean(row.conflictingProjects || row.unverifiedProjects || binding && row.sourceProjects?.some(key => !binding.projects.some(project => project.key === key)));
}

function invoiceClass(row: InvoiceSource, binding?: Binding): InvoiceClass {
  if (row.projectHint || unresolvedProject(row, binding) || binding && (row.sourceProjects?.some(key => !linkedPlatformProject(binding, key)) ||
      row.customerId !== binding.root.id && !row.projectIds.length)) return "verification";
  return row.projectIds.length ? "project" : "direct";
}

function verifiedPdf(approval: Approval | undefined, row: InvoiceSource) {
  return Boolean(row.documentRevision && pdfRevisionOf(approval) === row.documentRevision);
}

export class QboInvoices {
  constructor(private store: ProjectStore, private provider?: QboInvoicesProvider, private now = Date.now,
    private auth?: Pick<Auth, "getUsers">) {}
  private scope(tenant: string) {
    const cfg = this.provider?.config;
    return cfg?.tenant === tenant ? digest(JSON.stringify([tenant, cfg.realm, cfg.sandbox, [...cfg.customerIds].sort()])) : undefined;
  }
  private companyScope(tenant: string, realm: string) {
    return digest(JSON.stringify([tenant, realm, this.provider!.config.sandbox]));
  }
  private bindingScope(scope: string, binding: Binding) { return digest(scope + ":" + binding.id); }
  private async projectChoices(tx: Transaction, root: DocumentReference): Promise<QboProjectChoice[]> {
    const docs = (await tx.get(root.collection("projects").where("schemaVersion", "==", 2).limit(601))).docs;
    if (docs.length > 600) throw Error("QBO internal project inventory too large");
    return docs.flatMap(doc => {
      const p = doc.data();
      if (p.timeAnchorOnly === true || p.tenantId !== root.id || p.schemaVersion !== 2 || p.id !== doc.id || typeof p.name !== "string") return [];
      const workOrder = typeof p.workOrderReference === "string" ? singleWorkOrder(p.workOrderReference) : undefined;
      return [{ id: doc.id, name: p.name, ...(workOrder && { workOrder }) }];
    }).sort((a, b) => a.name.localeCompare(b.name));
  }
  private configRevision() {
    const cfg = this.provider!.config;
    return digest(JSON.stringify([cfg.currency, cfg.mappings]));
  }
  private connection(root: DocumentReference) { return root.collection("invoiceIntegration").doc("connection"); }
  private mirror(root: DocumentReference) { return root.collection("invoiceIntegration").doc("mirror"); }
  private async transaction<T>(operation: QboStorageOperation, step: (tx: Transaction) => Promise<T>,
    options?: ReadOnlyTransactionOptions) {
    try {
      return await this.store.db.runTransaction(step, options);
    } catch (error) {
      if (qboStorageFailure(operation, error)) throw new QboDiscoveryError("qbo_discovery_storage");
      throw error;
    }
  }
  private verifiedMirror(snapshot: DocumentSnapshot): Mirror | undefined {
    const doc = snapshot.data() as Mirror | { invalidated: true } | undefined;
    return doc && "scope" in doc ? doc : undefined;
  }
  private invalidateMirror(tx: Transaction, root: DocumentReference) {
    // Replace all fields. An unscoped marker is invisible even to earlier readers
    // and a later sync cannot carry forward rows or approvals from it.
    tx.set(this.mirror(root), { invalidated: true });
  }
  private seal(token: string, scope: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.provider!.config.key, iv);
    cipher.setAAD(Buffer.from(scope));
    const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
  }
  private unseal(value: string, scope: string) {
    const data = Buffer.from(value, "base64");
    const decipher = createDecipheriv("aes-256-gcm", this.provider!.config.key, data.subarray(0, 12));
    decipher.setAAD(Buffer.from(scope));
    decipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8");
  }
  private async projectNames(tx: Transaction, root: DocumentReference, ids: string[], publishedOnly: boolean) {
    if (!ids.length) return new Map<string, string>();
    const snapshots = await tx.getAll(...ids.map(id => root.collection(publishedOnly ? "projectViews" : "projects").doc(id)));
    return new Map(snapshots.flatMap(snapshot => {
      const p = snapshot.data();
      return p?.tenantId === root.id && p.schemaVersion === 2 && p.id === snapshot.id && typeof p.name === "string" &&
        (!publishedOnly || p.published === true) ? [[snapshot.id, p.name] as const] : [];
    }));
  }
  private eligibleFinanceProfile(member: FirebaseFirestore.DocumentData | undefined, tenant: string, id: string) {
    return member?.schemaVersion === 2 && member.tenantId === tenant && member.role === "client" &&
      member.approved === true && member.enabled === true && typeof member.subject === "string" && key(member.subject) === id &&
      Array.isArray(member.projectIds) && member.projectIds.length <= 100 && member.projectIds.every(shortId) &&
      (assertProjectDatabase(this.store.db).mode !== "production" || typeof member.googleSubject === "string" && Boolean(member.googleSubject));
  }
  private async previewFinanceGrant(tx: Transaction, root: DocumentReference, scope: string): Promise<FinanceGrant> {
    const doc = await tx.get(root.collection("memberships").doc(scope));
    const member = doc.data();
    if (!this.eligibleFinanceProfile(member, root.id, doc.id)) throw Error("Forbidden");
    return { projectIds: member!.projectIds, tenantFinance: member!.invoiceFinance === "tenant", member: scope };
  }
  async financeProfiles(tenant: string, who: VerifiedIdentity) {
    const members = await this.transaction("read", async tx => {
      const access = await this.store.access(tx, tenant, who);
      if (!access.platformAdmin || !this.scope(tenant)) throw Error("Forbidden");
      const docs = (await tx.get(access.root.collection("memberships").where("role", "==", "client").limit(251))).docs;
      if (docs.length > 250) throw Error("Invalid profile capacity");
      return docs.filter(doc => this.eligibleFinanceProfile(doc.data(), tenant, doc.id)).map(doc => ({
        id: doc.id, subject: doc.get("subject") as string, googleSubject: doc.get("googleSubject") as string | undefined,
        projectCount: doc.get("projectIds").length, tenantFinance: doc.get("invoiceFinance") === "tenant",
      }));
    }, { readOnly: true });
    const accounts = new Map<string, UserRecord>();
    for (let offset = 0; this.auth && offset < members.length; offset += 100) {
      const { users } = await this.auth.getUsers(members.slice(offset, offset + 100).map(({ subject }) => ({ uid: subject })));
      for (const user of users) accounts.set(user.uid, user);
    }
    return members.flatMap(({ subject, googleSubject, ...profile }) => {
      const account = accounts.get(subject);
      if (this.auth && (!account?.emailVerified || account.disabled || !account.providerData.some(
        provider => provider.providerId === "google.com" && (!googleSubject || provider.uid === googleSubject)))) return [];
      const name = account?.displayName?.trim().slice(0, 100);
      const email = account?.email?.slice(0, 254);
      return [{ ...profile, ...(name && { name }), ...(email && { email }) }];
    });
  }
  async changeFinanceAccess(tenant: string, who: VerifiedIdentity, input: Record<string, unknown>) {
    return this.transaction("approval", async tx => {
      const access = await this.store.access(tx, tenant, who);
      if (!access.platformAdmin || !this.scope(tenant)) throw Error("Forbidden");
      const { profile, tenantFinance, expected } = input;
      if (!shortId(profile) || typeof tenantFinance !== "boolean" || typeof expected !== "boolean") throw Error("Invalid finance grant");
      const doc = await tx.get(access.root.collection("memberships").doc(profile));
      if (!this.eligibleFinanceProfile(doc.data(), tenant, doc.id)) throw Error("Forbidden");
      if ((doc.get("invoiceFinance") === "tenant") !== expected) throw Error("Revision conflict");
      if (tenantFinance !== expected) {
        tx.update(doc.ref, { invoiceFinance: tenantFinance ? "tenant" : "project" });
        this.audit(tx, access.root, who.subject, tenantFinance ? "qbo-finance-access-granted" : "qbo-finance-access-revoked", profile);
      }
      return { ok: true };
    });
  }
  async read(tenant: string, who: VerifiedIdentity, request: { preview?: boolean; scope?: string } = {}): Promise<InvoiceView> {
    const scope = this.scope(tenant);
    return this.transaction("read", async tx => {
      const a = await this.store.access(tx, tenant, who);
      if (request.preview && !a.staff) throw Error("Forbidden");
      const staff = a.staff && !request.preview;
      const fullPreview = request.preview && !request.scope;
      const empty = { today: deliveryDate(new Date(this.now())), invoices: [], freshness: "unavailable" as const,
        ...(staff && { configured: Boolean(scope), canManage: true, connected: false }) };
      if (!scope) return empty;
      const [mirrorSnapshot, connectionSnapshot] = await tx.getAll(this.mirror(a.root), this.connection(a.root));
      const mirror = this.verifiedMirror(mirrorSnapshot);
      const connection = connectionSnapshot.data() as Connection | undefined;
      const activeSetup = connection?.setup;
      const binding = activeSetup?.binding;
      const tokenScope = activeSetup ? this.companyScope(tenant, activeSetup.company.realm) : scope;
      const visibleScope = activeSetup && binding ? this.bindingScope(tokenScope, binding) : scope;
      const result: InvoiceView = { ...empty, ...(staff && { connected: connection?.scope === tokenScope && Boolean(connection.token), canManageFinance: a.platformAdmin }) };
      if (staff && activeSetup) {
        const choices = binding ? await this.projectChoices(tx, a.root) : [];
        const setup: QboSetup = { company: activeSetup.company, confirmed: activeSetup.confirmed, native: activeSetup.native,
          projects: (binding?.projects ?? []).map(project => {
            const alias = singleWorkOrder(project.name);
            return { ...project, linked: linkedPlatformProject(binding!, project.key),
              suggestions: alias ? choices.filter(choice => choice.workOrder === alias).map(choice => choice.id) : [],
              newlyDiscovered: binding!.newlyDiscovered.includes(project.key) };
          }), choices, ...(binding && { root: binding.root, binding: binding.id, discoveredAt: binding.discoveredAt, held: binding.held }),
          ...(activeSetup.pendingDiscovery && { discovery: progress(activeSetup.pendingDiscovery) }) };
        result.setup = setup;
        result.readyToSync = Boolean(activeSetup.confirmed && binding?.customers.length && !activeSetup.pendingDiscovery);
      }
      if (!mirror || mirror.scope !== visibleScope || (activeSetup ? !activeSetup.confirmed || !binding :
          mirrorSnapshot.get("configRevision") !== this.configRevision())) return result;
      if (result.setup && binding) result.setup.held = mirror.rows.filter(row =>
        sourceAllowed(row, binding) && invoiceClass(row, binding) === "verification").length;
      const grant = request.scope ? await this.previewFinanceGrant(tx, a.root, request.scope) :
        { projectIds: a.projectIds, tenantFinance: a.tenantFinance, member: key(who.subject) };
      const visibleRows = mirror.rows.map(row => mirror.financeScopeVersion === 1 && binding ? { ...row, projectIds: projectLinks(row, binding) } : row)
        .filter(row => sourceAllowed(row, binding) && (staff ||
        (fullPreview ? binding && customerOwnsInvoice(row, binding) :
          canReadInvoice(row, binding, grant, mirror.approvals[row.id], mirror.financeScopeVersion === 1))));
      const names = await this.projectNames(tx, a.root, [...new Set(visibleRows.flatMap(row => row.projectIds))], !staff);
      result.syncedAt = mirror.syncedAt;
      result.freshness = connection?.scope !== tokenScope || !connection.token ? "stale" : invoiceFreshness(this.now(), mirror.syncedAt, connection.lastFailedAt);
      result.invoices = visibleRows.map(row => {
        const classification = invoiceClass(row, binding);
        const unverifiedProjects = unresolvedProject(row, binding);
        const missingProjectLink = classification === "verification" && !unverifiedProjects;
        const revision = invoiceRevision(row);
        const approval = mirror.approvals[row.id];
        const pdfApproved = revisionOf(approval) === revision && verifiedPdf(approval, row);
        // Finance notes and QBO identifiers belong to the staff projection exclusively.
        const view: Invoice = { id: staff ? row.id : digest(visibleScope + ":" + row.id), number: row.number,
          txnDate: row.txnDate, ...(row.dueDate && { dueDate: row.dueDate }), currency: row.currency,
          total: row.total, balance: row.balance, classification,
          pdfAvailable: Boolean(binding && row.documentRevision && !unverifiedProjects && (staff || (!request.preview && classification !== "verification" && pdfApproved))),
          projects: row.projectIds.map(id => {
            if (staff || names.has(id)) return { id, name: names.get(id) ?? "Unavailable project" };
            const reference = digest(visibleScope + ":finance-project:" + id).slice(0, 12);
            return { id: "finance-" + reference, name: "Linked project · " + reference.slice(-4).toUpperCase() };
          }),
          ...(staff && { customer: row.customer ?? row.customerId,
            ...(row.sourceProjects && { sourceProjects: row.sourceProjects.map(key => ({ key,
              name: binding?.projects.find(project => project.key === key)?.name ?? "Unverified QuickBooks project" })) }),
            ...(unverifiedProjects && { unverifiedProjects: true }), ...(missingProjectLink && { missingProjectLink }), ...(row.note && { note: row.note }), approval: { revision, pdfApproved } }),
        };
        return view;
      }).sort((a, b) => b.txnDate.localeCompare(a.txnDate) || a.number.localeCompare(b.number));
      return result;
    }, { readOnly: true });
  }
  private async operator(tx: Transaction, tenant: string, who: VerifiedIdentity) {
    const a = await this.store.access(tx, tenant, who);
    // ProjectStore access checks server-verified corporate identity and the bound staff tenant.
    if (!a.staff) throw Error("Forbidden");
    const scope = this.scope(tenant);
    if (!scope) throw Error("QBO invoices unavailable");
    return { root: a.root, scope };
  }
  async approve(tenant: string, who: VerifiedIdentity, input: Record<string, unknown>) {
    const { id, revision, approved, pdfReview } = input;
    if (!numericQboId(id) || typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision) || typeof approved !== "boolean" ||
        (approved ? typeof pdfReview !== "string" || pdfReview.length > 2048 : pdfReview !== undefined))
      throw Error("Invalid PDF review");
    return this.transaction("approval", async tx => {
      const { root } = await this.operator(tx, tenant, who);
      const ref = this.mirror(root);
      const [snap, connection] = await tx.getAll(ref, this.connection(root));
      const setup = connection.get("setup") as Setup | undefined;
      const binding = setup?.binding;
      if (!setup?.confirmed || !binding?.customers.length || !connection.get("token")) throw Error("Forbidden");
      const company = this.companyScope(tenant, setup.company.realm);
      const effective = this.bindingScope(company, binding);
      const mirror = this.verifiedMirror(snap);
      if (connection.get("scope") !== company || mirror?.scope !== effective) throw Error("Revision conflict");
      const stored = mirror.rows.find(candidate => candidate.id === id);
      const row = stored && mirror.financeScopeVersion === 1 ? { ...stored, projectIds: projectLinks(stored, binding) } : stored;
      if (!row || invoiceRevision(row) !== revision) throw Error("Revision conflict");
      if (approved && (!sourceAllowed(row, binding) || invoiceClass(row, binding) === "verification")) throw Error("Invalid unverified invoice project");
      const approval = mirror.approvals[id], legacyAudience = audienceOf(approval);
      const approvals = { ...mirror.approvals };
      if (approved) {
        try {
          const review = JSON.parse(this.unseal(pdfReview as string, "qbo-pdf-review:" + effective + ":" + who.subject));
          if (review.id !== id || !row.documentRevision || review.documentRevision !== row.documentRevision ||
              review.revision !== revision || review.expires <= this.now()) throw Error();
          approvals[id] = { revision, pdfRevision: row.documentRevision, ...(legacyAudience && { audience: legacyAudience }) };
        } catch { throw Error("Revision conflict"); }
      } else if (legacyAudience && approval) approvals[id] = { revision: revisionOf(approval)!, audience: legacyAudience };
      else delete approvals[id];
      if (JSON.stringify(approvals) === JSON.stringify(mirror.approvals)) return { ok: true };
      tx.update(ref, { approvals });
      this.audit(tx, root, who.subject, approved ? "qbo-pdf-access-granted" : "qbo-pdf-access-revoked", id);
      return { ok: true };
    });
  }
  private audit(tx: Transaction, root: DocumentReference, actor: string, action: string, entityId: string, audience?: string[]) {
    const uid = randomUUID();
    tx.create(root.collection("invoiceAudit").doc(uid), {
      id: uid, tenantId: root.id, actor, action, entityId, at: new Date(this.now()).toISOString(), ...(audience && { audience }),
    });
  }
  async connect(tenant: string, who: VerifiedIdentity) {
    const state = randomBytes(32).toString("base64url");
    return this.transaction("connect", async tx => {
      const { root } = await this.operator(tx, tenant, who);
      const ref = this.connection(root);
      const existing = (await tx.get(ref)).data() as Connection | undefined;
      if (existing?.busy && existing.busy.expires > this.now()) throw Error("Revision conflict");
      tx.set(ref, { pending: { hash: digest(state), actor: who.subject, expires: this.now() + 600_000 } }, { merge: true });
      this.audit(tx, root, who.subject, "qbo-authorization-started", tenant);
      return { url: this.provider!.authorizationUrl(state) };
    });
  }
  private async claim(authorize: Authorize, callback?: { state: string; realm: string; actor: string }) {
    const id = randomUUID();
    return this.transaction("claim", async tx => {
      const { root, scope } = await authorize(tx);
      const ref = this.connection(root);
      const current = (await tx.get(ref)).data() as Connection | undefined;
      if (current?.busy && current.busy.expires > this.now()) throw Error("Revision conflict");
      if (callback) {
        const previousRealm = current?.setup?.binding ? current.setup.company.realm : this.provider!.config.realm;
        if ((previousRealm && callback.realm !== previousRealm) || !current?.pending || current.pending.actor !== callback.actor ||
            current.pending.expires <= this.now() || current.pending.hash !== digest(callback.state)) throw Error("Forbidden");
      }
      const tokenScope = current?.setup ? this.companyScope(root.id, current.setup.company.realm) : scope;
      if (!callback && (current?.scope !== tokenScope || !current.token)) throw Error("QBO invoices unavailable");
      const busy = { id, expires: this.now() + 600_000 };
      tx.set(ref, { ...current, busy, ...(callback && { pending: null }) });
      return { id, root, ref, scope: tokenScope, token: current?.token, setup: current?.setup };
    });
  }
  private async guarded<T>(lease: Awaited<ReturnType<QboInvoices["claim"]>>, step: (tx: Transaction, current: Connection) => Promise<T>,
    operation: QboStorageOperation = "write") {
    return this.transaction(operation, async tx => {
      const current = (await tx.get(lease.ref)).data() as Connection;
      if (current?.busy?.id !== lease.id) throw Error("Revision conflict");
      return step(tx, current);
    });
  }
  private async release(lease: Awaited<ReturnType<QboInvoices["claim"]>>) {
    await this.guarded(lease, async tx => { tx.update(lease.ref, { busy: null }); }).catch(() => undefined);
  }
  async callback(tenant: string, who: VerifiedIdentity, input: Record<string, unknown>) {
    const { state, realm, code } = input;
    if (!shortId(state) || state.length !== 43 || !numericQboId(realm) || typeof code !== "string" || !code || code.length > 2048)
      throw Error("Invalid QBO callback");
    const lease = await this.claim(tx => this.operator(tx, tenant, who), { state, realm, actor: who.subject });
    try {
      const token = await this.provider!.token({ code });
      const company = !this.provider!.config.realm || lease.setup ? await this.provider!.company(token.access, realm) : undefined;
      const scope = company ? this.companyScope(tenant, realm) : lease.scope;
      await this.guarded(lease, async tx => {
        const existing = lease.setup?.company.realm === realm ? lease.setup : undefined;
        const native = Boolean(this.provider!.config.nativeProjects);
        const setup = company ? { ...existing, company, native, confirmed: existing?.confirmed === true } : undefined;
        tx.update(lease.ref, { scope, token: this.seal(token.refresh, scope), busy: null, ...(setup && { setup }) });
        this.audit(tx, lease.root, who.subject, "qbo-invoices-connected", tenant);
      });
      return { ok: true, setup: Boolean(company) };
    } finally { await this.release(lease); }
  }
  private async rotate(lease: Awaited<ReturnType<QboInvoices["claim"]>>) {
    const start = Date.now();
    try {
      // Refresh tokens rotate. A lost response must not be retried automatically.
      const token = await this.provider!.token({ refresh: this.unseal(lease.token!, lease.scope) });
      await this.guarded(lease, async tx => { tx.update(lease.ref, { token: this.seal(token.refresh, lease.scope) }); }, "token-rotation");
      qboDiagnostic("refresh", { outcome: "ok", durationMs: Date.now() - start, providerStatus: 200 });
      return token.access;
    } catch (error) {
      if (error instanceof QboDiscoveryError && error.code === "qbo_discovery_storage") throw error;
      const providerStatus = error instanceof QboDiscoveryError ? error.providerStatus : undefined;
      qboDiagnostic("refresh", { outcome: "failed", durationMs: Date.now() - start, code: "qbo_discovery_token", providerStatus });
      throw new QboDiscoveryError("qbo_discovery_token", 503, providerStatus);
    }
  }

  async discovery(tenant: string, who: VerifiedIdentity, input: Record<string, unknown>) {
    const { action, realm, rootId, term, page, bindingId, source, projectId, discoveryId, searchCursor, exhaustive } = input;
    const lease = await this.claim(tx => this.operator(tx, tenant, who));
    try {
      const setup = lease.setup;
      if (!setup || setup.company.realm !== realm) throw Error("Revision conflict");
      const company = setup.company;
      if (action === "confirm-company") return await this.guarded(lease, async tx => {
        tx.update(lease.ref, { "setup.confirmed": true });
        this.audit(tx, lease.root, who.subject, "qbo-company-confirmed", tenant);
        return { ok: true };
      });
      if (!setup.confirmed) throw Error("Forbidden");
      if (action === "browse") {
        if (typeof page !== "number" || !Number.isSafeInteger(page) || page < 1 || page > 1_000_000) throw Error("Invalid customer page");
        const result = await this.provider!.browse(await this.rotate(lease), company.realm, page);
        await this.guarded(lease, async tx => { this.audit(tx, lease.root, who.subject, "qbo-customer-searched", tenant); });
        return result;
      }
      if (action === "search") {
        customerQueryTerm(term);
        const name = (term as string).trim().normalize("NFC");
        const cursorScope = "qbo-customer-search:" + digest(JSON.stringify([lease.scope, who.subject, name, exhaustive === true]));
        let state: CustomerSearchState | undefined;
        if (searchCursor !== undefined) {
          try {
            if (typeof searchCursor !== "string" || searchCursor.length > 2048) throw Error();
            const cursor = JSON.parse(this.unseal(searchCursor, cursorScope));
            if (cursor.expires <= this.now()) throw Error();
            state = cursor.state;
          } catch { throw new QboDiscoveryError("qbo_customer_search_expired", 409); }
        }
        const { next, ...result } = await this.provider!.search(await this.rotate(lease), company.realm, name, state, exhaustive === true);
        if (!state) await this.guarded(lease, async tx => { this.audit(tx, lease.root, who.subject, "qbo-customer-searched", tenant); });
        return { ...result, cursor: next ? this.seal(JSON.stringify({ state: next, expires: this.now() + 15 * 60_000 }), cursorScope) : null };
      }
      const binding = setup.binding;
      if ((binding?.id ?? null) !== bindingId) throw Error("Revision conflict");
      if (action === "bind") {
        if (!numericQboId(rootId)) throw Error("Invalid QBO customer");
        if (setup.pendingDiscovery?.root.id === rootId) return { discovery: progress(setup.pendingDiscovery) };
        if (setup.pendingDiscovery) throw Error("Revision conflict");
        if (binding?.root.id === rootId && binding.customers.length && !setup.pendingDiscovery) return { ok: true };
        const id = randomUUID();
        const root = await this.verifyRoot(await this.rotate(lease), company.realm, rootId, id);
        const pending: PendingDiscovery = { id, root, pages: 0, examined: 0, rows: [], stage: "customers", started: this.now() };
        await this.saveDiscovery(lease, pending);
        return { discovery: progress(pending) };
      }
      if (action === "discover" || action === "cancel-discovery") {
        const pending = setup.pendingDiscovery;
        if (!pending || pending.id !== discoveryId) throw Error("Revision conflict");
        if (action === "discover") return await this.advanceDiscovery(lease, setup, pending, who.subject);
        await this.guarded(lease, async tx => {
          tx.update(lease.ref, { "setup.pendingDiscovery": null });
          this.audit(tx, lease.root, who.subject, "qbo-discovery-cancelled", tenant);
        });
        return { ok: true };
      }
      if (action !== "link" || !binding || typeof source !== "string" || !shortId(projectId) ||
          !binding.projects.some(project => project.key === source)) throw Error("Invalid QBO project link");
      return await this.guarded(lease, async tx => {
        if (binding.links[source] && binding.links[source] !== projectId) throw Error("Revision conflict");
        const project = (await this.projectNames(tx, lease.root, [projectId], false)).get(projectId);
        if (!project) throw Error("Invalid project link target");
        const mirrorRef = this.mirror(lease.root);
        const mirror = this.verifiedMirror(await tx.get(mirrorRef));
        const links = { ...binding.links, [source]: projectId };
        tx.update(lease.ref, { "setup.binding.links": links });
        if (mirror?.scope === this.bindingScope(lease.scope, binding)) {
          const approvals = { ...mirror.approvals };
          const rows = mirror.rows.map(row => {
            const next = { ...row, projectIds: projectLinks(row, { ...binding, links }) };
            if (invoiceRevision(row) !== invoiceRevision(next)) delete approvals[row.id];
            return next;
          });
          if (Buffer.byteLength(JSON.stringify({ ...mirror, rows, approvals }), "utf8") > 700_000)
            throw Error("QBO invoice scope too large");
          tx.update(mirrorRef, { rows, approvals });
        }
        this.audit(tx, lease.root, who.subject, "qbo-project-linked", projectId);
        return { ok: true };
      });
    } finally { await this.release(lease); }
  }

  private async pdfTarget(tx: Transaction, tenant: string, who: VerifiedIdentity, id: string) {
    const access = await this.store.access(tx, tenant, who);
    if (!this.scope(tenant) || (access.staff ? !numericQboId(id) : !/^[a-f0-9]{64}$/.test(id))) throw Error("Forbidden");
    const [snapshot, link] = await tx.getAll(this.mirror(access.root), this.connection(access.root));
    const connection = link.data() as Connection | undefined;
    const setup = connection?.setup, binding = setup?.binding;
    if (!setup?.confirmed || !binding?.customers.length || !connection?.token) throw Error("Forbidden");
    const companyScope = this.companyScope(tenant, setup.company.realm);
    const scope = this.bindingScope(companyScope, binding);
    const mirror = this.verifiedMirror(snapshot);
    if (connection.scope !== companyScope || mirror?.scope !== scope) throw Error("Forbidden");
    const stored = mirror.rows.find(row => access.staff ? row.id === id : digest(scope + ":" + row.id) === id);
    const row = stored && mirror.financeScopeVersion === 1 ? { ...stored, projectIds: projectLinks(stored, binding) } : stored;
    if (!row?.documentRevision || !sourceAllowed(row, binding) || unresolvedProject(row, binding)) throw Error("Forbidden");
    const revision = invoiceRevision(row);
    if (!access.staff) {
      const approval = mirror.approvals[row.id];
      const grant = { projectIds: access.projectIds, tenantFinance: access.tenantFinance, member: key(who.subject) };
      if (invoiceClass(row, binding) === "verification" || !canReadInvoice(row, binding, grant, approval, mirror.financeScopeVersion === 1) ||
          revisionOf(approval) !== revision || !verifiedPdf(approval, row)) throw Error("Forbidden");
    }
    return { root: access.root, scope, row, revision, setup, binding, staff: access.staff };
  }

  async pdf(tenant: string, who: VerifiedIdentity, id: string, intent: "view" | "download" | "print", signal: AbortSignal) {
    // Refuse unauthorized requests before acquiring the shared OAuth lease.
    const target = await this.transaction("read", tx => this.pdfTarget(tx, tenant, who, id), { readOnly: true });
    const lease = await this.claim(async tx => {
      const current = await this.pdfTarget(tx, tenant, who, id);
      if (current.scope !== target.scope || current.revision !== target.revision ||
          current.row.documentRevision !== target.row.documentRevision) throw Error("Revision conflict");
      return { root: current.root, scope: this.scope(tenant)! };
    });
    try {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(42_000)]);
      const access = await this.rotate(lease);
      const { setup, binding, row } = target;
      const next = await this.discover(access, setup, binding, deadline);
      if (!customerOwnsInvoice(row, next) || unresolvedProject(row, next)) throw Error("Revision conflict");
      const provider = this.provider!.forScope(setup.company.realm, next.customers, setup.company.currency);
      const refs = { keys: new Set(next.projects.map(project => project.key)) };
      const check = async () => {
        const current = await provider.invoiceDocument(access, row.id, refs, deadline);
        if (!current || current.documentRevision !== row.documentRevision || current.customerId !== row.customerId || current.unverifiedProjects || current.conflictingProjects ||
            JSON.stringify(current.sourceProjects) !== JSON.stringify(row.sourceProjects)) throw Error("Revision conflict");
      };
      await check();
      const bytes = await provider.invoicePdf(access, row.id, deadline);
      await check();
      deadline.throwIfAborted();
      const proof = await this.guarded(lease, async tx => {
        const current = await this.pdfTarget(tx, tenant, who, id);
        if (current.scope !== target.scope || current.revision !== target.revision ||
            current.row.documentRevision !== row.documentRevision) throw Error("Revision conflict");
        this.audit(tx, current.root, who.subject, "qbo-invoice-pdf-" + intent, row.id);
        if (intent === "view" && current.staff) return this.seal(JSON.stringify({
          id: row.id, documentRevision: row.documentRevision, revision: target.revision, expires: this.now() + 30 * 60_000,
        }), "qbo-pdf-review:" + current.scope + ":" + who.subject);
      });
      return { bytes, proof };
    } finally { await this.release(lease); }
  }

  async sync(tenant: string, who: VerifiedIdentity) {
    return this.synchronize(tx => this.operator(tx, tenant, who), who.subject);
  }
  async syncScheduled(actor: string) {
    const tenant = this.provider?.config.tenant;
    const scope = tenant && this.scope(tenant);
    if (!tenant || !scope) throw Error("QBO invoices unavailable");
    const target = assertProjectDatabase(this.store.db);
    assertProductionTenant(target, tenant);
    const root = this.store.db.collection("tenants").doc(tenant);
    return this.synchronize(async tx => {
      const meta = (await tx.get(root)).data();
      if (meta?.schemaVersion !== 2) throw Error("Forbidden");
      assertProductionTenant(target, tenant, meta);
      return { root, scope };
    }, actor);
  }
  private async verifyRoot(access: string, realm: string, id: string, operation: string) {
    const start = Date.now();
    try {
      const root = await this.provider!.root(access, realm, id);
      qboDiagnostic("verification", { outcome: "ok", operation, durationMs: Date.now() - start, providerStatus: 200 });
      return root;
    } catch (error) {
      const detail = error instanceof QboDiscoveryError ? error : undefined;
      qboDiagnostic("verification", { outcome: "failed", operation, durationMs: Date.now() - start,
        code: detail?.code, providerStatus: detail?.providerStatus });
      throw error;
    }
  }
  private async saveDiscovery(lease: Awaited<ReturnType<QboInvoices["claim"]>>, pending: PendingDiscovery) {
    try {
      await this.guarded(lease, async tx => { tx.update(lease.ref, { "setup.pendingDiscovery": pending }); }, "discovery-checkpoint");
    } catch {
      qboDiagnostic("binding", { outcome: "failed", operation: pending.id, page: pending.pages, code: "qbo_discovery_storage" });
      throw new QboDiscoveryError("qbo_discovery_storage");
    }
    qboDiagnostic("binding", { outcome: "ok", operation: pending.id, page: pending.pages, examined: pending.examined });
  }
  private async advanceDiscovery(lease: Awaited<ReturnType<QboInvoices["claim"]>>, setup: Setup, pending: PendingDiscovery, actor: string) {
    try {
      const access = await this.rotate(lease);
      const realm = setup.company.realm;
      if (this.now() - pending.started > 15 * 60_000 || pending.error === "qbo_discovery_pagination") {
        const root = await this.verifyRoot(access, realm, pending.root.id, pending.id);
        pending = { id: pending.id, root, stage: "customers", pages: 0, examined: 0, rows: [], started: this.now() };
      }
      if (pending.stage === "customers") {
        const data = await this.provider!.descendantPage(access, realm, pending.root, pending.pages + 1, undefined, pending.id);
        if (data.fingerprint === pending.fingerprint) throw new QboDiscoveryError("qbo_discovery_pagination", 409);
        const rows = [...pending.rows, ...data.records];
        if (rows.length >= 100) throw new QboDiscoveryError("qbo_discovery_scope_limit", 422);
        if (new Set(rows.map(row => row.id)).size !== rows.length) throw new QboDiscoveryError("qbo_discovery_pagination", 409);
        const next: PendingDiscovery = { id: pending.id, root: pending.root, started: pending.started, rows, pages: pending.pages + 1,
          examined: pending.examined + data.examined, fingerprint: data.fingerprint, stage: data.more ? "customers" : "scope" };
        await this.saveDiscovery(lease, next);
        return { discovery: progress(next) };
      }
      const root = await this.verifyRoot(access, realm, pending.root.id, pending.id);
      if (root.name !== pending.root.name) throw new QboDiscoveryError("qbo_discovery_pagination", 409);
      const customers = verifiedDescendants([root, ...pending.rows], root.id);
      const cursors = pending.cursors ?? [];
      const native = await this.provider!.projectPage(access, realm, new Set(customers.map(row => row.id)),
        AbortSignal.timeout(10_000), cursors.at(-1));
      const projects = [...(pending.projects ?? []), ...native.projects];
      const excludedProjects = [...(pending.excludedProjects ?? []), ...native.excludedProjects];
      const discoveredKeys = [...projects.map(row => row.key), ...excludedProjects];
      if (new Set(discoveredKeys).size !== discoveredKeys.length || native.after && cursors.includes(native.after))
        throw new QboDiscoveryError("qbo_discovery_pagination", 409);
      if (projects.length + customers.length - 1 > 200 || native.after && cursors.length >= 19)
        throw new QboDiscoveryError("qbo_discovery_scope_limit", 422);
      if (native.after) {
        const { error: _error, ...checkpoint } = pending;
        const next = { ...checkpoint, projects, excludedProjects, cursors: [...cursors, native.after] };
        await this.saveDiscovery(lease, next);
        qboDiagnostic("projects", { outcome: "ok", operation: pending.id, page: next.cursors.length, examined: native.examined });
        return { discovery: progress(next) };
      }
      const next = this.discoveredBinding({
        id: pending.id, root, customers: [], projects: [], links: {}, newlyDiscovered: [],
      }, customers, projects, excludedProjects);
      try {
        await this.guarded(lease, async tx => {
          tx.update(lease.ref, { "setup.binding": next, "setup.pendingDiscovery": null, lastFailedAt: null });
          this.invalidateMirror(tx, lease.root);
          this.audit(tx, lease.root, actor, "qbo-customer-bound", root.id);
        }, "binding-finalization");
      } catch { throw new QboDiscoveryError("qbo_discovery_storage"); }
      qboDiagnostic("binding", { outcome: "ok", operation: pending.id, page: pending.pages, examined: pending.examined });
      qboDiagnostic("projects", { outcome: "ok", operation: pending.id, examined: pending.examined,
        durationMs: this.now() - pending.started });
      return { ok: true };
    } catch (error) {
      const detail = error instanceof QboDiscoveryError ? error : new QboDiscoveryError("qbo_discovery_provider");
      const reset = detail.code === "qbo_discovery_pagination";
      const next: PendingDiscovery = reset ?
        { id: pending.id, root: pending.root, error: detail.code, stage: "customers", pages: 0, examined: 0, rows: [], started: this.now() } :
        { ...pending, error: detail.code };
      await this.saveDiscovery(lease, next).catch(() => undefined);
      qboDiagnostic(pending.stage === "scope" ? "projects" : "binding", { outcome: "failed", operation: pending.id,
        page: pending.pages, examined: pending.examined, durationMs: this.now() - pending.started, code: detail.code,
        providerStatus: detail.providerStatus });
      throw detail;
    }
  }
  private async discover(access: string, setup: Setup, binding: Binding, deadline: AbortSignal): Promise<Binding> {
    const customers = await this.provider!.customers(access, setup.company.realm, binding.root.id, deadline);
    const native = await this.provider!.projects(access, setup.company.realm, new Set(customers.map(row => row.id)), deadline);
    return this.discoveredBinding(binding, customers, native.projects, native.excludedProjects);
  }
  private discoveredBinding(binding: Binding, customers: QboCustomer[], native: QboSourceProject[], excludedProjects: string[]) {
    const ids = customers.map(customer => customer.id);
    const jobs: QboSourceProject[] = customers.slice(1).map(job => ({
      key: "job:" + job.id, id: job.id, name: job.name, active: job.active, customerId: job.id, kind: "job",
    }));
    const projects = [...jobs, ...native];
    if (projects.length > 200) throw new QboDiscoveryError("qbo_discovery_scope_limit", 422);
    const prior = new Set(binding.projects.map(project => project.key));
    const current = new Set(projects.map(project => project.key));
    const blockedProjectKeys = [...new Set([...excludedProjects, ...(binding.blockedProjectKeys ?? []), ...prior,
      ...Object.keys(binding.links)])].filter(key => !current.has(key)).sort();
    if (blockedProjectKeys.length > 2000) throw new QboDiscoveryError("qbo_discovery_scope_limit", 422);
    return { ...binding, root: customers[0], customers: ids, projects, blockedProjectKeys, discoveredAt: new Date(this.now()).toISOString(),
      newlyDiscovered: projects.filter(project => !prior.has(project.key)).map(project => project.key) };
  }

  private async fence(lease: Awaited<ReturnType<QboInvoices["claim"]>>, next: Binding) {
    const customers = new Set(next.customers);
    const projects = new Set(next.projects.map(project => project.key));
    await this.guarded(lease, async tx => {
      const ref = this.mirror(lease.root);
      const mirror = this.verifiedMirror(await tx.get(ref));
      tx.update(lease.ref, { "setup.binding": next });
      if (mirror?.scope !== this.bindingScope(lease.scope, next)) return;
      const approvals = { ...mirror.approvals };
      for (const row of mirror.rows) {
        if (!customers.has(row.customerId) || row.sourceProjects?.some(key => !projects.has(key))) delete approvals[row.id];
      }
      tx.update(ref, { approvals });
    }, "sync");
  }

  private async synchronize(authorize: Authorize, actor: string) {
    const lease = await this.claim(authorize);
    try {
      if (lease.setup && (!lease.setup.confirmed || !lease.setup.binding || lease.setup.pendingDiscovery))
        throw new QboDiscoveryError("qbo_discovery_required", 409);
      const access = await this.rotate(lease);
      const binding = lease.setup?.binding;
      let scope = lease.scope;
      let rows: InvoiceSource[];
      if (lease.setup && binding) {
        const company = lease.setup.company;
        const deadline = AbortSignal.timeout(120_000);
        let next: Binding;
        try {
          next = await this.discover(access, lease.setup, binding, deadline);
        } catch (error) {
          if (error instanceof QboDiscoveryError && error.code === "qbo_customer_invalid")
            await this.fence(lease, { ...binding, customers: [], projects: [], newlyDiscovered: [] });
          throw error;
        }
        const keys = new Set(next.projects.map(project => project.key));
        // Apply the verified access fence before fetching invoices. The successful mirror is replaced only after every page.
        await this.fence(lease, next);
        scope = this.bindingScope(lease.scope, binding);
        const discovered = await this.provider!.forScope(company.realm, next.customers, company.currency).invoices(
          access, { keys }, deadline,
        );
        rows = discovered.map(row => ({ ...row, projectIds: projectLinks(row, next) }));
        await this.guarded(lease, async tx => {
          tx.update(lease.ref, { "setup.binding.held": rows.filter(row => invoiceClass(row, next) === "verification").length });
        }, "sync");
      } else {
        rows = await this.provider!.invoices(access);
      }
      const syncedAt = new Date(this.now()).toISOString();
      await this.guarded(lease, async tx => {
        const ref = this.mirror(lease.root);
        const previous = this.verifiedMirror(await tx.get(ref));
        const approvals = Object.fromEntries(rows.filter(row => previous?.scope === scope &&
          revisionOf(previous.approvals[row.id]) === invoiceRevision(row) &&
          (row.projectIds.length || audienceOf(previous.approvals[row.id])?.length || pdfRevisionOf(previous.approvals[row.id]))).map(row => {
            const approval = previous!.approvals[row.id];
            if (typeof approval !== "object" || !approval.pdfRevision || verifiedPdf(approval, row)) return [row.id, approval];
            const { pdfRevision: _obsolete, ...remaining } = approval;
            return [row.id, remaining];
          }));
        const doc = { scope, rows, approvals, syncedAt, ...(binding && { financeScopeVersion: 1 }), configRevision: this.configRevision() };
        if (Buffer.byteLength(JSON.stringify(doc), "utf8") > 700_000) throw Error("QBO invoice scope too large");
        tx.set(ref, doc);
        tx.update(lease.ref, { busy: null, lastFailedAt: null });
        this.audit(tx, lease.root, actor, "qbo-invoices-synced", lease.root.id);
      }, "sync");
      return { count: rows.length };
    } catch (error) {
      await this.guarded(lease, async tx => {
        tx.update(lease.ref, { lastFailedAt: new Date(this.now()).toISOString() });
        this.audit(tx, lease.root, actor, "qbo-invoices-sync-failed", lease.root.id);
      }, "sync").catch(() => undefined);
      throw error;
    } finally { await this.release(lease); }
  }
  async disconnect(tenant: string, who: VerifiedIdentity) {
    const lease = await this.claim(tx => this.operator(tx, tenant, who));
    try {
      const token = this.unseal(lease.token!, lease.scope);
      await this.guarded(lease, async (tx, current) => {
        // Clear OAuth state and financial visibility first, retaining the lease
        // until the provider call finishes so a reconnect cannot race revocation.
        tx.set(lease.ref, { busy: current.busy! });
        this.invalidateMirror(tx, lease.root);
        this.audit(tx, lease.root, who.subject, "qbo-invoices-disconnected", tenant);
      }, "disconnect");
      try {
        await this.provider!.revoke(token);
        return { ok: true, revoked: true };
      } catch {
        qboDiagnostic("disconnect", { outcome: "failed", code: "qbo_revocation_unconfirmed" });
        return { ok: true, revoked: false };
      }
    } finally { await this.release(lease); }
  }
}
