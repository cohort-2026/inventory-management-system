import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import AppLayout from "../components/AppLayout";
import PageHeader from "../components/PageHeader";
import { useAuth } from "../utils/AuthContext";
import { Link } from "react-router-dom";

type LocationType = "warehouse" | "shop" | "virtual";
type Location = { location_id: string; code: string; name: string; description: string | null; address: string | null; status: "active" | "inactive"; type: LocationType };
type Fields = { code: string; name: string; description: string; address: string; type: "warehouse" | "shop" };
const empty: Fields = { code: "", name: "", description: "", address: "", type: "warehouse" };
const API = `${(import.meta.env.VITE_API_URL ?? window.location.origin).replace(/\/+$/, "")}/api/locations`;

async function readResponse(response: Response): Promise<unknown> {
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = data && typeof data === "object" && "error" in data && typeof data.error === "string" ? data.error : `Request failed (HTTP ${response.status}).`;
    throw new Error(response.status === 409 ? `Conflict: ${message}` : message);
  }
  return data;
}
function isLocation(value: unknown): value is Location {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return typeof item.location_id === "string" && typeof item.code === "string" && typeof item.name === "string" && (item.type === "warehouse" || item.type === "shop" || item.type === "virtual") && (item.status === "active" || item.status === "inactive") && (item.description === null || typeof item.description === "string") && (item.address === null || typeof item.address === "string");
}
async function listLocations(signal?: AbortSignal): Promise<Location[]> {
  const response = await fetch(API, { credentials: "include", headers: { Accept: "application/json" }, signal });
  const result = await readResponse(response);
  if (!result || typeof result !== "object" || !("items" in result) || !Array.isArray(result.items) || !result.items.every(isLocation)) throw new Error("Unexpected locations API response.");
  return result.items;
}
async function mutate(url: string, method: "POST" | "PUT", data?: object) {
  return readResponse(await fetch(url, { method, credentials: "include", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify(data ?? {}) }));
}

export default function Locations() {
  const { user } = useAuth();
  const manager = user?.roleName === "Manager";
  const [items, setItems] = useState<Location[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [working, setWorking] = useState(false);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "active" | "inactive">("all");
  const [fields, setFields] = useState<Fields>(empty);
  const [editing, setEditing] = useState<Location | null>(null);
  const [deactivating, setDeactivating] = useState<Location | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true); setLoadError("");
    try { setItems(await listLocations()); } catch (error) { setLoadError(error instanceof Error ? error.message : "Unable to load locations."); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void listLocations(controller.signal).then(setItems).catch(err => { if (!controller.signal.aborted) setLoadError(err instanceof Error ? err.message : "Unable to load locations."); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, []);

  const visible = useMemo(() => items.filter(item => (filter === "all" || item.status === filter) && `${item.name} ${item.code} ${item.type}`.toLowerCase().includes(search.trim().toLowerCase())), [items, search, filter]);
  function change<K extends keyof Fields>(key: K, value: Fields[K]) { setFields(current => ({ ...current, [key]: value })); }
  function startEdit(item: Location) {
    setEditing(item); setDeactivating(null); setActionError(""); setNotice("");
    setFields({ code: item.code, name: item.name, description: item.description ?? "", address: item.address ?? "", type: item.type === "shop" ? "shop" : "warehouse" });
    document.getElementById("f16-location-form")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!manager || working) return;
    setActionError(""); setNotice(""); setWorking(true);
    try {
      const payload = { code: fields.code.trim(), name: fields.name.trim(), description: fields.description.trim() || null, address: fields.address.trim() || null, type: fields.type };
      if (!payload.code || !payload.name) throw new Error("Code and name are required.");
      if (payload.code.toUpperCase() === "SYS-TRANSIT") throw new Error("SYS-TRANSIT is reserved for system transfers.");
      if (editing) await mutate(`${API}/${encodeURIComponent(editing.location_id)}`, "PUT", payload);
      else await mutate(API, "POST", payload);
      setNotice(editing ? "Location updated successfully." : "Location created successfully.");
      setEditing(null); setFields(empty); await refresh();
    } catch (error) { setActionError(error instanceof Error ? error.message : "Unable to save location."); }
    finally { setWorking(false); }
  }
  async function deactivate() {
    if (!manager || !deactivating || working) return;
    const target = deactivating;
    setActionError(""); setNotice(""); setWorking(true);
    try {
      await mutate(`${API}/${encodeURIComponent(target.location_id)}/deactivate`, "POST");
      setNotice(`${target.name} was deactivated. Historical records remain available.`);
      setDeactivating(null); await refresh();
    } catch (error) { setActionError(error instanceof Error ? error.message : "Unable to deactivate location."); }
    finally { setWorking(false); }
  }
  return <AppLayout><div className="locations-page f16-page">
    <PageHeader title="Locations" subtitle="View storage sites and manage their status without changing historical inventory records." actions={<button type="button" className="btn btn-secondary" onClick={() => void refresh()} disabled={loading || working}>Refresh</button>} />
    {notice && <p className="f16-message f16-success" role="status">{notice}</p>}
    {manager && <section className="locations-panel f16-panel" id="f16-location-form" aria-labelledby="f16-location-form-title">
      <div className="f16-panel-heading"><h2 id="f16-location-form-title">{editing ? `Edit ${editing.name}` : "Create location"}</h2>{editing && <button type="button" className="btn btn-secondary" disabled={working} onClick={() => { setEditing(null); setFields(empty); setActionError(""); }}>Cancel edit</button>}</div>
      <form className="f16-form-grid" onSubmit={event => void save(event)}>
        <div className="field"><label className="field-label" htmlFor="f16-location-code">Code *</label><input id="f16-location-code" className="field-input" value={fields.code} onChange={e => change("code", e.target.value)} maxLength={120} required disabled={working}/></div>
        <div className="field"><label className="field-label" htmlFor="f16-location-name">Name *</label><input id="f16-location-name" className="field-input" value={fields.name} onChange={e => change("name", e.target.value)} maxLength={120} required disabled={working}/></div>
        <div className="field"><label className="field-label" htmlFor="f16-location-type">Type</label><select id="f16-location-type" className="field-input" value={fields.type} onChange={e => change("type", e.target.value as Fields["type"])} disabled={working}><option value="warehouse">Warehouse</option><option value="shop">Shop</option></select><small>Virtual locations are system-managed.</small></div>
        <div className="field"><label className="field-label" htmlFor="f16-location-address">Address</label><input id="f16-location-address" className="field-input" value={fields.address} onChange={e => change("address", e.target.value)} maxLength={2000} disabled={working}/></div>
        <div className="field f16-full"><label className="field-label" htmlFor="f16-location-description">Description</label><textarea id="f16-location-description" className="field-input" rows={2} maxLength={2000} value={fields.description} onChange={e => change("description", e.target.value)} disabled={working}/></div>
        {actionError && !deactivating && <p className="f16-message f16-error f16-full" role="alert">{actionError}</p>}
        <div className="f16-full"><button type="submit" className="btn btn-primary" disabled={working}>{working ? "Saving…" : editing ? "Save changes" : "Create location"}</button></div>
      </form>
    </section>}
    <section className="locations-panel f16-panel" aria-labelledby="f16-locations-title">
      <div className="f16-panel-heading"><h2 id="f16-locations-title">All locations</h2><span className="locations-count">{items.length} total</span></div>
      <div className="f16-filters"><div className="field"><label className="field-label" htmlFor="f16-location-search">Search</label><input className="field-input" id="f16-location-search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Name, code or type"/></div><div className="field"><label className="field-label" htmlFor="f16-location-filter">Status</label><select className="field-input" id="f16-location-filter" value={filter} onChange={e => setFilter(e.target.value as typeof filter)}><option value="all">All</option><option value="active">Active</option><option value="inactive">Inactive</option></select></div></div>
      {loading ? <p role="status" className="locations-state">Loading locations…</p> : loadError ? <div className="locations-state"><p role="alert" className="f16-error">{loadError}</p><button className="btn btn-secondary" type="button" onClick={() => void refresh()}>Try again</button></div> : items.length === 0 ? <p className="locations-state">No locations exist yet.</p> : visible.length === 0 ? <p className="locations-state">No locations match the current filters.</p> : <div className="locations-table-wrap"><table className="locations-table f16-table"><thead><tr><th scope="col">Code</th><th scope="col">Location</th><th scope="col">Type</th><th scope="col">Status</th>{manager && <th scope="col">Actions</th>}</tr></thead><tbody>{visible.map(item => <tr key={item.location_id}><td>{item.code}</td><td>{item.name}</td><td>{item.type}</td><td><span className={`f16-status f16-status-${item.status}`}>{item.status}</span></td>{manager && <td><div className="f16-row-actions">{item.type === "virtual" || item.code === "SYS-TRANSIT" ? <span className="f16-muted">System-managed</span> : <><button type="button" className="btn btn-secondary" disabled={working} onClick={() => startEdit(item)}>Edit</button>{item.status === "active" && <button type="button" className="btn btn-secondary" disabled={working} onClick={() => { setDeactivating(item); setActionError(""); }}>Deactivate</button>}</>}</div></td>}</tr>)}</tbody></table></div>}
    </section>
    {deactivating && manager && <section className="f16-panel f16-confirm" aria-labelledby="f16-deactivate-title"><h2 id="f16-deactivate-title">Deactivate {deactivating.name}?</h2><p>This action keeps historical movements. It is blocked while stock remains or operational work is outstanding. Relocate stock through a transfer first.</p><p>See <Link to="/inventory">Inventory</Link> and <Link to="/movements">Movement History</Link> before proceeding.</p>{actionError && <p className="f16-message f16-error" role="alert">{actionError}</p>}<div className="f16-row-actions"><button type="button" className="btn btn-secondary" disabled={working} onClick={() => { setDeactivating(null); setActionError(""); }}>Cancel</button><button type="button" className="btn btn-primary" disabled={working} onClick={() => void deactivate()}>{working ? "Deactivating…" : "Confirm deactivation"}</button></div></section>}
  </div></AppLayout>;
}
