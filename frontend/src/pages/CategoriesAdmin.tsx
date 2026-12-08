import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import AppLayout from "../components/AppLayout";
import PageHeader from "../components/PageHeader";
import { useAuth } from "../utils/AuthContext";

type Category = { category_id: string; name: string; description: string | null; status: "active" | "inactive" };
const API = `${(import.meta.env.VITE_API_URL ?? window.location.origin).replace(/\/+$/, "")}/api/categories`;
async function request(url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(url, { credentials: "include", headers: { Accept: "application/json", ...(init?.body ? { "Content-Type": "application/json" } : {}) }, ...init });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = data && typeof data === "object" && "error" in data && typeof data.error === "string" ? data.error : `Request failed (HTTP ${response.status}).`;
    throw new Error(response.status === 409 ? `Conflict: ${error}` : error);
  }
  return data;
}
function isCategory(v: unknown): v is Category {
  if (!v || typeof v !== "object") return false;
  const r = v as Record<string, unknown>;
  return typeof r.category_id === "string" && typeof r.name === "string" && (r.description === null || typeof r.description === "string") && (r.status === "active" || r.status === "inactive");
}
async function load(signal?: AbortSignal): Promise<Category[]> {
  const data = await request(API, { signal });
  if (!data || typeof data !== "object" || !("items" in data) || !Array.isArray(data.items) || !data.items.every(isCategory)) throw new Error("Unexpected categories API response.");
  return data.items;
}
export default function CategoriesAdmin() {
  const { user } = useAuth();
  const manager = user?.roleName === "Manager";
  const [items, setItems] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [success, setSuccess] = useState("");
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "active" | "inactive">("all");
  const [editing, setEditing] = useState<Category | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [confirmation, setConfirmation] = useState<{ item: Category; action: "archive" | "reactivate" } | null>(null);
  async function refresh() {
    setLoading(true); setError("");
    try { setItems(await load()); } catch (err) { setError(err instanceof Error ? err.message : "Unable to load categories."); }
    finally { setLoading(false); }
  }
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).then(setItems).catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Unable to load categories."); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, []);
  const visible = useMemo(() => items.filter(item => (filter === "all" || item.status === filter) && `${item.name} ${item.description ?? ""}`.toLowerCase().includes(search.trim().toLowerCase())), [items, search, filter]);
  function beginEdit(item: Category) { setEditing(item); setName(item.name); setDescription(item.description ?? ""); setConfirmation(null); setSuccess(""); setActionError(""); document.getElementById("f16-category-editor")?.scrollIntoView({ behavior: "smooth", block: "start" }); }
  function reset() { setEditing(null); setName(""); setDescription(""); setActionError(""); }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!manager || busy) return;
    setActionError(""); setSuccess(""); setBusy(true);
    try {
      if (!name.trim()) throw new Error("Category name is required.");
      await request(editing ? `${API}/${encodeURIComponent(editing.category_id)}` : API, { method: editing ? "PUT" : "POST", body: JSON.stringify({ name: name.trim(), description: description.trim() || null }) });
      setSuccess(editing ? "Category updated successfully." : "Category created successfully."); reset(); await refresh();
    } catch (err) { setActionError(err instanceof Error ? err.message : "Unable to save category."); }
    finally { setBusy(false); }
  }
  async function changeStatus() {
    if (!manager || !confirmation || busy) return;
    const { item, action } = confirmation;
    setActionError(""); setSuccess(""); setBusy(true);
    try {
      await request(`${API}/${encodeURIComponent(item.category_id)}/${action}`, { method: "POST", body: "{}" });
      setSuccess(action === "archive" ? `${item.name} archived. Existing product references remain intact.` : `${item.name} reactivated.`);
      setConfirmation(null); await refresh();
    } catch (err) { setActionError(err instanceof Error ? err.message : "Unable to update category status."); }
    finally { setBusy(false); }
  }
  return <AppLayout><div className="f16-page">
    <PageHeader title="Categories" subtitle="Manage product categories while preserving existing product assignments." actions={<Link to="/settings" className="btn btn-secondary">Back to Settings</Link>} />
    {success && <p role="status" className="f16-message f16-success">{success}</p>}
    {manager && <section className="f16-panel" id="f16-category-editor" aria-labelledby="f16-category-editor-title"><div className="f16-panel-heading"><h2 id="f16-category-editor-title">{editing ? "Edit category" : "Create category"}</h2>{editing && <button type="button" className="btn btn-secondary" disabled={busy} onClick={reset}>Cancel edit</button>}</div><form className="f16-form-grid" onSubmit={e => void save(e)}><div className="field"><label className="field-label" htmlFor="f16-category-name">Category name *</label><input id="f16-category-name" className="field-input" required maxLength={120} value={name} disabled={busy} onChange={e => setName(e.target.value)}/></div><div className="field"><label className="field-label" htmlFor="f16-category-desc">Description</label><input id="f16-category-desc" className="field-input" maxLength={2000} value={description} disabled={busy} onChange={e => setDescription(e.target.value)}/></div>{actionError && !confirmation && <p className="f16-message f16-error f16-full" role="alert">{actionError}</p>}<div className="f16-full"><button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "Saving…" : editing ? "Save changes" : "Create category"}</button></div></form></section>}
    <section className="f16-panel" aria-labelledby="f16-category-list-title"><div className="f16-panel-heading"><h2 id="f16-category-list-title">Category administration</h2><div className="f16-row-actions"><span className="locations-count">{items.length} total</span><button type="button" className="btn btn-secondary" onClick={() => void refresh()} disabled={loading || busy}>Refresh</button></div></div><p className="f16-muted">Archived categories remain on existing products, but cannot be assigned to new products.</p><div className="f16-filters"><div className="field"><label className="field-label" htmlFor="f16-category-search">Search</label><input id="f16-category-search" className="field-input" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search categories"/></div><div className="field"><label className="field-label" htmlFor="f16-category-filter">Status</label><select id="f16-category-filter" className="field-input" value={filter} onChange={e => setFilter(e.target.value as typeof filter)}><option value="all">All</option><option value="active">Active</option><option value="inactive">Archived</option></select></div></div>{loading ? <p role="status" className="locations-state">Loading categories…</p> : error ? <div className="locations-state"><p role="alert" className="f16-error">{error}</p><button type="button" className="btn btn-secondary" onClick={() => void refresh()}>Try again</button></div> : items.length === 0 ? <p className="locations-state">No categories exist yet.</p> : visible.length === 0 ? <p className="locations-state">No categories match the current filters.</p> : <div className="locations-table-wrap"><table className="locations-table f16-table"><thead><tr><th scope="col">Name</th><th scope="col">Description</th><th scope="col">Status</th>{manager && <th scope="col">Actions</th>}</tr></thead><tbody>{visible.map(item => <tr key={item.category_id}><td>{item.name}</td><td>{item.description || "—"}</td><td><span className={`f16-status f16-status-${item.status}`}>{item.status === "inactive" ? "Archived" : "Active"}</span></td>{manager && <td><div className="f16-row-actions"><button type="button" className="btn btn-secondary" onClick={() => beginEdit(item)} disabled={busy}>Edit</button><button type="button" className="btn btn-secondary" onClick={() => { setConfirmation({ item, action: item.status === "active" ? "archive" : "reactivate" }); setActionError(""); }} disabled={busy}>{item.status === "active" ? "Archive" : "Reactivate"}</button></div></td>}</tr>)}</tbody></table></div>}</section>
    {confirmation && manager && <section className="f16-panel f16-confirm" aria-labelledby="f16-category-confirm-title"><h2 id="f16-category-confirm-title">{confirmation.action === "archive" ? "Archive" : "Reactivate"} {confirmation.item.name}?</h2><p>{confirmation.action === "archive" ? "Existing products keep their category. New assignments to this category will be blocked until reactivation." : "This category will become available for new product assignments again."}</p>{actionError && <p className="f16-message f16-error" role="alert">{actionError}</p>}<div className="f16-row-actions"><button type="button" className="btn btn-secondary" disabled={busy} onClick={() => { setConfirmation(null); setActionError(""); }}>Cancel</button><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void changeStatus()}>{busy ? "Updating…" : `Confirm ${confirmation.action}`}</button></div></section>}
  </div></AppLayout>;
}
