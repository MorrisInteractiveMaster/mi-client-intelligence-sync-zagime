# Zagimē V6 · Release and work order reconciliation

Owner-controlled release after V6.3.5 · 13 December 2026 · Morris platform operator and Time administrator

Use the [staff SOP](MORRIS_STAFF_SOP.md) for ordinary work and the [client guide](ZAGIME_CLIENT_USER_GUIDE.md) for leadership. This release has no startup migration. Reading proposals never creates a project, classifies time or publishes a report. Write approvals are independent of the release approval.

## A. Verify the reviewed source and capture the baseline (1–6)

1. Confirm the PR is reviewed, its final checks passed, and the owner has approved a merge. After merge, use a clean checkout of the **merged** revision in the existing approved Cloud Shell. Keep the evidence directory private and retain it in approved storage through rollback. Never paste source records, credentials or runtime configuration into a ticket. Stop at any failed step. Each block runs in the same shell.
2. Only the functions named below are loaded from [the production invoice runbook](../qbo-invoice-operations.md) and [delivery operations](../delivery-operations.md). The loader excludes example invocations, credential setup, scheduling and unrelated changes. Review both files first.

```bash
set +x
umask 077
read -r -p 'Reviewed merged SHA: ' REVIEWED_SHA
v6_source() {
  [[ "$REVIEWED_SHA" =~ ^[a-f0-9]{40}$ ]] &&
    git fetch origin main &&
    [[ $(git rev-parse HEAD) == "$REVIEWED_SHA" && $(git rev-parse origin/main) == "$REVIEWED_SHA" && -z $(git status --porcelain) ]] &&
    git merge-base --is-ancestor 6449c4c2db94b9257c32391ec974e9d4aa52bac0 "$REVIEWED_SHA"
}
v6_helpers() {
  v6_source || return 1
  local f fn
  f=$(mktemp) || return 1
  awk '/^(qg|qtraffic|qpreflight|qcheck_v632_role|qbuild|qcandidate_image_only|qcandidate_v634|qpromote|qrollback|delivery_stop|delivery_traffic|delivery_preflight|v5_worker_image_only)\(\) \{$/{keep=1}
       keep{print} /^\}$/{keep=0}' docs/qbo-invoice-operations.md docs/delivery-operations.md >"$f" || return 1
  bash -n "$f" && source "$f" || return 1
  for fn in qg qtraffic qpreflight qcheck_v632_role qbuild qcandidate_image_only qcandidate_v634 qpromote qrollback delivery_stop delivery_traffic delivery_preflight v5_worker_image_only; do
    declare -F "$fn" >/dev/null || return 1
  done
  Q_PROJECT=morris-client-dash-zagime
  Q_REGION=northamerica-northeast1
  Q_SERVICE=mi-client-prod-dashboard
  Q_TENANT=zagime-production
  Q_DATABASE=mi-client-production
  DELIVERY_PROJECT=$Q_PROJECT
  DELIVERY_REGION=$Q_REGION
  DELIVERY_DATABASE=$Q_DATABASE
  DELIVERY_DASHBOARD=$Q_SERVICE
  DELIVERY_TIME_JOB=mi-client-prod-time-sync
  DELIVERY_SCHEDULER=mi-client-prod-time-daily
}
v6_preflight() {
  v6_helpers && qpreflight && qcheck_v632_role && delivery_preflight || return 1
  [[ "$DELIVERY_PRIOR_TRAFFIC" == "$Q_PRIOR" ]] || return 1
  PRIOR_WORKER=$(jq -er '.spec.template.spec.template.spec.containers[0].image' "$DELIVERY_EVIDENCE/worker-before.json") || return 1
  [[ "$PRIOR_WORKER" =~ @sha256:[a-f0-9]{64}$ ]] || return 1
  [[ $(qg firestore databases describe --project="$Q_PROJECT" --database="$Q_DATABASE" --format='value(locationId)') == "$Q_REGION" ]] || return 1
  printf 'Keep both private evidence folders %s and %s\n' "$Q_EVIDENCE" "$DELIVERY_EVIDENCE"
}
if v6_preflight; then printf 'Review preflight before continuing.\n'; else printf 'STOP. Check source, database, scheduler, traffic and worker digest.\n' >&2; fi
```

3. Confirm Montréal, database UID `b2cc12b3-7284-4a7f-a779-e20e5e4c5cbd`, existing dashboard and worker identities, pinning of the regional Time credential and three version-one QBO secrets, six-permission data role, existing manual invoice schedule setting and 06:00 America/Regina Time job. Inspect the private captures for differences from the approved configuration. If a previous worker used a tag, stop and independently establish its immutable rollback digest. No new service, index deployment, secret, IAM grant or scheduler change is included.
4. From the signed-in Morris workspace, open **QuickBooks Time Mapping → Connection status**. Independently compare the enrolled customer and account with the approved QuickBooks Time enrollment. Require a successful discovery with no unresolved sync errors or running recovery. Do not use a QBO customer number as a Time jobcode.
5. Compare the source catalogue including inactive and zero-hour orders with the latest completed run. A pending provider rename can appear only after normal discovery. Preserve any pre-upgrade labels in the private inventory, since the old worker may already have replaced them without alias history.
6. Choose a quiet interval away from the 06:00 execution. Agree a cutoff and freeze discretionary mapping, allocation, publishing and recovery while comparing. Record the latest checkpoints, tenant revision, source revision digest, active seconds by month and work order, manual splits and remaining seconds, automatic seconds, published project IDs and visible approved seconds by profile. Record the invoice snapshot time, grants and currency totals separately. Use the existing protected inventory procedure in [delivery operations](../delivery-operations.md). Keep snapshot contents off GitHub and out of customer screenshots. A changing cutoff requires new captures.

## B. Read-only report and decision sheet (7–13)

7. Use the approved private JSON export with `projects`, `timeMappings`, `rawTime`, `allocationHeads` and `automaticTimeAllocations` arrays under one tenant. Include `sourceId` from each document key for the last two arrays and the saved `departmentCodes` dictionary if present. A missing automatic inventory produces a null total. Supply a verified empty array only when there are no automatic records. Use Node 24 in the reviewed checkout.

```bash
v6_snapshot() {
  [[ -n "$1" && -f "$1" && -n "$Q_EVIDENCE" && "$2" =~ ^(before|after)$ ]] || return 1
  node --import tsx scripts/inspect-delivery-snapshot.ts "$1" >"$Q_EVIDENCE/$2-ledger.json" &&
    jq -e '.readOnly and .automaticSeconds != null and .remainingSeconds >= 0' "$Q_EVIDENCE/$2-ledger.json" >/dev/null
}
read -r -p 'Private snapshot path at cutoff: ' SNAP_BEFORE
if npm ci --ignore-scripts && v6_snapshot "$SNAP_BEFORE" before; then
  jq '{workOrders,sourceEntries,recordedSeconds,allocatedSeconds,automaticSeconds,remainingSeconds,duplicateCodes,correctionsForReview}' "$Q_EVIDENCE/before-ledger.json"
else printf 'STOP. Review the private snapshot.\n' >&2; fi
```

8. Use `catalogue` for the complete saved inventory. The older `attribution` field only checks the four original enrollment references. Compare the current project ID, original reporting anchor, reviewed flag and provider account plus jobcode against the signed-off mapping register. Never repurpose an existing ID.
9. Compare current codes, earlier labels and alias counts by the same stable source ID. For recreated jobcodes keep both histories. Escalate unknown or missing records, duplicated codes or changed department or parent. The current worker retains up to 24 prior distinct labels.
10. Review GEN candidates first. `WO1267-GEN` and `WO1268-GEN` are expected families only if the verified inventory supports them. A parent needs no department. General hours stay with the parent.
11. Compare each delivery proposal against existing internal projects, including private drafts. HR.1, HLTH.1, HLTH.2 and CFW.1 belong to their own family. FIN.1 and FIN.2 are separate projects. Codes are anchored at the beginning of a label and preserve dotted sequences. Case, spacing and common dashes are normalized only for recognition.
12. HR, HLTH, FIN and CFW use existing department IDs. Leave DSHBRD pending until an authorized person chooses the intended department. Keep a standalone legacy code such as WO1411 in individual review. A confirmed rule affects future proposals without moving reviewed projects.
13. Resolve duplicates and incompatible parents separately. Never bulk-confirm a new ID to replace a missing one. This offline report inventories the saved cutoff. The authenticated server preview after rollout also checks live history, pending edits, active mappings and destinations. Use that preview as the only basis for a write. The existing limits are 100 work orders, 600 project records and 12,000 scanned source rows per inventory. Exceeding a limit requires technical review. Do not treat a failed read as an empty selection.

## C. Build, verify and promote (14–17)

14. **Owner build approval.** Use the existing dedicated build account and approved source bucket. Supply only public frontend build settings. Keep credentials out of these variables.

```bash
read -r -p 'Approved existing source bucket: ' SOURCE_BUCKET
for setting in VITE_FIREBASE_API_KEY VITE_FIREBASE_APP_ID VITE_FIREBASE_AUTH_DOMAIN MORRIS_ENTRA_TENANT_ID; do
  read -r -p "Existing public $setting: " "$setting"
  export "$setting"
done
if v6_source && qbuild; then printf 'Wait for regional SUCCESS. Record the build ID.\n'; fi
```

15. **Owner candidate approval.** This uses the already-serving configuration and manual-only QBO mode. Stop if the live configuration differs. The function verifies the build digest, current traffic, secrets, runtime identity, unchanged environment, zero-traffic revision readiness, callback path, health and anonymous denial. The temporary tag uses the existing helper's naming convention.

```bash
read -r -p 'Successful regional build ID: ' Q_BUILD
v6_candidate() {
  V6_VERIFIED=0
  v6_source && qcandidate_v634 || return 1
  [[ $(curl -sS --max-time 20 -o /dev/null -w '%{http_code}' "$Q_CANDIDATE/api/v2/tenants/$Q_TENANT/time/reconcile") == 401 ]] || return 1
  V6_VERIFIED=1
}
if v6_candidate; then printf 'Review %s at zero traffic and digest %s\n' "$Q_REV" "$Q_IMAGE"; fi
```

16. **Worker upgrade required.** The worker now keeps source-only registrations separate from project drafts, records rename aliases and retires superseded automatic classifications with permission-compatible replacement writes. Use the same verified digest for `mi-client-prod-time-sync`. Preserve job arguments, memory, identity, regional secrets and the scheduler. Check the private monitor, all active job executions and manual recoveries before continuing. Do not operate a mixed-version fleet through a scheduled run.
17. **Separate owner approvals for dashboard traffic and worker update.** Use a window where the worker is idle. Promote the dashboard first so it understands new worker records. The worker helper checks for running executions and compares all non-image settings. If either check fails, stop before any data changes and inspect actual traffic and job configuration.

```bash
v6_idle() {
  qg run jobs executions list --job="$DELIVERY_TIME_JOB" --project="$Q_PROJECT" --region="$Q_REGION" --format=json >"$DELIVERY_EVIDENCE/idle.json" &&
    jq -e 'all(.[]; (.status.completionTime // "") != "")' "$DELIVERY_EVIDENCE/idle.json" >/dev/null
}
if [[ "$V6_VERIFIED" == 1 ]] && v6_idle && qpromote "$Q_REV"; then printf 'Check the canonical dashboard.\n'; fi
```

After signed-in smoke checks and approval for the worker image, run the following.

```bash
v6_worker() {
  [[ "$V6_VERIFIED" == 1 ]] && v6_idle || return 1
  qg run services describe "$Q_SERVICE" --project="$Q_PROJECT" --region="$Q_REGION" --format=json >"$Q_EVIDENCE/worker-gate.json" || return 1
  [[ $(qtraffic "$Q_EVIDENCE/worker-gate.json") == "$Q_REV=100" ]] || return 1
  v5_worker_image_only "$Q_IMAGE" "$DELIVERY_EVIDENCE/worker-after.json" >"$DELIVERY_EVIDENCE/worker-check.txt"
}
if v6_worker; then printf 'Worker matched the dashboard digest. No execution started.\n'; fi
```

## D. Activate deliberately and reconcile (18–22)

18. **Explicit data approval.** At the canonical authenticated origin check **QuickBooks Time Mapping**. Compare the new live read-only view with the decision sheet. Expand both families, compare current and proposed parents, departments, names, manual splits, hours and publication impact. Confirm a missing department rule only with the owner's decision. Check any resulting change in eligible counts. Start with **Review proposal** or **Review with parent**. Only after the first verified result use **Review family** or **Review all eligible** for the visible selection. Check the selected count and manager for new drafts before **Confirm reconciliation**. A changed version or running sync requires another review. Do not use individual manual linking to bypass conflicts.
19. Watch the historical operation. The confirmation records a cutoff and the application advances 60 entries per request. If interrupted, open the affected work order and choose **Continue historical classification**. Investigate any conflict, source correction, missing entry or difference between examined and expected counts in **Time Allocation**. Leave intentional manual edits, splits and parent-only hours intact. An existing manual head takes precedence. Verify that new drafts are private and that staff classifications alone leave the approved ledger unchanged.
20. After same-cutoff reconciliation, observe the next normal 06:00 run. Verify no new duplicate records, the same source IDs for renames, preserved reviews and correct future staff classification on eligible delivery jobs. Check a naturally occurring new work order even with no time, when available. Do not trigger a historical import or create live test records to manufacture acceptance evidence. A new source or correction requires a new baseline and a separate delta.
21. On the canonical origin verify the authorized administrator, a Morris employee without Time management rights, an approved finance profile and a restricted client profile. Check real tenant boundaries, draft exclusion, visible projects, observed activity months, invoice status and reviewed PDF access. Compare staff preview with the intended profile, not a broader finance preview. No customer changes, PDF sharing, QBO synchronization, granting access or report publication are part of this smoke test. Never broaden the OAuth origin to sign in on a tag. Run destructive, cross-tenant, revoked membership, fake provider and injected-failure checks only on the local emulators. These cannot safely be reproduced on live records.
22. Capture the second inventory **before** other work or the next daily execution. Compare it to the same checkpoint window.

```bash
read -r -p 'Private post-review snapshot path: ' SNAP_AFTER
if v6_snapshot "$SNAP_AFTER" after && jq -e -s '
  def protected: [.sourceIdentityDigest,.workOrders,.sourceEntries,.recordedSeconds,.allocatedSeconds];
  (.[0]|protected)==(.[1]|protected) and
  all(.[]; .recordedSeconds==(.allocatedSeconds+.automaticSeconds+.remainingSeconds))
' "$Q_EVIDENCE/before-ledger.json" "$Q_EVIDENCE/after-ledger.json" >/dev/null; then
  printf 'Compare classified deltas, checkpoints, project grants and published totals privately.\n'
else printf 'STOP. Investigate the changed cutoff or ledger discrepancy.\n' >&2; fi
```

Compare the exact split destinations, allocation revisions and descriptions separately. Digest equality alone cannot prove those fields are unchanged. Reconcile every automatic delta to the approved job list, every general hour to its parent, and every client-visible second to the separately approved ledger. Count one source once across its parent and children. Manual totals include any applied source corrections. A retired automatic marker contributes nothing. Record unresolved mappings, stale finance snapshots and skipped entries separately. Obtain separate approval for any allocation correction or publication.

## E. Rollback and retention (23–24)

23. **Owner rollback approval.** Suspend discretionary edits. Check for running sync or recovery and verify no intervening release. Do not overwrite another operator's changes. Restore the prior dashboard traffic if it changed, and restore the previous worker digest only if this release updated it. Retain both private evidence folders.

```bash
v6_rollback() {
  local actual
  v6_idle || return 1
  qg run services describe "$Q_SERVICE" --project="$Q_PROJECT" --region="$Q_REGION" --format=json >"$Q_EVIDENCE/revert-check.json" || return 1
  actual=$(qtraffic "$Q_EVIDENCE/revert-check.json") || return 1
  [[ "$actual" == "$Q_PRIOR" || "$actual" == "$Q_REV=100" ]] || return 1
  qg run jobs describe "$DELIVERY_TIME_JOB" --project="$Q_PROJECT" --region="$Q_REGION" --format=json >"$DELIVERY_EVIDENCE/revert-check.json" || return 1
  local worker
  worker=$(jq -er '.spec.template.spec.template.spec.containers[0].image' "$DELIVERY_EVIDENCE/revert-check.json") || return 1
  if [[ "$worker" != "$PRIOR_WORKER" ]]; then
    [[ "$worker" == "$Q_IMAGE" ]] && v5_worker_image_only "$PRIOR_WORKER" "$DELIVERY_EVIDENCE/worker-restored.json" >"$DELIVERY_EVIDENCE/restore-check.txt" || return 1
  fi
  if [[ "$actual" != "$Q_PRIOR" ]]; then qrollback || return 1; fi
  python3 scripts/production-time.py monitor >"$DELIVERY_EVIDENCE/time-restored.json"
}
# Run only after the compatibility review below.
if v6_rollback; then printf 'Verify the restored dashboard, worker and schedule.\n'; fi
```

24. **Compatibility decision before reverting.** Image rollback restores code only. Preserve all post-cutoff mappings, aliases, private drafts, approvals, manual revisions, history cursors, token rotations, observations and audits. A permanently erased project cannot be recovered through image rollback. Its content-free ID marker prevents retries recreating it. The older code may show source-only projects, mishandle retired automatic records, reject newly reviewed shared historical anchors or attempt forbidden deletes. After such changes, prefer a reviewed forward fix or a compatible replacement image. Do not route to a revision that cannot safely read the current ledger. Never roll back by erasing collections, merging job histories, resetting checkpoints, replaying historical imports, changing IAM or restoring old tokens. Recheck roles, finance visibility, schedule, outstanding history and a same-cutoff private comparison before resuming staff work.

## Evidence and limitations

- In the PR validation run download **production-container-browser-evidence**. The `platform-routes-browser/intelligent` folder contains the new workflow, same-width `before-` captures, leadership, department, parent, detail, confirmation, attention and presentation evidence. `platform-routes-browser/qbo-invoices` contains `v635-before-finance-1440-light` and `v6-client-1440-light` plus light, dark, system, mobile and stale/empty cases. Existing `route-layout-audit` and `experience-v4` evidence covers the broader shell. All fixtures are synthetic.
- Only independently approved invoice data is in the client view. Balance reductions can include credits or adjustments. No inferred payment dates or cash receipts. Publication-month activity retains at most 24 observed months per visible delivery project. Missing observations cannot establish historic active counts. The next publication starts the series when a legacy project has no record.
- Reconciliation preview scans the bounded enrolled history on demand in groups of 25 jobcodes and pages of 160 records. Confirmation repeats the checks inside a transaction. The overview uses already loaded records for indicative counts. The detailed server review is authoritative. No new polling, provider reimport or background infrastructure. Measure real inventory latency, production data consistency and the first scheduled run during controlled acceptance.
