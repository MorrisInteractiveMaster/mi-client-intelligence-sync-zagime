import { useEffect, useState } from "react";
import { ArrowUpRight, ShieldAlert, Trash2 } from "lucide-react";
import { deliveryKindNames } from "../projects/delivery";
import type { ProjectDeletionReview } from "../projects/model";
import { ApiError, type SecuredApiClient } from "./client";
import { ManagementDialog } from "./ManagementDialog";
import { PlatformLink } from "./PlatformHome";
import { staffPath } from "./platform-routes";
import "./project-deletion.css";

function resolution(reason: string, id: string) {
  switch (reason) {
    case "Child projects":
      return { href: staffPath("projects") + "?project-parent=" + id, label: "Review hierarchy",
        help: "Choose another parent in each child’s setup. Check saved drafts as well." };
    case "QuickBooks Time mappings":
    case "Imported source records":
      return { href: staffPath("mapping"), label: "Review linked work orders",
        help: "Keep the source history intact. Closing this project leaves the QuickBooks work order unchanged." };
    case "Automatically classified time":
    case "Manual allocations, splits or reporting history":
      return { href: staffPath("hours") + "?period=all", label: "Open Time Allocation",
        help: "Review or correct assignments there. Corrections preserve the original history." };
    case "Invoice records or project links":
      return { href: staffPath("invoices"), label: "Review Invoices",
        help: "Financial links and their history must be preserved." };
    case "Client access assignments":
      return { href: "/control/access", label: "Review client access",
        help: "Have the access administrator verify the affected profiles before changing assignments." };
    case "Extended audit history requires review":
      return { href: "/control/audit", label: "Review activity",
        help: "The history exceeds the automatic safety check. Ask the administrator to review it." };
    default:
      return { href: staffPath("projects", id), label: "Review project setup",
        help: "Withdrawing published content does not erase its publication history." };
  }
}

export function ProjectDeletion({ id, client, tenant, close, onDeleted }: {
  id: string;
  client: SecuredApiClient;
  tenant: string;
  close: () => void;
  onDeleted: () => void;
}) {
  const [review, setReview] = useState<ProjectDeletionReview>();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [attempt, setAttempt] = useState(0);
  const path = "projects/" + id + "/deletion";
  useEffect(() => {
    const controller = new AbortController();
    client.call<ProjectDeletionReview>(tenant, path, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setReview(data);
    }, error => {
      if (!controller.signal.aborted) setProblem(error instanceof ApiError && error.status === 403
        ? "This project no longer exists or your account does not have administrator access."
        : "Could not check project history. Try again before deleting anything.");
    });
    return () => controller.abort();
  }, [client, tenant, path, attempt]);

  async function remove() {
    if (!review || name !== review.name || busy || review.blockers.length) return;
    setBusy(true);
    setProblem("");
    try {
      const result = await client.call<ProjectDeletionReview>(tenant, path, { method: "POST", body: { expectedRevision: review.revision, name } });
      if (!result.deleted) throw Error("Deletion unconfirmed");
      onDeleted();
    } catch (error) {
      setReview(undefined);
      setName("");
      setProblem(error instanceof ApiError && error.status === 409
        ? "The workspace changed. Review the latest dependencies before confirming again."
        : "Deletion could not be confirmed. Check the latest project status before retrying.");
      setBusy(false);
    }
  }

  return <ManagementDialog title="Review permanent deletion" close={close} busy={busy}>
    {!review && !problem && <p role="status">Checking project dependencies…</p>}
    {problem && <><p role="alert">{problem}</p>
      <button type="button" onClick={() => { setProblem(""); setAttempt(value => value + 1); }}>Check again</button></>}
    {review && <form className="mi-project-purge" onSubmit={event => { event.preventDefault(); void remove(); }}>
      <h4>{review.name}</h4>
      <dl>
        <div><dt>Type</dt><dd>{deliveryKindNames[review.kind]}</dd></div>
        <div><dt>Work order code</dt><dd>{review.code || "None entered"}</dd></div>
        {review.kind !== "engagement" && <>
          <div><dt>Parent</dt><dd>{review.parent || "None"}</dd></div>
          <div><dt>Department</dt><dd>{review.department || "None"}</dd></div>
        </>}
        <div><dt>Visibility</dt><dd>{review.published ? "Published" : "Private"}</dd></div>
        <div><dt>Milestones</dt><dd>{review.milestones}{review.activeBlocker && " · Blocked"}</dd></div>
      </dl>
      {review.blockers.length ? <>
        <p className="mi-purge-status"><ShieldAlert size={17} aria-hidden="true" />Protected from deletion</p>
        <ul>{review.blockers.map(blocker => {
          const target = resolution(blocker, id);
          return <li key={blocker}><strong>{blocker}</strong>
            {blocker === "Child projects" && <div>{review.children.map(child =>
              <PlatformLink key={child.id + child.draft} href={staffPath("projects", child.id)} onClick={close}>
                {child.name}{child.draft ? " (draft)" : ""} <ArrowUpRight size={14} aria-hidden="true" /></PlatformLink>)}
              {review.moreChildren && "More children in the hierarchy."}</div>}
            {blocker === "QuickBooks Time mappings" && !!review.workOrders.length &&
              <div>{review.workOrders.join(" · ")}{review.moreWorkOrders && " and more"}</div>}
            <p>{target.help}</p>
            <PlatformLink href={target.href} onClick={close}>{target.label}</PlatformLink>
          </li>;
        })}</ul>
        <p>To keep this history and end delivery, choose <b>Closed</b> in <PlatformLink href={staffPath("management", id)} onClick={close}>Project Management</PlatformLink>.</p>
      </> : <>
        <p>No child projects, active source links, recorded time, classifications, allocations, invoices or publication history found.</p>
        <p>This will permanently erase the project, including private notes, milestones and updates.
          {review.placement && " Its portfolio placement will be removed."}
          {review.directoryLinks > 0 && " Directory links to this project will be removed. Team profiles stay intact."}
          {review.pendingWorkOrder && " The unconfirmed work order remains in QuickBooks Time."} This cannot be undone.</p>
        <label>Type the exact project name<input autoComplete="off" spellCheck={false} disabled={busy} value={name} onChange={event => setName(event.target.value)} /></label>
      </>}
      <footer>
        <button type="button" className="secure-secondary" onClick={close} disabled={busy}>{review.blockers.length ? "Close" : "Cancel"}</button>
        {review.blockers.length === 0 && <button type="submit" className="mi-purge-confirm" disabled={busy || name !== review.name}><Trash2 size={16} aria-hidden="true" />{busy ? "Deleting…" : "Delete permanently"}</button>}
      </footer>
    </form>}
  </ManagementDialog>;
}
