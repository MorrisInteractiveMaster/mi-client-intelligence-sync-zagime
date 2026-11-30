import { ShieldCheck, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiError, type SecuredApiClient } from "./client";

type Profile = { id: string; name?: string; email?: string; projectCount: number; tenantFinance: boolean };
const profileName = (profile: Profile) => profile.name || profile.email || "Client profile · " + profile.id.slice(-8);

export function InvoiceFinanceAccess({ client, tenant }: { client: SecuredApiClient; tenant: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return <>
    <button ref={trigger} type="button" className="secure-secondary" aria-haspopup="dialog" aria-expanded={open} onClick={() => {
      dialog.current?.showModal(); setOpen(true);
    }}><ShieldCheck size={17} aria-hidden="true" /> Client finance access</button>
    <dialog ref={dialog} className="mi-finance-access" aria-labelledby="mi-finance-access-title"
      onClose={() => { setOpen(false); trigger.current?.focus(); }}
      onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
      <div className="mi-finance-access-content">
        <header><div><span className="mi-finance-access-eyebrow">Workspace settings</span><h2 id="mi-finance-access-title">Client finance access</h2></div>
          <button autoFocus type="button" className="secure-secondary" aria-label="Close finance access" onClick={() => dialog.current?.close()}>
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        {open && <FinanceProfiles client={client} tenant={tenant} />}
      </div>
    </dialog>
  </>;
}

function FinanceProfiles({ client, tenant }: { client: SecuredApiClient; tenant: string }) {
  const [profiles, setProfiles] = useState<Profile[]>();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Profile>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [epoch, setEpoch] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    client.call<Profile[]>(tenant, "invoices/finance-access", { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) { setProfiles(data); setError(""); }
    }).catch(() => { if (!controller.signal.aborted) setError("Could not load client profiles. Try again."); });
    return () => controller.abort();
  }, [client, tenant, epoch]);

  async function update(profile: Profile) {
    setBusy(true); setError(""); setMessage("");
    try {
      await client.call(tenant, "invoices/finance-access", {
        method: "POST", body: { profile: profile.id, tenantFinance: !profile.tenantFinance, expected: profile.tenantFinance },
      });
      setProfiles(items => items?.map(item => item.id === profile.id ? { ...item, tenantFinance: !profile.tenantFinance } : item));
      setMessage(profile.tenantFinance ? "Tenant-wide invoice access removed." : "Tenant-wide invoice access granted.");
      setSelected(undefined);
    } catch (problem) {
      if (problem instanceof ApiError && problem.status === 409) {
        setSelected(undefined);
        setEpoch(value => value + 1);
      }
      setError("Could not update the profile. Reload its access and try again.");
    } finally { setBusy(false); }
  }

  const matching = profiles?.filter(profile => [profileName(profile), profile.email ?? ""].join(" ").toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <>
    <p>Grant enabled client profiles access to this customer’s verified invoices. The grant remains active across syncs. Project reporting and original PDF review have separate permissions.</p>
    {error && <p role="alert">{error} <button type="button" className="secure-secondary" onClick={() => setEpoch(value => value + 1)}>Reload profiles</button></p>}
    {message && <p role="status">{message}</p>}
    {profiles?.length ? <label>Find a client profile<input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search by name or email" /></label> : null}
    {selected && <section className="mi-finance-confirm" aria-label="Confirm finance access">
      <h3>{selected.tenantFinance ? "Remove tenant-wide finance access?" : "Grant tenant-wide finance access?"}</h3>
      <p>{profileName(selected)}{selected.name && selected.email ? " · " + selected.email : ""}</p>
      <button type="button" className="secure-secondary" disabled={busy} onClick={() => setSelected(undefined)}>Cancel</button>
      <button type="button" disabled={busy} onClick={() => void update(selected)}>{busy ? "Saving…" : "Confirm change"}</button>
    </section>}
    {!profiles && !error ? <p role="status">Loading client profiles…</p> : matching?.length ? <ul>{matching.map(profile =>
      <li key={profile.id}><div><strong>{profileName(profile)}</strong>{profile.name && profile.email && <small>{profile.email}</small>}
        <small>{profile.tenantFinance ? "Tenant-wide finance" : "Project scope"} · {profile.projectCount} permitted projects</small></div>
        <button className="secure-secondary" type="button" disabled={busy || Boolean(selected)} onClick={() => setSelected(profile)}>
          {profile.tenantFinance ? "Remove tenant finance access" : "Grant tenant finance access"}</button></li>
    )}</ul> : profiles && <p>{profiles.length ? "No profiles match your search." : "No active client profiles."}</p>}
  </>;
}
