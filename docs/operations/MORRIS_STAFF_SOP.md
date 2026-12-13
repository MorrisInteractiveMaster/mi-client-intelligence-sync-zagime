# Morris Interactive staff and administrator SOP

| Field | Detail |
| --- | --- |
| Version | 2.0 |
| Application | Zagimē V6 · Intelligent Client Intelligence Platform |
| Last verified | December 13, 2026 · Release candidate with synthetic examples |
| Audience | Morris project leads, Time operators, reporting staff and administrators |
| Owner | Morris client intelligence operations lead |
| Revision history | 2.0 · Work order families, reconciliation, exception queues, deletion and finance. 1.1 · Compact workspace and Time Allocation. |

## Contents

1. [Access and responsibilities](#1-access-and-responsibilities)
2. [Workspace reference](#2-workspace-reference)
3. [Name and create a QuickBooks Time work order](#3-name-and-create-a-quickbooks-time-work-order)
4. [Review and confirm reconciliation](#4-review-and-confirm-reconciliation)
5. [Create and maintain projects](#5-create-and-maintain-projects)
6. [Review and allocate time](#6-review-and-allocate-time)
7. [Approve effort and publish a report](#7-approve-effort-and-publish-a-report)
8. [Review invoices and document access](#8-review-invoices-and-document-access)
9. [Delete an unused test project](#9-delete-an-unused-test-project)
10. [Daily, weekly and monthly checks](#10-daily-weekly-and-monthly-checks)
11. [Troubleshooting and visual examples](#11-troubleshooting-and-visual-examples)

## 1. Access and responsibilities

1. Open the approved link. Choose **Sign in with Microsoft** and your Morris work account.
2. Open the Morris workspace. Check the client before making changes. On a phone choose **Workspace navigation**. Use **Search workspace** to locate a page or project.
3. Use the appearance icon to choose **Light**, **Dark** or **System**. The last follows your device. Sign out from the account menu at the end of the session.

Project leads prepare work and confirm delivery facts. The authorized Time administrator approves work order links and department rules. Publishers approve automatic effort and release project content. The platform administrator manages access, employee links and permanent deletion. Your QuickBooks permissions are separate. Ask the operations lead if the action you need is unavailable.

**Expected result.** You see the assigned client, the Morris navigation and the controls your role permits.

## 2. Workspace reference

| Tab | Purpose and information | Available actions | Expected outcome | Access |
| --- | --- | --- | --- | --- |
| Overview | Delivery pulse, hours, review priorities, deadlines and training | Change period, follow a count | Reach the records needing attention | Staff |
| Clients | Assigned workspace | Open projects or preview | Confirm the intended client | Staff |
| Invoices | Invoice value, remaining balances, urgency and last update | Filter, open documents, preview, review access | Check financial information separately from project progress | Staff, with separate management permissions |
| Projects | Hierarchy, status, work order and publication state | Search, open setup, review publication | Maintain the correct project | Staff, publishers for publication |
| Create Project | Guided project setup | Select a source if available, location, schedule and people | Save a draft for review | Staff |
| Project Management | Assessment, milestones, updates and blockers | Edit, complete, reopen, save, publish | Record delivery progress | Staff, publishers for publication |
| Departments | Department summaries and assigned projects | Open a department or **Manage departments** | Check grouping and approved visibility | Authorized staff |
| Time Allocation | Recorded entries, remaining effort and exceptions | Filter, assign, split, approve or export | Classify eligible time and investigate exceptions | Staff, publishers for effort approval |
| QuickBooks Time Mapping | Discovered work orders, family proposals and historical impact | Inspect, confirm, resume | Maintain verified links | Staff view, Time administrator confirms |
| Budgets & Delivery Health | Caps, consumption and delivery risks | Compare hours with limits, open a project | Follow up on exceptions | Staff |
| Team Directory | People and available profiles | Review contacts and available sync action | Keep assignments current | Authorized staff |
| Published client report | Released content | Check period and visible projects | Verify what has been published | Staff preview |
| Draft Preview | Proposed content | Check changes and return | Catch mistakes before release | Staff only |
| Presentation | Briefing chapters | Navigate and exit | Review the briefing before sharing | Staff |
| Audit & Settings | Workspace activity | Inspect recent changes | Trace an action | Authorized staff |
| Control Panel | Protected workspace settings | Review access | Verify authorized users | Platform administrator |
| Employee Mapping | Verified Time identities and WordPress profiles | Review and confirm employee links | Group verified identities correctly | Platform administrator |
| Integration Health | Connection and synchronization information | Check recent results | Identify failed or delayed work | Platform administrator |

## 3. Name and create a QuickBooks Time work order

The number after **WO** identifies the family. The suffix after the hyphen explains how Morris delivers the work. Put the code first, then a short, specific title. Use the signed work order and the approved project plan. The examples below illustrate names only.

| Example name | Intended location |
| --- | --- |
| WO1267-GEN — Regular Consulting | Parent Project for WO1267. General time can stay here. |
| WO1267-HR.1 — HR Policy Review | HR delivery project within WO1267 |
| WO1267-HLTH.1 — Health Consulting | First Health project in WO1267 |
| WO1267-HLTH.2 — Advisory Health Department | A distinct second Health project in the same family |
| WO1267-CFW.1 — CFW Consulting | CFW delivery project |
| WO1268-GEN — Finance Department Advisory Support | Separate parent family |
| WO1268-FIN.1 — Financial Consulting | Finance delivery project within WO1268 |
| WO1267-DSHBRD — Dashboard Development | Confirm the department with the owner before setting a rule. |
| WO1411 | Legacy standalone work. Check its actual relationship individually. |

1. Search the existing customer’s work orders first. Check whether an existing job needs a name correction. A new job with the same title has a different identity.
2. Ask the authorized QuickBooks Time operator to open **Jobs** or **Customers**, locate the verified customer and choose **Add sub job** beside the appropriate existing record. If another system maintains that list, ask its operator to create the work order there. Never create a second customer to work around missing access. See [Intuit’s job setup instructions](https://quickbooks.intuit.com/learn-support/en-us/help-article/product-setup/create-manage-jobs-customers-quickbooks-time/L7B6sd2Pt_US_en_US).
3. Enter the approved name, save and check which team members can record time against it. Keep general consulting available under its own GEN code. A department groups delivery projects in Morris. There is no need to invent a Time job for a department.
4. After the next successful daily Time sync, normally scheduled for 6 a.m. Regina time, open **QuickBooks Time Mapping**. Search by code and verify the customer and jobcode. If missing, check **Connection status** before creating anything else.

**Expected result.** The work order appears for review. Discovery alone gives clients no new access and makes no decision about which existing project to use.

## 4. Review and confirm reconciliation

### Check a family before making changes

1. Open **QuickBooks Time Mapping**. Start with **Work orders** and clear any prior search. Check the verified customer. Choose **Parents**, **Delivery**, **Linked**, **Ready to create**, **Needs review** or **Conflicts** to narrow the list. **Historical entries** counts eligible time records rather than jobs.
2. Expand the family. Read the original name, previous name where available, department, proposed destination and hours. Compare **Open project** with the signed work and any draft already in preparation.
3. A matching name helps find a candidate. The same verified QuickBooks account, customer and jobcode establish continuity after a rename. If **Rename detected** appears, compare both names and the proposed action. **Keep current link** retains the existing project. A changed source title does not authorize replacing a project or changing a published report.
4. For **Parent needed**, locate and review the matching GEN order first. For **Mapping conflict**, open **Compare current and proposed setup**. Check both source identities and existing project locations. Stop if two jobs have one code, two projects could match, the job changed family or the work is inactive. Ask the project lead to verify the intended record before correcting setup.

### Confirm a department code

1. For **Department needed**, confirm which existing department owns the work. Use **Departments** → **Manage departments** → **Add record** if the team has approved a new department. Set name, order, description, any agreed limits and **Approve for client display** as appropriate. Choose **Save changes**. Use **Edit** for an existing department.
2. Return to **QuickBooks Time Mapping** → **Department rules**. Read the current rules. Enter the letters of the **Department code**, such as DSHBRD, without the family, hyphen or sequence. GEN is reserved.
3. Select **Existing department** and choose **Confirm department rule** only when the choice applies to future proposals for that code. Check the refreshed work orders. Existing reviewed links remain in place.

### Approve private drafts and links

1. Choose **Review proposal** for a single eligible item or **Review with parent** when the parent also needs confirmation. **Review family** groups eligible items in a family. **Review all eligible** uses the eligible proposals in the current view. Clear filters first if you intend to review every family.
2. In **Review reconciliation**, read every action. **Create private draft** prepares a new project. **Link existing project** reuses the existing project. Check current and proposed paths, recorded time, manual assignments, splits, automatic classifications, eligible entries and the effect on publication.
3. If creating drafts, choose **Project manager for new drafts**. The selected active team member applies to all new drafts in this confirmation. Review smaller groups when managers differ. For any unexpected change choose **Cancel**.
4. After the responsible lead has approved the list, check the number beside **Confirm reconciliation** and confirm once. Stay on the page while historical processing runs. Read the final counts and inspect every conflict.
5. Open **Projects** and verify each draft’s name, manager, location and arrangement before adding dates or caps. Confirm the source is linked once. Client reporting remains unchanged.

**Example.** The parent and two Health projects have been discovered together. Review WO1267-GEN and both numbered jobs. If the first job already belongs to an existing project, check that its proposal retains or links that record. Expect a new private draft only for work that needs one. Leave pending department codes for separate review.

### Map an existing project or resume historical work

1. If a project predates its job, find the source and verify any proposed existing match. For individual mapping, choose **Review mapping** or **Link manually** where offered. Select **Parent Project** for general time or **Delivery Project** for specific work. Check its parent and department.
2. Wait for **Review reporting impact**. Review eligible hours, unchanged rows, splits, conflicts and exclusions. Check **I reviewed the project and affected hours** and choose **Confirm mapping** only for the correct destination. If the record changed, review the new impact first.
3. The historical check runs in batches. If interrupted, open **View work order** on the linked delivery job and use **Continue historical classification** or **Check historical entries**. Check processed, classified, unchanged, conflict and remaining counts. Investigate any discrepancy in **Time Allocation**. Avoid creating another project or importing the same hours again.
4. Check the next successful sync. Eligible new time on a reviewed delivery job receives its staff classification automatically. General parent hours stay at the parent until someone knows which delivery project they belong to.

**Example.** Five eligible historical entries and one existing manual split should leave five newly classified entries and the original split intact. A later two-hour entry for that job should add two hours once. New staff classifications await effort approval.

## 5. Create and maintain projects

1. For a project that already has a proposal, check section 4 first. Otherwise open **Create Project**. In **Project identity**, choose an available **QuickBooks Time Work Order** if known. Verify the suggested name and type. If a possible match appears, inspect that record before continuing. You can start without a work order.
2. Choose **Parent Project** for the family or **Delivery Project** for specific work. A delivery project needs an existing parent and department. Check both in **Location**. If the parent is still a proposal, reconcile the family together first. Enter only approved client-facing wording in **Client description**.
3. In **Schedule and hours**, use the agreed arrangement and optional caps. Keep the overall start and end separate from **Delivery activity dates and venue**. Choose **One day**, **Consecutive days**, **Separate dates** or **Ongoing or unscheduled**. For multiple dates, check the count. For consecutive days include the first and last days. Keep **Use the same venue for all dates** checked for one venue or clear it and fill in each date’s venue.
4. In **People**, select at least one manager for a new project and add team members as needed. Check **Review**, then **Save Draft**. A pending work order still requires confirmation in **QuickBooks Time Mapping**.
5. For existing work, open **Project Management**, find the project and choose **Project setup**. If the old structure needs repair, use **Update project hierarchy** when offered. Verify the agreed parent and department, check existing assignments and save. Published edits can remain private for review. Ask the lead to check any affected mappings before releasing changes.
6. Use **Work completion** for an evidence-based assessment. Update applicable milestones, check completed items and confirm the actual completion date. Uncheck a milestone to reopen it. Use **Report blocker** for a real obstacle, keeping the client-facing explanation separate from the private note. Use **Resolve blocker** once resolved. Check the visibility of updates.
7. Set **Delivery status** to completed and confirm the actual date when work ends. To reopen, choose the appropriate active status and review the assessment again. Choose **Save Draft** to retain changes for review. Delivery completion and publication are separate decisions.

**Expected result.** The intended record contains the agreed delivery plan, people and progress. A draft on an already published project leaves the prior report visible.

## 6. Review and allocate time

1. Open **Time Allocation**, set the period and use **Apply period**. Start with **Needs attention**. Use **Remaining time** for unassigned effort, **Mapping review** for source links, **Source corrections** for changed records and **Awaiting approval** for automatic classifications. Choose **All entries** for the complete history within the selected scope. A row can occur in several queues, so never add the queue counts.
2. Select **Consultant** and search by name. Add one or more verified identities. Check the matched count and hours. Remove a chip or use **Clear consultants**. Use **Advanced filters** for work order, parent, department, delivery project, allocation status, mapping status or classification source. Choose **Apply filters**. A scope change clears selection.
3. Open **Manage Time**. Read the recorded duration, original description if available and Parent Project. Pick a department to narrow **Delivery Project**, or pick a project first and verify the department it fills in. General time can remain at the work order while the assignment is uncertain.
4. Use **Reporting description** for the reporting explanation and **Internal note** for private context. The original description stays intact. Choose **Save notes** for note-only changes when offered. Review the result before **Save allocation**, since a manual assignment can change the effort reported on a published project.
5. For partial or shared work, use **Advanced split allocation**. Enter **Allocated seconds** for each portion and **Add split** as needed. One hour is 3,600 seconds. A two-hour entry split into 5,400 and 1,800 seconds leaves no remainder. Check the displayed remainder before saving. Never exceed the original duration.
6. To correct an assignment, compare the latest source and **Activity History**. Choose **Use this revision as a draft** where offered or edit the current portions. Recheck and save a new revision. Keep an unresolved source conflict for the Time administrator.

### Bulk assignment by consultant

1. Select **Remaining time**, a consultant, the period and one parent. Check the work orders. Exclude time that should stay general.
2. Use **Select eligible entries on this page** for that page or **Select all eligible matches** across filtered pages. Check the selected count, recorded and remaining hours. Deselect exceptions. If multiple parents are present, choose a compatible parent group and handle the others separately.
3. Choose **Department** and **Delivery Project**, then **Review allocation**. Check the destination, total and exclusions before **Apply allocation**. Keep the page open through processing.
4. Review saved entries and conflicts. If interrupted, use **Check this bulk request again** or **Retry unsaved entries** when offered. Review changed source records before a fresh selection.

**Example.** A consultant recorded six general hours. Only two of those hours relate to a workshop. Use **Manage Time** to assign 7,200 seconds. The remaining four hours stay general and the parent still represents six hours of work. Reserve bulk assignment for entries whose entire eligible remainder belongs to the chosen project.

## 7. Approve effort and publish a report

1. Compare **Overview**, the project, parent, department and **Budgets & Delivery Health** for the same period. Recorded time is the source total. Attributed time identifies the responsible parent or project. Delivery classification describes how that time was used. Avoid adding these views of the same time together.
2. In **Time Allocation** → **Awaiting approval**, apply a single **Delivery Project** filter. An authorized publisher chooses **Select this project’s automatic classifications**, checks the selection, chooses **Review effort approval** and then **Approve selected effort**. Approved effort on an already published project may become visible immediately. Never create a duplicate manual allocation just to approve it.
3. Open **Draft Preview** and check the period, client wording, project team, dates, progress, milestones and blockers. Check **Client visibility settings** in **Project Management** for publication of schedule dates, hour caps or the delivery phase.
4. After approval choose **Save & Publish** and confirm **Publish**. For a group, use **Projects** → **Review & Publish** and examine each selected project. Verify the released content in **Published client report**. A staff preview can differ from an individual client’s access.
5. Check the period, order and scope before using a CSV export. Save staff-only files in the approved Morris location.

**Example.** Review a training project’s mapped effort, confirm that its approved milestones match the delivery record, approve the selected hours and publish the agreed update. Open the published project for that month and check both wording and reported hours.

## 8. Review invoices and document access

1. In **Invoices**, check the last successful sync and any stale warning. Use **Open invoice register**, search and filters to inspect the balance. Credits and adjustments may also settle an invoice. Compare like currencies and count a shared invoice only once.
2. Use **Preview client invoices**. **Full customer finance preview** shows the customer's verified invoice information. Under **Finance preview**, select the relevant profile to check restricted access. A verified invoice summary can appear after sync independently of a project report or PDF.
3. Only the authorized administrator should change **Client finance access**. Verify the person, email and approved scope before granting or removing tenant-wide access. Check **Confirm change** carefully. Access persists across updates.
4. Where available, choose **View invoice**, inspect every page for confidential information and use **Mark original PDF reviewed**. Only after permission is confirmed choose **Share reviewed PDF**. Use **Withdraw PDF access** to stop further document access. A summary can remain visible.
5. Refer mapping discrepancies and stale balances to the finance lead. Coordinate any **Sync invoices** action with that lead. Avoid disconnecting or changing the customer to troubleshoot a missing record.

## 9. Delete an unused test project

1. A platform administrator locates the exact record under **Projects** or **Project Management** and chooses **Delete project**.
2. In **Review permanent deletion**, verify the name, type, code, parent, department, visibility and milestones. For **Protected from deletion**, follow the listed links. Check draft children as well as live children. Review source and financial links, access assignments, effort and publication history with the responsible lead.
3. Keep historical records intact. If work has ended, consider **Closed** in **Project Management**. Never dismantle valid mappings, access or published history simply to make deletion possible.
4. For an eligible unused private test project only, confirm authority to erase its private notes, updates and milestones. Type the exact name and choose **Delete permanently**. If information changes, use **Check again** and repeat the review.
5. Refresh the project list and check activity. The project disappears from operational views. An audit record remains. Existing people and any unconfirmed QuickBooks job remain. The deletion cannot be undone.

## 10. Daily, weekly and monthly checks

1. **Daily.** Check **Overview** → **Action priorities**, last successful Time sync, new work orders, source corrections and current blockers. Escalate unexplained missing records promptly.
2. **Weekly.** Review proposed changes, saved links, consultants, overdue dates and pending approvals. In **Employee Mapping**, compare a verified Time employee with the correct active WordPress profile. Verify identity independently before **Confirm employee link**. Several verified Time identities can belong to one person. Use **Scan more imported time** when needed. Check **Integration Health** for gaps.
3. **Monthly.** Reconcile recorded and classified effort at the same cutoff, check caps, approve reviewed effort, publish client updates and verify the published view. Check invoice freshness with Finance. Store approved exports securely.

## 11. Troubleshooting and visual examples

| Issue | Next step |
| --- | --- |
| Work order missing | Confirm the enrolled customer, job and last sync. Check **Inactive or removed** in the mapping filter. Escalate a missing source to avoid creating a duplicate. |
| Family cannot be confirmed | Clear filters to include the parent, confirm the department rule and check for conflicting identities. Refresh if the inventory changed. |
| Two consultants share a name | Compare the verified Time identities with the operations lead before linking profiles. |
| No eligible time | Check the queue, period, parent and existing splits or automatic classifications. |
| Totals differ | Check cutoff, filters, manual assignments, pending approvals and publication state. Ask the reporting lead to reconcile any difference. |
| Repeated failure or missing permission | Send the technical administrator the page, time and non-sensitive message. Never send credentials or private records. |

**Visual examples.** On the [release validation run](https://github.com/MorrisInteractiveMaster/mi-client-intelligence-sync-zagime/actions), open **production-container-browser-evidence** → **platform-routes-browser** → **intelligent**. The examples use synthetic data.

| Screenshot | What to look for |
| --- | --- |
| overview-1440.png and mapping-1440.png | Start at Action priorities, then check the family heading and eligible count. |
| review-rename.png and department-rule.png | Compare previous and current names, then locate the reusable rule selector. |
| review-family.png and recognized-project.png | Check destinations before confirming or saving. |
| time-1440.png, consultant.png, bulk.png and drawer.png | Check queue, selected scope, remaining hours and private notes. |
| permanent-deletion-light-1440.png and protected-dependencies-light-1440.png | Compare the exact-name field with protected-history links. |
