import { useEffect, useState } from "react";
import { ApiError, type SecuredApiClient } from "./client";

type Profile = { id: string; projectCount: number; tenantFinance: boolean };

export function InvoiceFinanceAccess({ client, tenant }: { client: SecuredApiClient; tenant: string }) {
  const [open, setOpen] = useState(false);
  return <details className="mi-finance-access" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Client finance access</summary>
    {open && <FinanceProfiles client={client} tenant={tenant} />}
  </details>;
}

function FinanceProfiles({ client, tenant }: { client: SecuredApiClient; tenant: string }) {
  const [profiles, setProfiles] = useState<Profile[]>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [epoch, setEpoch] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    client.call<Profile[]>(tenant, "invoices/finance-access", { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) { setProfiles(data); setError(""); }
    }).catch(() => { if (!controller.signal.aborted) setError("Could not load the client profiles. Try again."); });
    return () => controller.abort();
  }, [client, tenant, epoch]);

  async function update(profile: Profile) {
    setBusy(true); setError(""); setMessage("");
    try {
      await client.call(tenant, "invoices/finance-access", {
        method: "POST", body: { profile: profile.id, tenantFinance: !profile.tenantFinance, expected: profile.tenantFinance },
      });
      setProfiles(items => items?.map(item => item.id === profile.id ? { ...item, tenantFinance: !item.tenantFinance } : item));
      setMessage(profile.tenantFinance ? "Tenant-wide invoice access removed." : "Tenant-wide invoice access granted.");
    } catch (problem) {
      if (problem instanceof ApiError && problem.status === 409) setEpoch(value => value + 1);
      setError("Could not update the profile. Reload its access and try again.");
    } finally { setBusy(false); }
  }
  return <div>
    <p>Tenant-wide finance access includes direct invoices and all verified invoices in this customer’s portfolio. Project reporting permissions stay separate.</p>
    {error && <p role="alert">{error} <button type="button" className="secure-secondary" onClick={() => setEpoch(value => value + 1)}>Reload profiles</button></p>}
    {message && <p role="status">{message}</p>}
    {!profiles && !error ? <p role="status">Loading client profiles…</p> : profiles?.length ? <ul>{profiles.map(profile => {
      const reference = profile.id.slice(-8);
      return <li key={profile.id}><div><strong>Client profile · {reference}</strong><small>
        {profile.tenantFinance ? "Tenant-wide finance" : "Project scope"} · {profile.projectCount} permitted projects</small></div>
        <button className="secure-secondary" type="button" disabled={busy} onClick={() => {
          if (window.confirm((profile.tenantFinance ? "Remove tenant-wide finance access for " : "Grant tenant-wide finance access to ") +
            "client profile " + reference + "?")) void update(profile);
        }}>{profile.tenantFinance ? "Remove tenant finance access" : "Grant tenant finance access"}</button></li>;
    })}</ul> : profiles && <p>No active client profiles.</p>}
  </div>;
}
