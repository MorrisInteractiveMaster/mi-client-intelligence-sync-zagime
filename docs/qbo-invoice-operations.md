# QuickBooks Online invoice discovery · owner activation and recovery

An active, verified Morris employee with access to the tenant connects QuickBooks, confirms the company identity and chooses the customer in **Invoices**. The platform persists the verified company realm, customer root and reviewed links in the existing named Firestore database. QuickBooks Time keeps its independent 06:00 America/Regina job. Invoice automation retains its separate 07:00 America/Regina schedule.

## V6.3.5 · Client finance visibility and staff preview

The invoices register uses the verified QuickBooks customer and enabled profile. Staff open **Preview client invoices** to see the full customer register by default, including when there are no active client profiles or published project reports. Use **Finance preview** to select a specific profile and verify its restricted view. Preview never changes a profile’s live permissions.

A platform administrator opens **Client finance access** in the Morris Invoices banner, finds the intended profile by its verified account name or email, and confirms **Grant tenant finance access**. The grant persists through future synchronizations. Profiles with project-only access keep those restrictions. Membership revocation removes the tenant-wide grant. Account labels are loaded by exact membership UID through the existing Auth read permission. They appear only in the administrator workflow. [Identity Platform account lookup](https://docs.cloud.google.com/identity-platform/docs/reference/rest/v1/projects.accounts/lookup)

The full preview and tenant-wide finance profiles include amounts billed to the verified root customer or an authorized descendant when project identification or the internal mapping still needs review. The register labels those invoices **Project verification required**. Explicit conflicting customer references, invalid references and projects known to be outside the verified scope prevent finance exposure. An identifier previously in scope stays blocked if it disappears from the verified hierarchy until Intuit verifies it again. Keep the four reviewed project mappings and check remaining project references against Intuit metadata rather than assigning them from invoice text.

Approved PDF access is evaluated independently for every request. Unknown project references still prevent sharing the original document even when its summary is visible.

### Owner-controlled image-only release

Use the current [V6.3.4 image-only procedure](#owner-controlled-image-only-rollout) below with the reviewed **merged V6.3.5 SHA** as `REVIEWED_SHA`. Use the existing three pinned Secret Manager versions and keep the invoice schedule off.

1. Define the runbook functions and run `qpreflight && qcheck_v632_role` for the read-only checks.
2. After build approval, set `REVIEWED_SHA`, the approved source bucket and public build variables. Run `qbuild` and record the successful regional build ID as `Q_BUILD`.
3. With candidate approval, run `qcandidate_v634` to verify and create the zero-traffic image-only candidate. Check private routes deny unauthenticated requests and confirm the candidate retains the serving revision’s runtime and pinned secrets.
4. After separate traffic approval, run `qpromote "$Q_REV"`. Open the canonical URL and compare the existing staff register with **Full customer finance preview** at the same cutoff. Grant and verify a designated finance profile, then check a restricted profile. Run one manual sync and confirm the grant and approved PDF controls persist. Check flagged records against authoritative project references and reconcile balances before enabling invoice automation.
5. If needed, run `qrollback` to restore the recorded traffic. Profile grants and sync results persist after an image rollback, and an older revision can omit otherwise customer-owned invoices whose project references are unresolved.

## V6.3.4 · Automatic invoice summaries and financial dashboard

A complete successful sync makes verified invoice summaries available to enabled client profiles with the necessary financial access. Tenant-wide finance access is off by default. A platform administrator can open **Invoices → Manage QuickBooks connection and project mappings → Client finance access**, identify an enabled profile, and grant or revoke access there. Restricted profiles retain their project grants and any existing direct-invoice audience. Revoking a client membership also removes its tenant-wide finance grant. Re-enabling that membership requires a new finance grant. Granting financial access does not change project publication or grant access to private project descriptions, notes, budgets, or time records. Staff preview applies the selected profile's invoice scope in both published and draft modes.

A complete V6.3.4 sync establishes the new scope. Until that sync succeeds, the existing verified snapshot and legacy visibility remain in use. Root invoices without a project relationship appear under **Direct client**. Invoices with verified source relationships and reviewed mappings appear under **Project invoice**. Verified customer-owned invoices awaiting internal mapping can appear in the tenant-wide finance register under **Needs verification**. Conflicting ownership or unverified source references stay private. QBO job IDs and native project IDs are distinct. A native ProjectRef needs a relationship from the provider's native project inventory. A verified native project owned by a child customer can inherit the reviewed link for that job when the relationship is unambiguous. Free text only helps staff investigate. If the provider does not return the native relationship under the current company, subscription and OAuth scope, the invoice remains unresolved. No scope upgrade or reauthorization is required for the image update.

Review each remaining **Needs verification** entry against its CustomerRef, job hierarchy and, when present, invoice or line ProjectRef. Correct the confirmed source-project link once in the project inventory. A reviewed mapping applies across existing and future synchronized invoices referencing that source. The nine previously unassociated rows require this live reconciliation. Preserve the four reviewed mappings and check that the first complete sync still reconciles the full customer register.

Client summary visibility is independent of original document sharing. Use **View invoice** to review the actual QuickBooks document, then **Share reviewed PDF**. Use **Withdraw PDF access** to revoke the document without removing its authorized summary. Provider ownership, revision, applicable project access and enabled membership are checked again for each original file request.

The overdue composition uses the overdue balance divided by the outstanding balance in the same currency. Settlement uses the sum of invoice amount less balance divided by total invoiced. Settlement can include credits and adjustments. Exceptional balances outside the original invoice range are surfaced explicitly and can make a bounded settlement percentage unavailable. The optional issuance cohort view shows current outstanding amounts grouped by issue month.

### Owner-controlled image-only rollout

In Cloud Shell, define the [read-only preflight](#1--read-only-production-preflight), `qcheck_v632_role`, [approved build](#3--approved-build-and-zero-traffic-verification), `qcandidate_image_only`, `qpromote` and `qrollback` functions below. Use the reviewed **merged** V6.3.4 commit as `REVIEWED_SHA`.

```bash
qcandidate_v634() {
  Q_READY=0
  local prior="${Q_PRIOR:-}"
  local serving="${prior%=100}"
  [[ "$serving" =~ ^mi-client-prod-dashboard-[a-z0-9-]+$ && "$prior" == "$serving=100" ]] || return 1
  qcheck_v632_role || return 1
  qcandidate_image_only "$serving" manual-only
}

# Read-only preflight
qpreflight && qcheck_v632_role
# After build approval and setting the reviewed merged SHA and public build values
qbuild
# After setting Q_BUILD to the successful regional build ID and approving the candidate
qcandidate_v634
# After candidate verification and separate traffic approval
qpromote "$Q_REV"
# To restore the prior traffic if needed
# qrollback
```

Verify the candidate's image, runtime identity, named database, origin, pinned QBO secrets and single prior traffic target. After promotion, use the canonical origin and run one manual sync. Verify the complete staff register against QuickBooks at the same date and cutoff. The November 30 reconciliation was 17 invoices, CAD 187,316.37 invoiced, CAD 24,656.00 outstanding, CAD 17,765.37 overdue and CAD 6,890.63 due that day. Compare the nine project associations against provider data. Verify an explicitly granted finance profile, a restricted profile, and a revoked or disabled profile. Confirm the original PDF is unavailable until independently shared and that withdrawal revokes the file. Keep invoice automation disabled until live acceptance. The 06:00 America/Regina Time job requires no changes.

If necessary, use `qrollback` to restore the prior revision and legacy client visibility behavior. The new image uses the existing Firestore records. An image rollback does not reverse grant changes, mapping reviews, sync updates, PDF review or token rotation. Recheck client summary and PDF scope at the restored revision and reconcile recent access changes. Keep both the existing binding and invoice automation settings intact.

## V6.3.3 · Reconcile the complete invoice register and review original PDFs

The previous sync queried the approved root and verified descendants, then dropped customer-owned invoices whose project references could not be resolved. V6.3.3 separates financial ownership from project mapping. The staff register retains every verified customer-owned invoice returned by a complete sync. Root invoices without a project relationship are **Direct client**. A verified and fully mapped relationship is a **Project invoice**. An unresolved or unmapped relationship is **Project verification required** and remains private. Existing project mappings apply to future invoices and to previously synchronized invoices when staff link the source project in **Manage QuickBooks connection and project mappings**.

The register keeps each invoice once. Financial comparisons use integer minor units and separate currencies. Shared invoices appear once in consolidated totals and are listed separately when a single project cannot claim the full amount. A parent can include a shared invoice once if every linked project is in that parent’s branch. Settled invoice value includes credited or otherwise adjusted balances. Issuance cohorts show current balances by invoice date. They do not show historical balances, cash collected or payment dates.

**View invoice** requests the original provider-rendered PDF. Morris staff can mark it reviewed before approval. Approval without a review shares only the eligible invoice summary. For an existing approval, use **Share reviewed PDF** after reviewing the document. An approved original is accessible only to the same authorized client profiles and projects. A material provider record change, changed approval, removed access or unverifiable project relationship blocks subsequent PDF requests. A new sync preserves eligible summary approvals and requires renewed PDF review for a changed provider document. PDF requests use the existing refresh lock, verify current customer and project ownership and compare the provider invoice before and after retrieval. The portal parses PDFs in a dedicated worker and renders pages on canvas with interactive annotations disabled and retains PDF bytes in browser memory for viewing. Distinct view, print and download requests are authorized and audited. The platform stores no PDFs. [Intuit Invoice API](https://developer.intuit.com/app/developer/qbo/docs/api/accounting/most-commonly-used/invoice)

### Owner-controlled image-only rollout

Define the existing [read-only preflight](#1--read-only-production-preflight), `qcheck_v632_role`, [approved build](#3--approved-build-and-zero-traffic-verification), `qcandidate_image_only`, `qpromote` and `qrollback` functions below in Cloud Shell. Use the reviewed **merged** V6.3.3 SHA and the current serving revision.

```bash
qcandidate_v633() {
  Q_READY=0
  local prior="${Q_PRIOR:-}"
  local serving="${prior%=100}"
  [[ "$serving" =~ ^mi-client-prod-dashboard-[a-z0-9-]+$ && "$prior" == "$serving=100" ]] || return 1
  qcheck_v632_role || return 1
  qcandidate_image_only "$serving" manual-only
}
# Read-only checks: qpreflight, then qcheck_v632_role.
# After build approval, set REVIEWED_SHA and approved public build settings, then qbuild.
# Record the successful regional build ID as Q_BUILD. After candidate approval: qcandidate_v633
# After candidate verification and separate promotion approval: qpromote "$Q_REV"
# To restore the recorded prior traffic: qrollback
```

1. At the existing production origin, open **Invoices** as authorized Morris staff. Confirm the existing company, root customer and four mappings are present.
2. Open **Manage QuickBooks connection and project mappings**, then **Sync invoices**. Compare the count and direct, project and verification categories with the approved QuickBooks customer register. Staff should be able to account for the nine previously held invoices. Leave any unresolved project invoice private.
3. Compare CAD outstanding, overdue and due-today values against QuickBooks at the same cutoff and Regina date. November 30 references were **CAD 24,656.00 outstanding**, **CAD 17,765.37 overdue** and **CAD 6,890.63 due that day**. These figures are historical checkpoints and do not establish the current balances.
4. Open a representative linked invoice with **View invoice** and compare the original PDF to QuickBooks. Mark it reviewed only after checking the actual document for confidential material. Test the approved client profile and a profile without the required access. Review current-date alerts and project rollups. Reconcile the import before enabling the independent invoice schedule.
5. For rollback, restore prior traffic with `qrollback`. The previous image can read the mirror and approval records, but it lacks the PDF route and will exclude unresolved rows again on its next sync. Keep invoice automation off during rollback and reconciliation. An image rollback does not reverse token rotations or client approval actions.

## V6.3.2 · Resume the saved binding with the restricted Firestore role

On November 30, 2026, production refreshed OAuth, verified the customer, discovered four candidate jobs or projects, and saved the discovery checkpoint. Finalization then returned `qbo_discovery_storage` at 15:39:51 and 15:45:09 UTC. The deployed finalization called a document delete, which requires `datastore.entities.delete`. The reviewed production role has only database get and metadata get, entity create, get, list and update. This confirms a permission mismatch. The original Firestore exception was suppressed, so permission denial is the inferred cause of those exact requests. [Firestore Native mode permissions](https://docs.cloud.google.com/firestore/native/docs/security/iam#required_permissions_for_api_methods)

V6.3.2 commits the new binding, clears the checkpoint, overwrites the old mirror with an unscoped marker, and appends the audit event in one transaction. The marker contains no invoice rows, approvals, scope, or sync time. Both views report balances unavailable until a successful complete sync establishes the new mirror. Same-company reconnect preserves the current binding and approvals. A confirmed disconnect clears persisted OAuth state and the mirror before attempting remote revocation. If Intuit cannot confirm revocation, the workspace stays disconnected and tells staff to review access in QuickBooks.

| QBO write path | Firestore changes |
| --- | --- |
| Connect, reconnect, token refresh and leases | Create or update connection and audit documents. |
| Discovery checkpoint and cancellation | Update checkpoint fields. Cancellation keeps the current binding and mirror. |
| First binding and replacement | Update the connection, replace the entire mirror with a marker, and create an audit document atomically. |
| Project linking, invoice approval and withdrawal | Update links, mirror rows or the approval map. Removing an approval from a map does not delete a document. |
| Manual and scheduled sync | Update the scope fence and status, replace the mirror after a successful full sync, and create audit events. |
| Confirmed disconnect | Replace the connection with a temporary lease-only record and the mirror with an unscoped marker. Release the lease after revocation completes or times out. |

The emulator suite applies the production role's six-permission allowlist at the Admin SDK RPC boundary. It proves that direct and transactional document deletions are denied. The lifecycle exercises a failed atomic finalization, a saved stage-scope checkpoint with four jobs, retry without reauthorizing, manual and scheduled synchronization, linking, approval and withdrawal, balance refresh, binding replacement, disconnect and reconnect.

### Image-only rollout

After merge, use the reviewed **merged** SHA. In Cloud Shell, define and run the [read-only preflight](#1--read-only-production-preflight), and define `qbuild`, `qcandidate_image_only`, `qpromote` and `qrollback` from this runbook. Set the approved public build settings and source bucket in the build section. Use the current serving revision as the runtime reference. Skip the secret provisioning section for this release.

```bash
qcheck_v632_role() {
  local expected actual
  expected=$(printf '%s\n' datastore.databases.get datastore.databases.getMetadata \
    datastore.entities.create datastore.entities.get datastore.entities.list datastore.entities.update | LC_ALL=C sort)
  actual=$(qg iam roles describe miClientProductionData --project="$Q_PROJECT" --format=json |
    jq -er '.includedPermissions | sort | join("\n")') || return 1
  [[ "$actual" == "$expected" ]] || return 1
}

qcandidate_v632() {
  Q_READY=0
  local prior="${Q_PRIOR:-}"
  local serving="${prior%=100}"
  [[ "$serving" =~ ^mi-client-prod-dashboard-[a-z0-9-]+$ && "$prior" == "$serving=100" ]] || return 1
  qcheck_v632_role || return 1
  qcandidate_image_only "$serving" manual-only
}

qdiagnose_v632_storage() {
  local revision="${1:-${Q_REV:-}}"
  [[ "$revision" =~ ^mi-client-prod-dashboard-[a-z0-9-]+$ ]] || return 1
  qg logging read "resource.type=\"cloud_run_revision\" AND resource.labels.revision_name=\"$revision\" AND jsonPayload.event=\"qbo_storage\"" \
    --project="$Q_PROJECT" --freshness=24h --limit=100 \
    --format='table(timestamp,jsonPayload.operation,jsonPayload.classification)'
}

# Read-only role check after preflight:
# qcheck_v632_role
# After build approval, with the reviewed merged SHA and public build settings:
# qbuild
# Record the successful regional build ID in Q_BUILD, then after candidate approval:
# qcandidate_v632
# After successful candidate verification and separate traffic approval:
# qpromote "$Q_REV"
# If needed, use the recorded prior traffic for rollback:
# qrollback
```

At the canonical production origin, open **Invoices** as authorized Morris staff. Keep the existing connection and confirmed company. Use **Retry discovery** or **Resume discovery** for the saved customer. A checkpoint older than 15 minutes rechecks hierarchy pages under the same saved operation ID before finalization. Verify **Customer setup complete**, check discovered projects and links, and confirm **Sync invoices** is available. Confirm balances show as unavailable before the first successful sync. Run one staff-only **Sync invoices** and reconcile the scope, currency, totals and balances. Verify client invoice visibility separately using an approved profile. Keep automatic invoice synchronization disabled until reconciliation. Do not test disconnect or a customer replacement against the existing production binding.

If a write fails, use `qdiagnose_v632_storage "$Q_REV"` and the existing discovery log command. Storage entries contain the allowlisted operation and classification only, such as `permission-denied`, `transaction-conflict`, `invalid-document-data`, `storage-timeout`, or `failed-precondition`. They contain no raw Firestore error, document data, or provider response. Rolling back the image does not restore cleared snapshots or approvals. V6.3.1 ignores the unscoped marker and can read a completed binding, but its delete-based finalization and disconnect remain incompatible with the restricted role.

## V6.3.1 · Search the connected company without reconnecting

V6.3 automatically checked five 100-record pages before yielding to manual navigation. That limit could miss a valid customer late in a large company directory. The production observations establish that the old search did not find the expected record. They do not establish its exact position or why following pages manually failed.

Open **Invoices**, leave the confirmed company connected, and search for **Zagime**, **Zagimē**, or another part of the customer name. Search checks QuickBooks' supported `DisplayName` filter first, then eligible spelling variants. It verifies the partial name locally without case or accents and keeps the spelling returned by QuickBooks in the picker. If those queries yield no eligible match, the picker automatically checks the company inventory in pages of up to 1,000 provider records and reports records checked. It verifies the starting and ending `COUNT(*)` before a fresh scan can report completion. Use **Search entire customer inventory** if name results are available but the intended customer is absent. [Intuit Customer API](https://developer.intuit.com/app/developer/qbo/docs/api/accounting/most-commonly-used/customer) · [Intuit query syntax](https://static.developer.intuit.com/output_html/qbo/docs/learn/explore-the-quickbooks-online-api/data-queries.html)

Use **Pause search** and **Resume search** to continue with the last checked page in the same tab. For a provider limit or timeout, use **Retry search** after waiting. An expired checkpoint or inconsistent inventory requires starting again. Runtime instances can share signed checkpoints, though each completed identity index is local to its instance for up to ten minutes. This index contains only selectable customer IDs, names and active status. Search and Browse include inactive customers and exclude jobs as binding candidates. In Browse, a page of jobs can contain no selectable customer while **Next customer results** remains available. Choose the exact match and use **Confirm customer binding** to start the existing verified discovery process. Search alone does not change the prior binding or retrieve invoices.

After merge and owner approval, define [read-only preflight](#1--read-only-production-preflight), [approved build](#3--approved-build-and-zero-traffic-verification) and `qcandidate_image_only` below in the interactive Cloud Shell. Use the reviewed **merged** commit for `REVIEWED_SHA` and the successful regional build ID for `Q_BUILD`. The image-only candidate uses the currently serving revision as its reference, retaining the runtime identity, current environment, pinned QBO secret versions and disabled invoice schedule.

```bash
qcandidate_v631() {
  Q_READY=0
  local prior="${Q_PRIOR:-}"
  local serving="${prior%=100}"
  [[ "$serving" =~ ^mi-client-prod-dashboard-[a-z0-9-]+$ && "$prior" == "$serving=100" ]] || return 1
  qcandidate_image_only "$serving" manual-only
}

# After read-only preflight, an approved build and separate candidate approval:
# qcandidate_v631
# Run qpromote only after candidate verification and separate traffic approval.
# Use the recorded traffic for qrollback if needed.
```

After promotion, verify the company is still connected and confirmed. Search the expected name with and without accents, verify the reference ending against the known QuickBooks customer, explicitly bind if needed, and wait for **Customer setup complete**. Reconcile the first staff-only invoice sync before separately approving invoice visibility or enabling invoice automation. The candidate tag uses a different origin from the approved OAuth callback. Use the standard production origin for the owner-controlled authenticated check after promotion. This release requires no new infrastructure or QuickBooks Time changes.

## V6.3 · Resume customer discovery on the existing connection

The November 27 production evidence confirms that OAuth, company confirmation and customer search succeeded. The three binding attempts then returned HTTP 503 after 21–25 seconds. The old code put exact customer verification, company-wide Customer paging, optional native Project discovery and binding persistence in one request. It returned the same 503 for several provider and validation failures. Those request logs do not identify the failing phase. The former 2,500-row ceiling, malformed customer data, upstream errors or throttling, timeouts, and native Projects responses are possible causes. None is established as the incident’s provider-level cause.

V6.3 verifies and saves the selection first. Discovery then checkpoints one page at a time, and exposes measured progress and a retry action. A renamed root or inconsistent pagination restarts verification. An interrupted request can be resumed from the last committed checkpoint, and checkpoints older than 15 minutes restart verification. The old approved scope stays intact until a replacement is fully verified. Invoice sync remains blocked during discovery and cancellation retains the prior binding, if any. No QBO credentials, OAuth replay or customer ID entry are required.

Intuit documents `FullyQualifiedName` as filterable and sortable. Discovery selects candidate paths under the verified root, then requires every candidate’s `ParentRef` chain to reach the exact root ID. A percent sign in a root name requires scanning broader Customer metadata pages with local path and relationship checks. The scan has no 2,500-record inventory ceiling. It stores only verified-scope candidate metadata and a page fingerprint. Invoice retrieval remains bounded to the completed set of IDs. The existing limits of 100 verified customers and 200 projects remain. See V6.3.1 above for the current search and browse behavior. [Intuit Customer API](https://developer.intuit.com/app/developer/qbo/docs/api/accounting/most-commonly-used/customer) · [Intuit query syntax](https://static.developer.intuit.com/output_html/qbo/docs/learn/explore-the-quickbooks-online-api/data-queries.html)

The following operator command only reads Cloud Logging. Run it after an authorized attempt. It prints allowlisted structured fields and does not print provider bodies or authorization data.

```bash
qdiagnose_discovery() {
  local revision="${1:-${Q_REV:-}}"
  [[ "$revision" =~ ^mi-client-prod-dashboard-[a-z0-9-]+$ ]] || return 1
  qg logging read "resource.type=\"cloud_run_revision\" AND resource.labels.revision_name=\"$revision\" AND jsonPayload.event=\"qbo_discovery\"" \
    --project="$Q_PROJECT" --freshness=24h --limit=100 \
    --format='table(timestamp,jsonPayload.stage,jsonPayload.outcome,jsonPayload.operation,jsonPayload.page,jsonPayload.examined,jsonPayload.durationMs,jsonPayload.providerStatus,jsonPayload.code)'
}
# After sourcing the qg helper from preflight:
# qdiagnose_discovery "$Q_REV"
```

For the production rollout, run the existing [read-only preflight](#1--read-only-production-preflight) and [approved build](#3--approved-build-and-zero-traffic-verification) with the reviewed merged V6.3 commit. With the successful regional build ID in `Q_BUILD`, run `qcandidate_v63` below. It retains the current environment, runtime identity and three pinned version-one secrets and requires invoice automation to be disabled. The command prepares a zero-traffic candidate only when separately approved.

```bash
qcandidate_v63() {
  Q_READY=0
  local revision=mi-client-prod-dashboard-00032-duq
  [[ "${Q_PRIOR:-}" == "$revision=100" ]] || return 1
  jq -e '.spec.template.spec.containers[0].env |
    all(.[]; .name!="QBO_INVOICES_SCHEDULE_ENABLED" or .value=="false")' "$Q_EVIDENCE/before.json" >/dev/null || return 1
  qcandidate_image_only "$revision" manual-only
}
# After separate owner approval for candidate deployment:
# if qcandidate_v63; then printf 'Review the V6.3 candidate before approving promotion.\n'; fi
```

After approved promotion, open **Invoices** at the existing production origin. Keep the connected company and confirmed company identity. Search for Zagime or browse, select the correct result, confirm, then wait for **Customer setup complete**. Retry discovery in place if needed. Use **Sync invoices** once verification is complete, reconcile the first staff-only import, and review client approvals separately. Keep automated invoice scheduling disabled until reconciled. Use the recorded prior traffic for [rollback](#6--rollback).

## V6.2 · Diagnose connection access and deploy with the existing credentials

V6.1 admitted verified Morris employees to the invoice workspace but required the single `MORRIS_PLATFORM_ADMIN_UID` for connection, discovery, sync and invoice approval. The shared unavailable state concealed whether the caller lacked permission or the integration was disabled. V6.2 authorizes those invoice operations through the existing tenant-scoped Morris staff verifier. The server verifies the Microsoft tenant, provider account, active Entra member status and corporate UPN. The platform administrator UID still controls unrelated administration. Disconnect requires explicit confirmation, and the application records the verified actor for management actions.

- Sign in using **Sign in with Microsoft** with the authorized Morris work account. If access fails, have the existing administrator verify Entra membership, that the account is enabled, and the tenant assignment. Sign out and back in to renew proof. A personal or guest account with a corporate-looking email cannot grant access.
- If **Integration disabled** appears after staff admission, check that the active revision enables QBO for the existing tenant. The verified version-one secret bindings establish that the credentials are wired to the candidate. They do not establish that the candidate is receiving traffic or that OAuth has been authorized.
- **Connect QuickBooks Online** means the integration is available and no connection is established. Use the Intuit popup, confirm the company, then select the customer. Select **Sync invoices** for a staff-only initial read. Verify financial scope and balances before separately approving any client visibility.

For the V6.2 image-only release, run [read-only preflight](#1--read-only-production-preflight) and define `qbuild` using the [approved build procedure](#3--approved-build-and-zero-traffic-verification). Verify the reviewed merged SHA, submit the build with the existing build account, and record the successful regional build ID as `Q_BUILD`. Use the following candidate function **in place of** the general `qcandidate` function. It stops if the expected setup differs from the latest service template. Keep the existing version-one secrets and runtime grants. [Cloud Run deployment flags](https://docs.cloud.google.com/sdk/gcloud/reference/run/deploy)

```bash
qcandidate_image_only() {
  Q_READY=0
  local pinned="${1:-mi-client-prod-dashboard-00030-gel}"
  local pin_check='(.containers[0].env | map({key:.name,value:.}) | from_entries) as $e |
    $e.QBO_INVOICES_ENABLED.value=="true" and $e.QBO_INVOICES_TENANT.value==$tenant and
    $e.QBO_INVOICES_CLIENT_ID.valueFrom.secretKeyRef=={name:"mi-qbo-invoices-client-id",key:"1"} and
    $e.QBO_INVOICES_CLIENT_SECRET.valueFrom.secretKeyRef=={name:"mi-qbo-invoices-client-secret",key:"1"} and
    $e.QBO_INVOICES_TOKEN_KEY.valueFrom.secretKeyRef=={name:"mi-qbo-invoices-token-key",key:"1"}'
  [[ -n "${Q_EVIDENCE:-}" && -n "${Q_BUILD:-}" ]] || return 1
  Q_IMAGE=$(python3 scripts/production-build.py verify --build-id "$Q_BUILD" --revision "$REVIEWED_SHA" --source-bucket "$SOURCE_BUCKET") || return 1
  [[ "$Q_IMAGE" =~ @sha256:[a-f0-9]{64}$ ]] || return 1
  qg run revisions describe "$pinned" --project="$Q_PROJECT" --region="$Q_REGION" --format=json > "$Q_EVIDENCE/v61.json" || return 1
  qg run services describe "$Q_SERVICE" --project="$Q_PROJECT" --region="$Q_REGION" --format=json > "$Q_EVIDENCE/live.json" || return 1
  [[ $(qtraffic "$Q_EVIDENCE/live.json") == "$Q_PRIOR" ]] || return 1
  jq -e --arg tenant "$Q_TENANT" ".spec | $pin_check" "$Q_EVIDENCE/v61.json" >/dev/null || return 1
  jq -e --arg tenant "$Q_TENANT" ".spec.template.spec | $pin_check" "$Q_EVIDENCE/live.json" >/dev/null || return 1
  if [[ "${2:-}" == manual-only ]]; then
    jq -e '.spec.template.spec.containers[0].env |
      all(.[]; .name!="QBO_INVOICES_SCHEDULE_ENABLED" or .value=="false")' "$Q_EVIDENCE/live.json" >/dev/null || return 1
  fi
  Q_TAG="v62-${REVIEWED_SHA:0:8}-$(date -u +%H%M%S)"
  qg run deploy "$Q_SERVICE" --project="$Q_PROJECT" --region="$Q_REGION" --image="$Q_IMAGE" --no-traffic --tag="$Q_TAG" || return 1
  qg run services describe "$Q_SERVICE" --project="$Q_PROJECT" --region="$Q_REGION" --format=json > "$Q_EVIDENCE/candidate.json" || return 1
  [[ $(qtraffic "$Q_EVIDENCE/candidate.json") == "$Q_PRIOR" ]] || return 1
  Q_REV=$(jq -er --arg tag "$Q_TAG" '.status.traffic[] | select(.tag==$tag) | .revisionName' "$Q_EVIDENCE/candidate.json") || return 1
  Q_CANDIDATE=$(jq -er --arg tag "$Q_TAG" '.status.traffic[] | select(.tag==$tag) | .url' "$Q_EVIDENCE/candidate.json") || return 1
  qg run revisions describe "$Q_REV" --project="$Q_PROJECT" --region="$Q_REGION" --format=json > "$Q_EVIDENCE/revision.json" || return 1
  jq -e --arg account "$Q_RUNTIME" --arg image "$Q_IMAGE" '.spec.serviceAccountName==$account and .spec.containers[0].image==$image and
    any(.status.conditions[];.type=="Ready" and .status=="True")' "$Q_EVIDENCE/revision.json" >/dev/null || return 1
  diff <(jq -S '.spec.template.spec.containers[0].env | sort_by(.name)' "$Q_EVIDENCE/live.json") \
    <(jq -S '.spec.containers[0].env | sort_by(.name)' "$Q_EVIDENCE/revision.json") >/dev/null || return 1
  curl -fsS --max-time 20 "$Q_CANDIDATE/health" | jq -e '.status=="ready"' >/dev/null || return 1
  [[ $(curl -sS --max-time 20 -o /dev/null -w '%{http_code}' "$Q_CANDIDATE/api/v2/tenants/$Q_TENANT/invoices") == 401 ]] || return 1
  curl -fsS --max-time 20 "$Q_CANDIDATE/qbo-invoice-callback.html" >/dev/null || return 1
  Q_READY=1
  printf 'Reviewed image-only candidate %s is at zero traffic.\n' "$Q_REV"
}
# Only after separate owner approval for candidate deployment:
# if qcandidate_image_only; then printf 'Review the candidate before authorizing promotion.\n'; fi
```

Compare full revision settings privately before approving [promotion](#4--owner-promotion-connection-reconciliation-and-publication). Verify the canonical signed-in experience as a regular verified employee and as a client. Use the recorded prior traffic for [rollback](#6--rollback). Preserve the two existing worker schedules and keep real OAuth and the first read-only sync owner-controlled. The feature does not require a new Scheduler job, credential version or data migration.

## Company and customer selection

1. Verify that the owner has the Intuit production Client ID and Client Secret and that the Intuit app redirect is exactly `https://mi-client-prod-dashboard-u3xjh6xfkq-nn.a.run.app/qbo-invoice-callback.html`.
2. In Morris **Invoices**, click **Connect QuickBooks Online**. In the Intuit popup, explicitly select the company. The callback verifies OAuth state and fetches CompanyInfo for the returned realm using the exchanged token. The platform uses Preferences to read only the home-currency value. Confirm the displayed company and home currency before continuing.
3. Search for the customer's name. Compare the returned names and reference suffixes with the customer in the QuickBooks UI before selecting. Accented names can be entered as displayed. Confirm the selected top-level customer to bind it to the current workspace. Keep identifiers private. The product can bind a verified customer for any configured platform tenant.
4. Review the discovered projects and jobs. The system reads QBO Customer ParentRef relationships and includes inactive historical jobs. Exact, unique work-order matches can be selected as suggestions. Review ambiguous matches manually. Confirm **Link to Existing Project**, or open **Create Project** to save a private project draft, then return and link it. Existing platform projects, their visibility and QuickBooks Time mappings are managed independently.
5. **Change customer** asks for confirmation and drops the prior invoice snapshot and approvals once the replacement has been verified. For a different company, disconnect the existing binding first. Reconnecting the same verified company preserves its customer binding and reviewed links. Refreshing discovery never shares newly imported invoices automatically.

## Provider boundaries and permissions

- Accounting scope `com.intuit.quickbooks.accounting` supports customer search, CompanyInfo, home currency and Invoice reads. Customers have stable numeric IDs and verified ParentRef relationships. The hierarchy query uses the documented FullyQualifiedName filter and verifies ParentRef relationships against the selected root ID. It discards unrelated entries. Intuit returns full entity records for SQL-like queries. The app retains only the identity, display name, active state and relationships needed for the chosen scope. Addresses, contacts, notes and balances on Customer objects are neither stored nor returned.
- Optional `QBO_INVOICES_NATIVE_PROJECTS=true` adds the restricted `project-management.project` consent scope and reads the minimal native Project graph. It requires Intuit partner access at a qualifying Silver, Gold or Platinum tier and a supported QuickBooks Online Plus, Advanced or Intuit Enterprise Suite subscription. Enable the permission in Intuit before configuring this optional flag, then reconnect. The server verifies returned account and customer relationships and discards unrelated project metadata. The base accounting scope still discovers jobs represented as Customer records. Invoices with native project references that cannot be verified remain unavailable for client approval.
- Invoice is the only financial transaction entity fetched. Each Invoice query uses one verified CustomerRef and the runtime-confirmed realm. Newly discovered jobs enter that scope after hierarchy verification. A verified move out of scope removes visibility even if subsequent Invoice fetching fails. Project-linked invoices require all referenced projects to be linked, published and within the client's existing access. Root-only invoices require explicit client profile selection. An invoice contributes once to totals even if it appears under several project filters.
- Bounds protect the source and database. Browse displays up to 20 top-level customers per raw page and uses a one-record lookahead. Filtered name search reads up to 100 provider records per page, and the inventory fallback checks up to 1,000 per page. Setup checkpoints Customer pages of 100 and optional native Project pages of 50. Discovery retains the limits of 1,000 native Project records from the provider, 100 scoped customers and 200 scoped projects. Invoice capacity is 500 and the complete mirror is capped at 700 KB. A discovery or Invoice paging failure during sync retains the prior complete financial snapshot and marks it stale. A verified removal takes effect independently of the financial snapshot. [Customer reference](https://developer.intuit.com/app/developer/qbo/docs/api/accounting/most-commonly-used/customer) · [Invoice query syntax](https://static.developer.intuit.com/output_html/qbo/docs/learn/explore-the-quickbooks-online-api/data-queries.html) · [Intuit Projects access](https://static.developer.intuit.com/output_html/qbo/docs/learn/premium-apis.html)

## Acceptance and legacy migration

The owner elected production-only Intuit acceptance. The automated tests use synthetic provider responses. After the zero-traffic checks and separate production approval, connect with an owner account, verify the displayed company, pick the customer and run one **staff-only, read-only QBO sync**. Compare its invoice count, currency, scope, dates and balances against QuickBooks before approving any client invoice or enabling automation. Keep the customer in Finance's private reconciliation record. Do not create, edit, void, pay, settle or delete real QBO invoices to test this release.

If no legacy invoice connection has been activated, use dynamic setup directly. A previously configured V6 revision can retain its explicit static scope while planning the change. A dynamic candidate removes the four old environment settings. Capture the prior revision, approved scope and invoice/publication counts privately before promotion. If its invoice job is enabled, pause **only** that invoice job during cutover. Reconnect in the dynamic revision, confirm company and customer, and review suggested links. The old static approval state is not transferred to a newly established customer binding. Reconcile and approve again. Rolling back the image does not restore a snapshot deleted by an explicit rebind. Never copy a token between companies or seed any production records.
## 1 · Read-only production preflight

Use an approved Cloud Shell with tracing off. Work from the reviewed, clean merged commit. Values supplied below are identifiers or public dashboard build settings. Do not put the Intuit credentials or encryption key in shell commands, files, environment exports, logs, chat or build arguments. Each phase function returns on error so the interactive terminal stays open.

```bash
set +x
Q_PROJECT=morris-client-dash-zagime
Q_REGION=northamerica-northeast1
Q_SERVICE=mi-client-prod-dashboard
Q_TENANT=zagime-production
Q_DATABASE=mi-client-production
Q_JOB=mi-client-prod-qbo-invoices-daily
Q_CALLER=mi-client-qbo-invoice-trigger
Q_PATH=/api/internal/qbo-invoices/sync
qg() {
  CLOUDSDK_CORE_LOG_HTTP=false CLOUDSDK_CORE_DISABLE_FILE_LOGGING=true \
    gcloud --quiet --verbosity=error "$@"
}
qtraffic() {
  jq -er '[.status.traffic[] | select((.percent // 0)>0)] |
    select((map(.percent)|add)==100 and all(.[];.revisionName!=null)) |
    group_by(.revisionName)|map("\(.[0].revisionName)=\(map(.percent)|add)")|join(",")' "$1"
}
qpreflight() {
  Q_EVIDENCE=$(umask 077; mktemp -d) || return 1
  [[ $(qg firestore databases describe --project="$Q_PROJECT" --database="$Q_DATABASE" --format='value(uid)') == b2cc12b3-7284-4a7f-a779-e20e5e4c5cbd ]] || return 1
  qg run services describe "$Q_SERVICE" --project="$Q_PROJECT" --region="$Q_REGION" --format=json > "$Q_EVIDENCE/before.json" || return 1
  Q_RUNTIME=$(jq -er '.spec.template.spec.serviceAccountName' "$Q_EVIDENCE/before.json") || return 1
  Q_ORIGIN=$(jq -er '.status.url | select(test("^https://[a-z0-9.-]+$"))' "$Q_EVIDENCE/before.json") || return 1
  jq -e --arg origin "$Q_ORIGIN" '.spec.template.spec.containers[0].env | any(.name=="ALLOWED_ORIGIN" and .value==$origin)' "$Q_EVIDENCE/before.json" >/dev/null || return 1
  Q_PRIOR=$(qtraffic "$Q_EVIDENCE/before.json") || return 1
  qg scheduler jobs describe mi-client-prod-time-daily --project="$Q_PROJECT" --location="$Q_REGION" --format=json > "$Q_EVIDENCE/time-schedule.json" || return 1
  jq -e '.state=="ENABLED" and .schedule=="0 6 * * *" and .timeZone=="America/Regina" and (.httpTarget.uri|endswith("/jobs/mi-client-prod-time-sync:run"))' "$Q_EVIDENCE/time-schedule.json" >/dev/null || return 1
  qg run jobs describe mi-client-prod-time-sync --project="$Q_PROJECT" --region="$Q_REGION" --format=json > "$Q_EVIDENCE/time-worker.json" || return 1
  curl -fsS --max-time 20 "$Q_ORIGIN/health" >/dev/null || return 1
  printf 'Preflight recorded in %s\nPrior traffic %s\nOAuth redirect %s/qbo-invoice-callback.html\n' "$Q_EVIDENCE" "$Q_PRIOR" "$Q_ORIGIN"
}
if qpreflight; then printf 'Review the private preflight record.\n'; else printf 'STOP: production preflight failed.\n' >&2; fi
```

Confirm the working dashboard takes unauthenticated HTTPS requests at Cloud Run's perimeter and enforces app-level Firebase authorization for private routes. This procedure targets that existing service model. If the existing runtime differs from the captured configuration or uses a different approved origin, stop and review the routing and OAuth configuration rather than changing production access.

## 2 · Owner-approved secret versions and identifier settings

The suggested QBO-specific Secret Manager names are below. Review existing versions and reuse explicitly verified versions when available. If a describe command fails for access or availability, stop and resolve it first. Create only missing secrets through the authorized change. Use the existing project's Montréal user-managed replication. The commands attach Secret Accessor only on these three secrets to the existing dashboard identity. The scheduler caller receives no secret, storage, Firestore, or project role.

```bash
Q_ID_SECRET=mi-qbo-invoices-client-id
Q_CLIENT_SECRET=mi-qbo-invoices-client-secret
Q_KEY_SECRET=mi-qbo-invoices-token-key

# Run once for each verified missing secret name.
qcreate_secret() {
  qg secrets create "$1" --project="$Q_PROJECT" --replication-policy=user-managed --locations="$Q_REGION"
}
# qcreate_secret "$Q_ID_SECRET"
# qcreate_secret "$Q_CLIENT_SECRET"
# qcreate_secret "$Q_KEY_SECRET"

# For a new client credential version, run the following function twice.
qadd_private_version() {
  local input version
  read -rs -p "Enter the approved value for $1: " input || return 1
  printf '\n' >&2
  [[ -n "$input" ]] || return 1
  version=$(printf '%s' "$input" | qg secrets versions add "$1" --project="$Q_PROJECT" --data-file=- --format='value(name)') || return 1
  unset input
  printf '%s\n' "${version##*/}"
}
# Q_ID_V=$(qadd_private_version "$Q_ID_SECRET")
# Q_CLIENT_V=$(qadd_private_version "$Q_CLIENT_SECRET")

# Run only when creating a new connection with no existing encrypted refresh token.
# Preserve the existing pinned key for an already connected environment.
qnew_key_version() {
  local version
  version=$(openssl rand -base64 32 | tr -d '\r\n' | qg secrets versions add "$Q_KEY_SECRET" --project="$Q_PROJECT" --data-file=- --format='value(name)') || return 1
  printf '%s\n' "${version##*/}"
}
# Q_KEY_V=$(qnew_key_version)

# For reused secrets, set Q_ID_V, Q_CLIENT_V and Q_KEY_V to independently verified numeric versions.
qverify_bindings() {
  local pair name version
  for pair in "$Q_ID_SECRET:${Q_ID_V:-}" "$Q_CLIENT_SECRET:${Q_CLIENT_V:-}" "$Q_KEY_SECRET:${Q_KEY_V:-}"; do
    name=${pair%:*}; version=${pair##*:}
    [[ "$version" =~ ^[1-9][0-9]*$ ]] || return 1
    [[ $(qg secrets versions describe "$version" --secret="$name" --project="$Q_PROJECT" --format='value(state)') == ENABLED ]] || return 1
    qg secrets get-iam-policy "$name" --project="$Q_PROJECT" --format=json > "$Q_EVIDENCE/$name-iam.json" || return 1
  done
}
# Apply only missing reviewed grants.
qbind_secret() {
  qg secrets add-iam-policy-binding "$1" --project="$Q_PROJECT" --member="serviceAccount:$Q_RUNTIME" --role=roles/secretmanager.secretAccessor
}
# qbind_secret "$Q_ID_SECRET"
# qbind_secret "$Q_CLIENT_SECRET"
# qbind_secret "$Q_KEY_SECRET"
if qverify_bindings; then printf 'Pinned versions are enabled. Review the per-secret IAM records.\n'; else printf 'STOP: secret version or IAM check failed.\n' >&2; fi

# Set true only if Intuit confirms the native Projects permission for this app and company.
Q_NATIVE=false
```

Only the pinned `QBO_INVOICES_CLIENT_ID`, `QBO_INVOICES_CLIENT_SECRET` and `QBO_INVOICES_TOKEN_KEY` secrets are required. The existing approved tenant and HTTPS origin identify the workspace. Runtime discovery replaces manual Realm, CustomerRef, project mapping and currency settings. The service encrypts the automatically rotating refresh token in named Firestore. Its access token is held in memory.
## 3 · Approved build and zero-traffic verification

Set `REVIEWED_SHA`, `SOURCE_BUCKET` and the four existing public build variables documented in the dedicated build runbook. No QBO values are build arguments. Use the existing dedicated build account. [Build settings and approvals](production-build-iam.md#3-verify-the-equivalent-build-before-removing-editor)

```bash
qbuild() {
  git fetch origin main || return 1
  [[ "${REVIEWED_SHA:-}" =~ ^[a-f0-9]{40}$ && -n "${SOURCE_BUCKET:-}" ]] || return 1
  [[ $(git rev-parse HEAD) == "$REVIEWED_SHA" && -z $(git status --porcelain) ]] || return 1
  git merge-base --is-ancestor "$REVIEWED_SHA" origin/main || return 1
  python3 scripts/production-build.py submit --approved-build \
    --repository "$PWD" --revision "$REVIEWED_SHA" --source-bucket "$SOURCE_BUCKET"
}
# After owner build approval:
# if qbuild; then printf 'Wait for SUCCESS, then record its build ID.\n'; fi
read -r -p 'Successful approved regional build ID: ' Q_BUILD

qcandidate() {
  Q_READY=0
  [[ "$Q_NATIVE" == true || "$Q_NATIVE" == false ]] && qverify_bindings || return 1
  Q_IMAGE=$(python3 scripts/production-build.py verify --build-id "$Q_BUILD" --revision "$REVIEWED_SHA" --source-bucket "$SOURCE_BUCKET") || return 1
  [[ "$Q_IMAGE" =~ @sha256:[a-f0-9]{64}$ ]] || return 1
  qg run services describe "$Q_SERVICE" --project="$Q_PROJECT" --region="$Q_REGION" --format=json > "$Q_EVIDENCE/live.json" || return 1
  [[ $(qtraffic "$Q_EVIDENCE/live.json") == "$Q_PRIOR" ]] || return 1
  Q_TAG="qbo-${REVIEWED_SHA:0:8}-$(date -u +%H%M%S)"
  local config="QBO_INVOICES_ENABLED=true,QBO_INVOICES_TENANT=$Q_TENANT,QBO_INVOICES_NATIVE_PROJECTS=$Q_NATIVE,QBO_INVOICES_SANDBOX=false,QBO_INVOICES_SCHEDULE_ENABLED=false"
  local secrets="QBO_INVOICES_CLIENT_ID=$Q_ID_SECRET:$Q_ID_V,QBO_INVOICES_CLIENT_SECRET=$Q_CLIENT_SECRET:$Q_CLIENT_V,QBO_INVOICES_TOKEN_KEY=$Q_KEY_SECRET:$Q_KEY_V"
  qg run deploy "$Q_SERVICE" --project="$Q_PROJECT" --region="$Q_REGION" --image="$Q_IMAGE" \
    --no-traffic --tag="$Q_TAG" --update-env-vars="$config" --update-secrets="$secrets" \
    --remove-env-vars=QBO_INVOICES_REALM,QBO_INVOICES_CUSTOMER_IDS,QBO_INVOICES_PROJECT_MAP,QBO_INVOICES_CURRENCY || return 1
  qg run services describe "$Q_SERVICE" --project="$Q_PROJECT" --region="$Q_REGION" --format=json > "$Q_EVIDENCE/candidate.json" || return 1
  [[ $(qtraffic "$Q_EVIDENCE/candidate.json") == "$Q_PRIOR" ]] || return 1
  Q_REV=$(jq -er --arg tag "$Q_TAG" '.status.traffic[]|select(.tag==$tag)|.revisionName' "$Q_EVIDENCE/candidate.json") || return 1
  Q_CANDIDATE=$(jq -er --arg tag "$Q_TAG" '.status.traffic[]|select(.tag==$tag)|.url' "$Q_EVIDENCE/candidate.json") || return 1
  qg run revisions describe "$Q_REV" --project="$Q_PROJECT" --region="$Q_REGION" --format=json > "$Q_EVIDENCE/revision.json" || return 1
  jq -e --arg account "$Q_RUNTIME" --arg image "$Q_IMAGE" '
    .spec.serviceAccountName==$account and .spec.containers[0].image==$image and
    any(.status.conditions[];.type=="Ready" and .status=="True")' "$Q_EVIDENCE/revision.json" >/dev/null || return 1
  diff <(jq -S '[.spec.template.spec.containers[0].env[]|select(.name|startswith("QBO_INVOICES_")|not)]|sort_by(.name)' "$Q_EVIDENCE/before.json") \
    <(jq -S '[.spec.containers[0].env[]|select(.name|startswith("QBO_INVOICES_")|not)]|sort_by(.name)' "$Q_EVIDENCE/revision.json") || return 1
  jq -e --arg id "$Q_ID_SECRET" --arg iv "$Q_ID_V" --arg secret "$Q_CLIENT_SECRET" --arg sv "$Q_CLIENT_V" --arg key "$Q_KEY_SECRET" --arg kv "$Q_KEY_V" '
    (.spec.containers[0].env|map({key:.name,value:.valueFrom.secretKeyRef})|from_entries) as $e |
    $e.QBO_INVOICES_CLIENT_ID=={name:$id,key:$iv} and $e.QBO_INVOICES_CLIENT_SECRET=={name:$secret,key:$sv} and
    $e.QBO_INVOICES_TOKEN_KEY=={name:$key,key:$kv}' "$Q_EVIDENCE/revision.json" >/dev/null || return 1
  curl -fsS --max-time 20 "$Q_CANDIDATE/health" | jq -e '.status=="ready"' >/dev/null || return 1
  [[ $(curl -sS --max-time 20 -o /dev/null -w '%{http_code}' "$Q_CANDIDATE/api/v2/tenants/$Q_TENANT/invoices") == 401 ]] || return 1
  [[ $(curl -sS --max-time 20 -o /dev/null -w '%{http_code}' -X POST "$Q_CANDIDATE$Q_PATH") == 404 ]] || return 1
  curl -fsS --max-time 20 "$Q_CANDIDATE/qbo-invoice-callback.html" >/dev/null || return 1
  Q_READY=1
  printf 'Reviewed candidate %s is at zero traffic.\n' "$Q_REV"
}
# After owner deployment approval:
# if qcandidate; then printf 'Review this revision before promotion.\n'; else printf 'STOP: candidate checks failed.\n' >&2; fi
```

Compare the complete candidate runtime shape with the captured production service privately, including timeout, networking and named database binding. Perform signed-in acceptance in approved staging. A Cloud Run tag may have a different origin from the production Firebase and OAuth origin. Do not weaken identity policy to connect from that tag.

## 4 · Owner promotion, connection, reconciliation and publication

```bash
qpromote() {
  [[ "${Q_READY:-0}" == 1 && "${1:-}" == "$Q_REV" ]] || return 1
  qg run services describe "$Q_SERVICE" --project="$Q_PROJECT" --region="$Q_REGION" --format=json > "$Q_EVIDENCE/promotion-before.json" || return 1
  [[ $(qtraffic "$Q_EVIDENCE/promotion-before.json") == "$Q_PRIOR" ]] || return 1
  qg run services update-traffic "$Q_SERVICE" --project="$Q_PROJECT" --region="$Q_REGION" --to-revisions="$Q_REV=100" || return 1
  qg run services describe "$Q_SERVICE" --project="$Q_PROJECT" --region="$Q_REGION" --format=json > "$Q_EVIDENCE/promotion-after.json" || return 1
  [[ $(qtraffic "$Q_EVIDENCE/promotion-after.json") == "$Q_REV=100" ]] || return 1
  curl -fsS --max-time 20 "$Q_ORIGIN/health" | jq -e '.status=="ready"' >/dev/null
}
# After explicit promotion approval:
# if qpromote "$Q_REV"; then printf 'Perform signed-in verification at the canonical origin.\n'; fi
```

1. Open `$Q_ORIGIN/workspace/invoices` and sign in as the configured platform owner. Verify existing Morris and authorized client dashboard behavior before connecting. On first connection or reconnect, select the verified Intuit company and keep the owner tab open for the return. Confirm company identity, find and verify the customer, bind it to the workspace, and review discovered projects before syncing. Register exactly `$Q_ORIGIN/qbo-invoice-callback.html` as the Intuit redirect. The separate Intuit Launch, Reconnect and Disconnect **landing links**, if requested by app settings, can point to `$Q_ORIGIN/workspace/invoices`. They are signed-in entry points. They do not perform a disconnect from a link. Reconnect and Disconnect are explicitly authorized in-page actions.
2. Implemented provider endpoints are authorization at `https://appcenter.intuit.com/connect/oauth2`, code exchange and refresh at `https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer`, revoke at `https://developer.api.intuit.com/v2/oauth2/tokens/revoke`, and Invoice queries under `https://quickbooks.api.intuit.com/v3/company/<realm>/query` (sandbox host `sandbox-quickbooks.api.intuit.com`). The browser returns to the existing callback page. The authenticated app completes `POST /api/v2/tenants/<tenant>/invoices/callback`. The owner actions use `/invoices/connect`, `/invoices/sync`, `/invoices/disconnect`, and `/invoices/approval` under that same tenant API namespace. There is no public write callback or Intuit webhook. Restrict access to request logs because Intuit sends a short-lived single-use code in the OAuth callback query.
3. Click **Sync invoices** for the staff-only initial acceptance. Compare the complete snapshot total, sampled invoice amounts, due dates, project mappings and currency to QuickBooks at the same cutoff and same Invoice-only scope. Historical examples include paid invoice 209841 for WO1268 (**$27,639.26**) and outstanding invoices 209840 for WO1267.1 (**$2,100.00**) and 209839 for WO1267 (**$4,790.63**). Historical account view totals were **$24,656.00 open** and **$17,765.37 overdue**. Cutoff, aging and customer-account scope can change these reference values. Reconcile any variance with the actual invoice balances and due dates. Zero balance can reflect applied payments or credits. Invoice-only data cannot identify payment transaction dates. **Paid · issued this month** uses invoice dates. The mirror stores integer currency minor units and reports separate totals for each currency. A successful sync removes deleted and voided invoices, and material edits require reapproval. A failed or over-limit sync keeps the previous mirror. The limit is 500 queried invoices and a 700 KB complete mirror.
4. After Finance approves the reconciliation, review and approve each linked invoice for users with access to all its published projects. For a root-only invoice without a project reference, choose **Review client audience** and select only verified approved profiles. Balance-only changes remain visible after the next successful sync. Review revised dates, totals, currency, number, source customer or project linkage before reapproving. Confirm the signed-in client experience and that a verified zero balance clears its due/overdue alert.
5. Staff and clients see the last successful sync in Regina time. A later failure or 26 hours without success marks known balances stale. The portal shows an unavailable state when no verified balances are available. Use **Reconnect** when authorization is no longer valid. **Disconnect** revokes Intuit authorization and removes the mirror. Private audit history persists.

## 5 · Optional automatic synchronization, 07:00 America/Regina

Perform this only after the first successful production reconciliation, with separate owner approval. Verify the existing Scheduler service agent binding and the configuring operator's existing permission to act as the dedicated caller. Never use the Time identity or alter the service agent's existing permissions. No service-wide public access change is required. [Cloud Scheduler HTTP authentication](https://docs.cloud.google.com/scheduler/docs/http-target-auth)

```bash
# Inspect first. Create the dedicated keyless identity once, only if absent.
# qg iam service-accounts create "$Q_CALLER" --project="$Q_PROJECT" --display-name='QBO invoice scheduled caller'
Q_EMAIL="$Q_CALLER@$Q_PROJECT.iam.gserviceaccount.com"
Q_SUBJECT=$(qg iam service-accounts describe "$Q_EMAIL" --project="$Q_PROJECT" --format='value(uniqueId)')
Q_AUDIENCE="$Q_ORIGIN$Q_PATH"
qstage_schedule() {
  [[ "$Q_SUBJECT" =~ ^[0-9]{15,32}$ ]] || return 1
  qg run services describe "$Q_SERVICE" --project="$Q_PROJECT" --region="$Q_REGION" --format=json > "$Q_EVIDENCE/schedule-before.json" || return 1
  [[ $(qtraffic "$Q_EVIDENCE/schedule-before.json") == "$Q_REV=100" ]] || return 1
  jq -e '(.spec.template.spec.timeoutSeconds // 300) >= 180' "$Q_EVIDENCE/schedule-before.json" >/dev/null || return 1
  Q_SCHED_TAG="qbo-schedule-$(date -u +%H%M%S)"
  qg run deploy "$Q_SERVICE" --project="$Q_PROJECT" --region="$Q_REGION" --image="$Q_IMAGE" \
    --no-traffic --tag="$Q_SCHED_TAG" \
    --update-env-vars="QBO_INVOICES_SCHEDULE_ENABLED=true,QBO_INVOICES_SCHEDULER_EMAIL=$Q_EMAIL,QBO_INVOICES_SCHEDULER_SUBJECT=$Q_SUBJECT" || return 1
  qg run services describe "$Q_SERVICE" --project="$Q_PROJECT" --region="$Q_REGION" --format=json > "$Q_EVIDENCE/scheduled-candidate.json" || return 1
  [[ $(qtraffic "$Q_EVIDENCE/scheduled-candidate.json") == "$Q_REV=100" ]] || return 1
  Q_SCHED_REV=$(jq -er --arg tag "$Q_SCHED_TAG" '.status.traffic[]|select(.tag==$tag)|.revisionName' "$Q_EVIDENCE/scheduled-candidate.json") || return 1
  local url
  url=$(jq -er --arg tag "$Q_SCHED_TAG" '.status.traffic[]|select(.tag==$tag)|.url' "$Q_EVIDENCE/scheduled-candidate.json") || return 1
  curl -fsS --max-time 20 "$url/health" | jq -e '.status=="ready"' >/dev/null || return 1
  [[ $(curl -sS --max-time 20 -o /dev/null -w '%{http_code}' -X POST "$url$Q_PATH") == 401 ]]
}
# if qstage_schedule; then printf 'Inspect scheduler-enabled revision %s.\n' "$Q_SCHED_REV"; fi

# After verifying the scheduler-enabled revision against the serving invoice revision:
# qg run services update-traffic "$Q_SERVICE" --project="$Q_PROJECT" --region="$Q_REGION" --to-revisions="$Q_SCHED_REV=100"

qcreate_schedule() {
  local serving
  qg run services describe "$Q_SERVICE" --project="$Q_PROJECT" --region="$Q_REGION" --format=json > "$Q_EVIDENCE/automation-serving.json" || return 1
  serving=$(qtraffic "$Q_EVIDENCE/automation-serving.json") || return 1
  [[ -n "${Q_SCHED_REV:-}" && "$serving" == "$Q_SCHED_REV=100" ]] || return 1
  qg scheduler jobs create http "$Q_JOB" --project="$Q_PROJECT" --location="$Q_REGION" \
    --schedule='0 7 * * *' --time-zone='America/Regina' --uri="$Q_AUDIENCE" --http-method=POST \
    --oidc-service-account-email="$Q_EMAIL" --oidc-token-audience="$Q_AUDIENCE" \
    --attempt-deadline=180s --max-retry-attempts=1 --min-backoff=60s --max-backoff=60s
}
# For an existing V6 invoice job, verify its original target and identity before resuming it.
qresume_schedule() {
  [[ -n "${Q_SCHED_REV:-}" ]] || return 1
  qg run services describe "$Q_SERVICE" --project="$Q_PROJECT" --region="$Q_REGION" --format=json > "$Q_EVIDENCE/automation-serving.json" || return 1
  [[ $(qtraffic "$Q_EVIDENCE/automation-serving.json") == "$Q_SCHED_REV=100" ]] || return 1
  qg scheduler jobs describe "$Q_JOB" --project="$Q_PROJECT" --location="$Q_REGION" --format=json > "$Q_EVIDENCE/invoice-job.json" || return 1
  jq -e --arg audience "$Q_AUDIENCE" --arg caller "$Q_EMAIL" '
    .state=="PAUSED" and .schedule=="0 7 * * *" and .timeZone=="America/Regina" and .httpTarget.uri==$audience and
    .httpTarget.oidcToken.audience==$audience and .httpTarget.oidcToken.serviceAccountEmail==$caller' "$Q_EVIDENCE/invoice-job.json" >/dev/null || return 1
  qg scheduler jobs resume "$Q_JOB" --project="$Q_PROJECT" --location="$Q_REGION"
}
# After explicit activation approval, choose one for the verified Cloud Scheduler state.
# if qcreate_schedule; then qg scheduler jobs describe "$Q_JOB" --project="$Q_PROJECT" --location="$Q_REGION"; fi
# if qresume_schedule; then printf 'Existing invoice schedule resumed.\n'; fi
# Optionally run after approval and inspect the invoice timestamp and Scheduler result:
# qg scheduler jobs run "$Q_JOB" --project="$Q_PROJECT" --location="$Q_REGION"
```

Verify the existing dashboard request timeout allows the Scheduler's 180-second deadline. The app expects a bodyless POST, verifies the Google issuer, signature, exact endpoint audience, verified caller email and immutable caller subject, and runs only its configured tenant. Sync uses a shared Firestore lease for scheduled runs, manual runs and connection changes. Check that the first delivery is successful, the timestamp advances, approved balances refresh on both screens and the Time schedule is unmodified. Never grant callers Token Creator just to test this procedure. Use the Scheduler's normal authenticated invocation.

## 6 · Rollback

```bash
qrollback() {
  if [[ "${1:-}" == "scheduled" ]]; then
    qg scheduler jobs pause "$Q_JOB" --project="$Q_PROJECT" --location="$Q_REGION" || return 1
  fi
  [[ -n "${Q_PRIOR:-}" ]] || return 1
  qg run services update-traffic "$Q_SERVICE" --project="$Q_PROJECT" --region="$Q_REGION" --to-revisions="$Q_PRIOR" || return 1
  qg run services describe "$Q_SERVICE" --project="$Q_PROJECT" --region="$Q_REGION" --format=json > "$Q_EVIDENCE/rolled-back.json" || return 1
  [[ $(qtraffic "$Q_EVIDENCE/rolled-back.json") == "$Q_PRIOR" ]] || return 1
  curl -fsS --max-time 20 "$Q_ORIGIN/health" | jq -e '.status=="ready"' >/dev/null
}
# If automation was activated, first inspect/pause that invoice-only job and allow its active invocation to finish.
# if qrollback scheduled; then printf 'Verify dashboard and Time at the prior revision.\n'; fi
# If no invoice job was created, invoke qrollback without an argument.
```

To stop scheduling while retaining manual invoices, pause the invoice job and route traffic to the previously verified manual-only invoice revision `$Q_REV`. Rolling back traffic does not reverse provider token rotations or delete mirror, approval, and audit records. If production invoice access must be removed, pause the job, use the authorized in-app **Disconnect** before rolling back, and verify revocation or revoke directly in Intuit if the portal cannot finish. Retain the verification and approval record. Keep the reviewed previous encryption key pinned for compatible recovery and never delete secrets or records as an automatic rollback step.

**Release note:** Company confirmation, customer selection, rediscovery and project linking now run inside the Morris invoice workspace. The existing invoice states, scope-aware client approval, polling and independent schedule carry forward.
