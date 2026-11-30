import { Building2, Check, FolderKanban, Link2, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { qboDiscoveryMessages, type QboCustomer, type QboCustomerSearchPage, type QboDiscoveryProgress, type QboProjectRow, type QboSetup } from "../projects/qbo-discovery";
import { PlatformLink } from "./PlatformHome";
import { periodHref } from "./portal-location";
import { ApiError, type SecuredApiClient } from "./client";

function setupError(problem: unknown) {
  if (problem instanceof ApiError) {
    if (Object.hasOwn(qboDiscoveryMessages, problem.code)) return qboDiscoveryMessages[problem.code];
    if (problem.status === 409) return "Another QuickBooks operation changed the setup. Refresh the setup and try again.";
  }
  return "QuickBooks setup could not be updated. Retry the operation.";
}


type SearchRun = {
  term: string; exhaustive: boolean; matches: QboCustomer[]; last?: QboCustomerSearchPage; restart?: boolean;
};
type BrowsePage = { page: number; matches: QboCustomer[]; more: boolean };

function customerReference(customer: QboCustomer) {
  return (customer.active ? "Active" : "Inactive") + " · Ref. ending " + customer.id.slice(-3);
}

function customerSearchError(problem: unknown) {
  if (problem instanceof ApiError) {
    if (problem.status === 429) return "QuickBooks is limiting requests. Wait a moment, then retry.";
    if (problem.code === "qbo_discovery_timeout") return "QuickBooks took too long to respond. Retry from the last checked page.";
    if (problem.code === "qbo_customer_search_changed" || problem.code === "qbo_customer_search_expired") return setupError(problem);
    if (problem.code === "qbo_discovery_pagination") return "QuickBooks returned an inconsistent page. Start the search again.";
    if (problem.status === 409) return "Another QuickBooks request is finishing. Wait a moment, then retry.";
  }
  return "QuickBooks could not complete this request. Retry from the last checked page.";
}

export function QboCustomerSetup({ client, tenant, setup, reload, month, onDiscovering }: {
  client: SecuredApiClient; tenant: string; setup: QboSetup; reload: () => void; month: string; onDiscovering: (active: boolean) => void;
}) {
  const [term, setTerm] = useState("");
  const [search, setSearch] = useState<SearchRun>();
  const [browse, setBrowse] = useState<BrowsePage>();
  const [browseTarget, setBrowseTarget] = useState<number>();
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const searchRequest = useRef<AbortController>(undefined);
  const [progress, setProgress] = useState<QboDiscoveryProgress>();
  const [verifying, setVerifying] = useState(false);
  const operation = useRef<AbortController>(undefined);
  const [customer, setCustomer] = useState<QboCustomer>();
  const [changing, setChanging] = useState(false);
  const [selected, setSelected] = useState<QboProjectRow>();
  const [target, setTarget] = useState("");
  const [projectFilter, setProjectFilter] = useState("");
  const [targetFilter, setTargetFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  useEffect(() => () => { operation.current?.abort(); onDiscovering(false); }, [onDiscovering]);
  useEffect(() => {
    clearPicker(); setChanging(false); setSelected(undefined); setTarget("");
  }, [setup.company.realm, setup.binding]);
  useEffect(() => () => searchRequest.current?.abort(), []);
  async function request<T>(action: string, fields: Record<string, unknown> = {}, signal?: AbortSignal) {
    return client.call<T>(tenant, "invoices/discovery", {
      method: "POST", signal, body: { action, realm: setup.company.realm, bindingId: setup.binding ?? null, ...fields },
    });
  }
  async function submit(action: string, fields: Record<string, unknown>, message: string) {
    setBusy(true); setError(""); setStatus("");
    try {
      await request(action, fields);
      reload(); setStatus(message); setSelected(undefined);
    } catch (problem) {
      setError(setupError(problem));
      reload();
    } finally { setBusy(false); }
  }
  function clearPicker() {
    searchRequest.current?.abort();
    searchRequest.current = undefined;
    setSearch(undefined); setBrowse(undefined); setBrowseTarget(undefined);
    setCustomer(undefined); setSearching(false); setSearchError("");
  }
  async function find(initial: SearchRun) {
    if (searchRequest.current) return;
    const controller = new AbortController();
    searchRequest.current = controller;
    setSearching(true); setSearchError(""); setError(""); setStatus("");
    setBrowse(undefined); setBrowseTarget(undefined); setCustomer(undefined); setSearch(initial);
    let run = initial;
    const matches = new Map(initial.matches.map(match => [match.id, match]));
    try {
      do {
        const result = await request<QboCustomerSearchPage>("search", {
          term: run.term, exhaustive: run.exhaustive, ...(run.last?.cursor && { searchCursor: run.last.cursor }),
        }, controller.signal);
        if (controller.signal.aborted) break;
        for (const match of result.matches) matches.set(match.id, match);
        run = { ...run, matches: [...matches.values()], last: result };
        setSearch(run);
      } while (run.last?.cursor);
    } catch (problem) {
      if (!controller.signal.aborted) {
        const restart = problem instanceof ApiError &&
          ["qbo_customer_search_changed", "qbo_customer_search_expired", "qbo_discovery_pagination"].includes(problem.code);
        setSearch({ ...run, restart });
        setSearchError(customerSearchError(problem));
      }
    } finally {
      if (searchRequest.current === controller) {
        searchRequest.current = undefined;
        setSearching(false);
      }
    }
  }
  async function browsePage(page: number) {
    if (searchRequest.current) return;
    const controller = new AbortController();
    searchRequest.current = controller;
    setSearch(undefined); setBrowseTarget(page); setCustomer(undefined);
    setSearching(true); setSearchError(""); setError(""); setStatus("");
    try {
      const result = await request<Omit<BrowsePage, "page">>("browse", { page }, controller.signal);
      if (!controller.signal.aborted) setBrowse({ page, ...result });
    } catch (problem) {
      if (!controller.signal.aborted) setSearchError(customerSearchError(problem));
    } finally {
      if (searchRequest.current === controller) {
        searchRequest.current = undefined;
        setSearching(false);
      }
    }
  }
  async function discover(selection: { rootId: string } | { discovery: QboDiscoveryProgress }) {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    onDiscovering(true);
    setBusy(true); setError(""); setStatus("");
    try {
      let next;
      if ("rootId" in selection) {
        setVerifying(true);
        ({ discovery: next } = await request<{ discovery?: QboDiscoveryProgress }>("bind", { rootId: selection.rootId }, controller.signal));
        setVerifying(false);
        reload();
      } else next = selection.discovery;
      while (next && !controller.signal.aborted) {
        setProgress({ ...next, error: undefined });
        ({ discovery: next } = await request<{ discovery?: QboDiscoveryProgress }>("discover", { discoveryId: next.id }, controller.signal));
      }
      if (!controller.signal.aborted) {
        setProgress(undefined); setChanging(false);
        setStatus("Customer setup complete. Review discovered projects, then sync invoices.");
        reload();
      }
    } catch (problem) {
      if (!controller.signal.aborted) {
        setError(setupError(problem));
        reload();
      }
    } finally {
      if (operation.current === controller) operation.current = undefined;
      if (!controller.signal.aborted) { setProgress(undefined); setVerifying(false); setBusy(false); onDiscovering(false); }
    }
  }
  const searchComplete = search?.last?.cursor === null && !searchError;
  const matches = search?.matches ?? browse?.matches ?? [];
  const pickerReady = !searching && !searchError && (searchComplete || !!browse);
  const activeDiscovery = progress ?? setup.discovery;
  const visible = setup.projects.filter(project => project.name.toLocaleLowerCase().includes(projectFilter.trim().toLocaleLowerCase()));
  const targets = setup.choices.filter(item => (item.name + " " + (item.workOrder ?? "")).toLocaleLowerCase().includes(targetFilter.trim().toLocaleLowerCase()));
  return <section className="mi-qbo-setup" aria-label="QuickBooks connection setup" aria-busy={busy}>
    <header className="mi-qbo-company">
      <Building2 size={22} aria-hidden="true" />
      <div><p className="mi-kicker">Connected company</p><h3>{setup.company.name}</h3>
        <p>{setup.company.currency} home currency · {setup.confirmed ? "Confirmed by Morris staff" : "Awaiting staff confirmation"}</p></div>
      {setup.confirmed ? <span className="mi-qbo-confirmed"><Check size={15} aria-hidden="true" /> Confirmed</span> :
        <button type="button" disabled={busy} onClick={() => void submit("confirm-company", {}, "Company confirmed. Search for the customer to connect.")}>Confirm company</button>}
    </header>
    {!setup.confirmed && <p>Check that this is the correct QuickBooks company before selecting a customer.</p>}
    {setup.confirmed && setup.root && !changing && !activeDiscovery && <div className="mi-qbo-binding">
      <div><b>Bound customer</b><h3>{setup.root.name}</h3><p>{setup.projects.length} discovered projects and jobs · {setup.projects.filter(row => row.linked).length} linked</p></div>
      <button type="button" className="secure-secondary" onClick={() => { clearPicker(); setChanging(true); }}>Change customer</button>
    </div>}
    {verifying && <p className="mi-qbo-discovery-status" role="status">Verifying selected customer…</p>}
    {activeDiscovery && <div className="mi-qbo-discovery-status">
      <div role="status">
        <h3>{activeDiscovery.stage === "customers" ? "Discovering related projects" : "Preparing invoice scope"}</h3>
        <p>{activeDiscovery.customer}</p>
        <p>{activeDiscovery.pages} customer {activeDiscovery.pages === 1 ? "page" : "pages"} checked · {activeDiscovery.examined} customer records examined · {activeDiscovery.discovered} candidate jobs and projects</p>
      </div>
      {(error || activeDiscovery.error) && <p role="alert">{error || qboDiscoveryMessages[activeDiscovery.error!]}</p>}
      {!busy && <div className="secure-actions">
        <button type="button" onClick={() => void discover({ discovery: activeDiscovery })}>{activeDiscovery.error || error ? "Retry discovery" : "Resume discovery"}</button>
        <button type="button" className="secure-secondary" onClick={() => void submit("cancel-discovery", { discoveryId: activeDiscovery.id }, "Discovery cancelled.")}>Cancel discovery</button>
      </div>}
    </div>}
    {setup.confirmed && (!setup.root || changing) && !activeDiscovery && <div className="mi-qbo-picker">
      <form onSubmit={event => { event.preventDefault(); void find({ term: term.trim(), exhaustive: false, matches: [] }); }}>
        <label>Search for a customer<input type="search" placeholder="Enter the customer’s name" value={term}
          minLength={2} maxLength={100} onChange={event => { clearPicker(); setTerm(event.target.value); }} required /></label>
        <button type="submit" disabled={busy || searching || term.trim().length < 2}><Search size={16} aria-hidden="true" /> Search</button>
        <button type="button" className="secure-secondary" disabled={busy || searching} onClick={() => { setBrowse(undefined); void browsePage(1); }}>Browse Customers</button>
        {changing && <button type="button" className="secure-secondary" disabled={busy} onClick={() => { clearPicker(); setChanging(false); }}>Cancel customer change</button>}
      </form>
      {(search || browseTarget !== undefined) && <div className="mi-qbo-picker-results">
        {search ? <p role="status">
          {searching ? search.last?.phase === "inventory" ?
            "Checking company inventory: " + search.last.examined.toLocaleString() + " of " + search.last.total?.toLocaleString() + " records checked." :
            search.last?.phase === "name" ? "Checking alternate spellings and remaining customer records…" : "Searching QuickBooks customer names…" :
            searchComplete ? matches.length ? (search.last?.phase === "inventory" ? "Search complete" : "Name search complete") + " · " + matches.length.toLocaleString() + " matching customers" : "Search complete. No matching customers." :
              searchError ? "Search incomplete." : "Search paused."}
        </p> : <p role="status">{searching ? "Loading customer directory…" :
          browse ? "Browse customers · Page " + browse.page + " · " +
            (browse.matches.length ? browse.matches.length + " top-level customers" : "No top-level customers on this page") + (!browse.more ? " · Last page" : "") : null}</p>}
        {searchError && <p role="alert">{searchError}</p>}
        {matches.length > 0 && <label>{search ? "Matching QuickBooks customers" : "QuickBooks customer directory"}
          <select disabled={busy || !pickerReady} value={customer?.id ?? ""}
            onChange={event => setCustomer(matches.find(match => match.id === event.target.value))}>
            <option value="">Select a customer</option>
            {matches.map(match => <option value={match.id} key={match.id}>
              {match.name} · {customerReference(match)}
            </option>)}
          </select>
        </label>}
        <div className="secure-actions">
          {searching && <button type="button" className="secure-secondary" onClick={() => {
            searchRequest.current?.abort(); searchRequest.current = undefined; setSearching(false);
          }}>{search ? "Pause search" : "Cancel browsing"}</button>}
          {!searching && search && !searchComplete && <button type="button" onClick={() => void find(search.restart ?
            { term: search.term, exhaustive: search.exhaustive, matches: [] } : search)}>
            {search.restart ? "Start search again" : searchError ? "Retry search" : "Resume search"}
          </button>}
          {searchComplete && search && !search.exhaustive && matches.length > 0 && search.last?.phase !== "inventory" &&
            <button type="button" className="secure-secondary" onClick={() => void find({ term: search.term, exhaustive: true, matches: [] })}>Search entire customer inventory</button>}
          {!search && browseTarget !== undefined && !searching && (searchError || browse?.page !== browseTarget) &&
            <button type="button" onClick={() => void browsePage(browseTarget)}>Retry browsing</button>}
        </div>
        {browse && (browse.more || browse.page > 1) && <div className="mi-invoice-pagination">
          <button type="button" className="secure-secondary" disabled={busy || searching || browse.page === 1} onClick={() => void browsePage(browse.page - 1)}>Previous customer results</button>
          <button type="button" className="secure-secondary" disabled={busy || searching || !browse.more} onClick={() => void browsePage(browse.page + 1)}>Next customer results</button>
        </div>}
      </div>}
      {customer && <div className="mi-qbo-binding">
        <div><b>Selected customer</b><h3>{customer.name}</h3><p>{customerReference(customer)}</p><p>Confirm that this customer belongs to the current platform workspace.</p></div>
        <button type="button" disabled={busy} onClick={() => {
          if (window.confirm(setup.root ? "Replace the bound customer? This removes the previous invoice snapshot and all its approvals." :
            "Bind " + customer.name + " to this workspace and discover its projects?")) {
            void discover({ rootId: customer.id });
          }
        }}>Confirm customer binding</button>
      </div>}
    </div>}
    {setup.root && !changing && !activeDiscovery && <details className="mi-qbo-inventory" open={setup.projects.length < 12 || undefined}>
      <summary><FolderKanban size={18} aria-hidden="true" /> Discovered projects and jobs <b>{setup.projects.length}</b></summary>
      <p>Exact work-order matches are suggestions. Linked platform projects keep their existing visibility and QuickBooks Time mappings.</p>
      {!setup.native && <p>Projects stored only as native QuickBooks projects need the optional Intuit Projects permission for verification.</p>}
      {setup.held ? <p role="status">{setup.held} invoice{setup.held === 1 ? " has" : "s have"} project details that still need review. Verified customer-owned invoices can appear to tenant-wide finance profiles. Ownership conflicts and unverified source references stay private.</p> : null}
      {setup.projects.length > 8 && <label>Find a discovered project<input type="search" value={projectFilter} onChange={event => setProjectFilter(event.target.value)} /></label>}
      {!visible.length && <p>{setup.projects.length ? "No matches." : "QuickBooks returned no descendants for this customer."}</p>}
      <ul>
        {visible.map(project => <li key={project.key}>
          <div><b>{project.name}</b><p>{project.kind === "job" ? "Customer job" : "Native QuickBooks project"}
            {!project.active && " · Historical"}{project.newlyDiscovered && " · Newly discovered"}</p></div>
          {project.linked ? <span className="mi-qbo-confirmed"><Check size={15} aria-hidden="true" /> Linked to {setup.choices.find(choice => choice.id === project.linked)?.name ?? "platform project"}</span> :
            <div className="mi-qbo-link-actions"><span>Unmapped{project.suggestions.length === 1 ? " · Suggested match" : project.suggestions.length > 1 ? " · Multiple possible matches" : ""}</span>
              <button type="button" className="secure-secondary" disabled={busy} onClick={() => {
                setSelected(project); setTarget(project.suggestions.length === 1 ? project.suggestions[0] : ""); setTargetFilter("");
              }}><Link2 size={15} aria-hidden="true" /> Link to Existing Project</button>
              <PlatformLink className="mi-qbo-create-link" href={periodHref("/workspace/projects/new", month, { "qbo-source": project.key })}>Create Project</PlatformLink>
            </div>}
        </li>)}
      </ul>
    </details>}
    {selected && <form className="mi-qbo-link-project" onSubmit={event => {
      event.preventDefault(); void submit("link", { source: selected.key, projectId: target }, "Project linked. Review any affected invoice approvals.");
    }}>
      <h3>Link {selected.name}</h3>
      <label>Find a platform project<input type="search" value={targetFilter} onChange={e => setTargetFilter(e.target.value)} /></label>
      <label>Platform project<select aria-label="Platform project" value={target} onChange={e => setTarget(e.target.value)} required>
        <option value="">Select a project</option>
        {targets.map(item => <option key={item.id} value={item.id}>{item.name}{item.workOrder ? " · " + item.workOrder : ""}</option>)}
      </select></label>
      <button type="submit" disabled={!target || busy}>Confirm link</button>
      <button type="button" className="secure-secondary" disabled={busy} onClick={() => setSelected(undefined)}>Cancel</button>
    </form>}
    <details className="mi-qbo-diagnostics"><summary>Connection diagnostics</summary>
      <p>Verified realm {setup.company.realm}{setup.root && " · CustomerRef " + setup.root.id}</p>
      {setup.discoveredAt && <p>Inventory checked <time dateTime={setup.discoveredAt}>{new Date(setup.discoveredAt).toLocaleString("en-CA", { timeZone: "America/Regina" })} Regina</time></p>}
      {setup.projects.length > 0 && <ul>{setup.projects.map(project => <li key={project.key}>{project.name} · {project.key}</li>)}</ul>}
    </details>
    {status && <p role="status">{status}</p>}
    {error && !activeDiscovery && <p role="alert">{error}</p>}
  </section>;
}
