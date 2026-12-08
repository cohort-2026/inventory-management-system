
import { useEffect, useState } from "react";

import AppLayout from "../components/AppLayout";
import { Link } from "react-router-dom";
import PageHeader from "../components/PageHeader";
import Card from "../components/Card";
import {
  Bell,
  Palette,
  SlidersHorizontal,
  ShieldCheck,
  UsersRound,
  Wrench,
} from "lucide-react";
import { useAuth } from "../utils/AuthContext";
import InvitationManagement from "../components/InvitationManagement";
import { setAccountStatus } from "../services/invitationsApi";

type SystemRole = "Manager" | "Inventory Staff" | "Viewer";

type ManagedUser = {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  status: string;
  roleId: string;
  roleName: SystemRole;
  homeLocationId: string | null;
  homeLocationName: string | null;
};

type Role = {
  roleId: string;
  name: SystemRole;
};

type LocationOption = {
  location_id: string;
  name: string;
  status: string;
};

type UsersResponse = {
  items: ManagedUser[];
  roles: Role[];
};

type LocationsResponse = {
  items: LocationOption[];
};

type UpdateResponse = {
  user?: ManagedUser;
  error?: string;
};

type ApprovalThresholds = {
  value_threshold: number;
  quantity_threshold: number;
};

type ThresholdResponse = {
  thresholds?: ApprovalThresholds;
  settings?: ApprovalThresholds;
  data?: ApprovalThresholds;
  value_threshold?: number;
  quantity_threshold?: number;
};

const API_BASE =
  import.meta.env.VITE_API_URL ?? "http://localhost:5000";

async function readError(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => ({}));

  if (
    body !== null &&
    typeof body === "object" &&
    "error" in body &&
    typeof body.error === "string"
  ) {
    return body.error;
  }

  if (
    body !== null &&
    typeof body === "object" &&
    "message" in body &&
    typeof body.message === "string"
  ) {
    return body.message;
  }

  return `Request failed (HTTP ${response.status}).`;
}

export default function Settings() {
  const { user: signedInUser } = useAuth();
  const isManager = signedInUser?.roleName === "Manager";

  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [locations, setLocations] = useState<LocationOption[]>([]);

  const [selectedRoles, setSelectedRoles] = useState<
    Record<string, string>
  >({});

  const [selectedLocations, setSelectedLocations] = useState<
    Record<string, string>
  >({});

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");

  const [savingUserId, setSavingUserId] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [successMessage, setSuccessMessage] = useState("");

  // F14 approval threshold settings.
  const [thresholds, setThresholds] = useState<ApprovalThresholds>({
    value_threshold: 500,
    quantity_threshold: 20,
  });

  const [thresholdLoading, setThresholdLoading] = useState(false);
  const [thresholdSaving, setThresholdSaving] = useState(false);
  const [thresholdError, setThresholdError] = useState("");
  const [thresholdSuccess, setThresholdSuccess] = useState("");

  const [valueInput, setValueInput] = useState("500");
  const [quantityInput, setQuantityInput] = useState("20");

  useEffect(() => {
    if (!isManager) return;

    const controller = new AbortController();

    async function loadUsers(): Promise<void> {
      setLoading(true);
      setLoadError("");

      try {
        const [usersResponse, locationsResponse] = await Promise.all([
          fetch(`${API_BASE}/api/admin/users`, {
            credentials: "include",
            cache: "no-store",
            signal: controller.signal,
          }),
          fetch(`${API_BASE}/api/locations`, {
            credentials: "include",
            cache: "no-store",
            signal: controller.signal,
          }),
        ]);

        if (!usersResponse.ok) {
          throw new Error(await readError(usersResponse));
        }

        if (!locationsResponse.ok) {
          throw new Error(await readError(locationsResponse));
        }

        const usersData: UsersResponse = await usersResponse.json();
        const locationsData: LocationsResponse =
          await locationsResponse.json();

        if (
          !Array.isArray(usersData.items) ||
          !Array.isArray(usersData.roles) ||
          !Array.isArray(locationsData.items)
        ) {
          throw new Error("Unexpected user management response.");
        }

        if (!controller.signal.aborted) {
          const activeLocations = locationsData.items.filter(
            (location) =>
              location.status === "active" &&
              typeof location.location_id === "string" &&
              typeof location.name === "string",
          );

          setUsers(usersData.items);
          setRoles(usersData.roles);
          setLocations(activeLocations);

          setSelectedRoles(
            Object.fromEntries(
              usersData.items.map((item) => [item.id, item.roleId]),
            ),
          );

          setSelectedLocations(
            Object.fromEntries(
              usersData.items.map((item) => [
                item.id,
                item.homeLocationId ?? "",
              ]),
            ),
          );
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setLoadError(
            error instanceof Error
              ? error.message
              : "Unable to load user management data.",
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    void loadUsers();

    return () => controller.abort();
  }, [isManager]);

  // Load F14 approval thresholds for Managers.
  useEffect(() => {
    if (!isManager) return;

    const controller = new AbortController();

    async function loadThresholds(): Promise<void> {
      setThresholdLoading(true);
      setThresholdError("");

      try {
        const response = await fetch(
          `${API_BASE}/api/settings/thresholds`,
          {
            method: "GET",
            credentials: "include",
            cache: "no-store",
            signal: controller.signal,
          },
        );

        if (!response.ok) {
          throw new Error(await readError(response));
        }

        const result: ThresholdResponse = await response.json();

        const saved =
          result.thresholds ??
          result.settings ??
          result.data ??
          result;

        const value = Number(saved.value_threshold);
        const quantity = Number(saved.quantity_threshold);

        if (
          !Number.isFinite(value) ||
          !Number.isFinite(quantity)
        ) {
          throw new Error(
            "The server returned invalid approval threshold settings.",
          );
        }

        if (!controller.signal.aborted) {
          setThresholds({
            value_threshold: value,
            quantity_threshold: quantity,
          });

          setValueInput(String(value));
          setQuantityInput(String(quantity));
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setThresholdError(
            error instanceof Error
              ? error.message
              : "Unable to load approval thresholds.",
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setThresholdLoading(false);
        }
      }
    }

    void loadThresholds();

    return () => controller.abort();
  }, [isManager]);

  async function saveThresholds(): Promise<void> {
    if (!isManager || thresholdSaving) return;

    const value = Number(valueInput);
    const quantity = Number(quantityInput);

    if (
      valueInput.trim() === "" ||
      quantityInput.trim() === "" ||
      !Number.isFinite(value) ||
      !Number.isFinite(quantity) ||
      value < 0 ||
      quantity < 0
    ) {
      setThresholdError(
        "Enter valid non-negative numbers for both thresholds.",
      );
      setThresholdSuccess("");
      return;
    }

    setThresholdSaving(true);
    setThresholdError("");
    setThresholdSuccess("");

    try {
      const response = await fetch(
        `${API_BASE}/api/settings/thresholds`,
        {
          method: "PUT",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            value_threshold: value,
            quantity_threshold: quantity,
          }),
        },
      );

      if (!response.ok) {
        throw new Error(await readError(response));
      }

      const result: ThresholdResponse = await response.json();

      const saved =
        result.thresholds ??
        result.settings ??
        result.data ??
        result;

      const savedValue = Number(
        saved.value_threshold ?? value,
      );

      const savedQuantity = Number(
        saved.quantity_threshold ?? quantity,
      );

      setThresholds({
        value_threshold: savedValue,
        quantity_threshold: savedQuantity,
      });

      setValueInput(String(savedValue));
      setQuantityInput(String(savedQuantity));

      setThresholdSuccess(
        "Approval thresholds saved successfully.",
      );
    } catch (error) {
      setThresholdError(
        error instanceof Error
          ? error.message
          : "Unable to save approval thresholds.",
      );
    } finally {
      setThresholdSaving(false);
    }
  }

  async function saveRole(user: ManagedUser): Promise<void> {
    if (!isManager || savingUserId !== null) return;

    const roleId = selectedRoles[user.id];

    if (!roleId || roleId === user.roleId) return;

    setSavingUserId(user.id);
    setSuccessMessage("");

    setRowErrors((current) => ({
      ...current,
      [user.id]: "",
    }));

    try {
      const response = await fetch(
        `${API_BASE}/api/admin/users/${encodeURIComponent(user.id)}/role`,
        {
          method: "PATCH",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ roleId }),
        },
      );

      if (!response.ok) {
        throw new Error(await readError(response));
      }

      const data: UpdateResponse = await response.json();

      if (!data.user) {
        throw new Error(
          "The server did not return the updated user.",
        );
      }

      const updated = data.user;

      setUsers((current) =>
        current.map((item) =>
          item.id === updated.id ? updated : item,
        ),
      );

      setSelectedRoles((current) => ({
        ...current,
        [updated.id]: updated.roleId,
      }));

      setSelectedLocations((current) => ({
        ...current,
        [updated.id]: updated.homeLocationId ?? "",
      }));

      setSuccessMessage(
        `Role updated successfully for ${updated.email}.`,
      );
    } catch (error) {
      setRowErrors((current) => ({
        ...current,
        [user.id]:
          error instanceof Error
            ? error.message
            : "Unable to update role.",
      }));
    } finally {
      setSavingUserId(null);
    }
  }

  async function saveHomeLocation(user: ManagedUser): Promise<void> {
    if (
      !isManager ||
      savingUserId !== null ||
      user.roleName !== "Inventory Staff"
    ) {
      return;
    }

    const homeLocationId = selectedLocations[user.id];

    if (
      !homeLocationId ||
      homeLocationId === user.homeLocationId
    ) {
      return;
    }

    setSavingUserId(user.id);
    setSuccessMessage("");

    setRowErrors((current) => ({
      ...current,
      [user.id]: "",
    }));

    try {
      const response = await fetch(
        `${API_BASE}/api/admin/users/${encodeURIComponent(user.id)}/home-location`,
        {
          method: "PATCH",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ homeLocationId }),
        },
      );

      if (!response.ok) {
        throw new Error(await readError(response));
      }

      const data: UpdateResponse = await response.json();

      if (!data.user) {
        throw new Error(
          "The server did not return the updated user.",
        );
      }

      const updated = data.user;

      setUsers((current) =>
        current.map((item) =>
          item.id === updated.id ? updated : item,
        ),
      );

      setSelectedLocations((current) => ({
        ...current,
        [updated.id]: updated.homeLocationId ?? "",
      }));

      setSuccessMessage(
        `Home warehouse updated successfully for ${updated.email}.`,
      );
    } catch (error) {
      setRowErrors((current) => ({
        ...current,
        [user.id]:
          error instanceof Error
            ? error.message
            : "Unable to update home warehouse.",
      }));
    } finally {
      setSavingUserId(null);
    }
  }

  async function changeAccountStatus(user: ManagedUser): Promise<void> {
    if (!isManager || savingUserId !== null) return;

    const next = user.status === "active" ? "inactive" : "active";

    if (
      next === "inactive" &&
      !window.confirm(
        `Deactivate ${user.email}? Their sessions will be revoked.`,
      )
    ) {
      return;
    }

    setSavingUserId(user.id);
    setSuccessMessage("");
    setRowErrors((current) => ({ ...current, [user.id]: "" }));

    try {
      const result = await setAccountStatus(user.id, next);

      setUsers((current) =>
        current.map((item) =>
          item.id === user.id
            ? { ...item, status: result.user.status }
            : item,
        ),
      );

      setSuccessMessage(
        `${user.email} is now ${result.user.status}.`,
      );
    } catch (reason) {
      setRowErrors((current) => ({
        ...current,
        [user.id]:
          reason instanceof Error
            ? reason.message
            : "Unable to change account status.",
      }));
    } finally {
      setSavingUserId(null);
    }
  }

  return (
    <AppLayout>
      <div className="settings-workspace">
        <PageHeader
          breadcrumb="Workspace / Settings"
          title="Settings"
          subtitle="Account preferences and workspace configuration."
        />

        <section
          className="settings-hero"
          aria-labelledby="settings-hero-title"
        >
          <div className="settings-hero-icon" aria-hidden="true">
            <SlidersHorizontal size={26} strokeWidth={1.8} />
          </div>

          <div className="settings-hero-copy">
            <p className="settings-eyebrow">
              WORKSPACE CONFIGURATION
            </p>
            <h2 id="settings-hero-title">
              Make your workspace your own
            </h2>
            <p>
              Configure workspace options and manage your inventory
              system.
            </p>
          </div>

          <span className="settings-role-tag">
            {signedInUser?.roleName ?? "Account"} access
          </span>
        </section>

        <section
          className="settings-section"
          aria-labelledby="settings-preferences-title"
        >
          <div className="settings-section-heading">
            <div>
              <p className="settings-eyebrow">PLANNED FEATURES</p>
              <h2 id="settings-preferences-title">
                Personal preferences
              </h2>
              <p>
                These settings are mock previews and are not operational.
              </p>
            </div>

            <span className="settings-mock-label">
              Mock · Coming later
            </span>
          </div>

          <div className="settings-preview-grid">
            <article className="settings-preview-card">
              <span className="settings-preview-icon" aria-hidden="true">
                <Palette size={20} />
              </span>
              <span className="settings-preview-tag">
                Not functional
              </span>
              <h3>Appearance</h3>
              <p>
                Choose a light or dark workspace theme and adjust
                display density.
              </p>
              <div
                className="settings-preview-example"
                aria-hidden="true"
              >
                <span className="settings-swatch settings-swatch-blue" />
                <span className="settings-swatch settings-swatch-slate" />
                <span className="settings-preview-caption">
                  Theme options · Preview only
                </span>
              </div>
            </article>

            <article className="settings-preview-card">
              <span className="settings-preview-icon" aria-hidden="true">
                <Bell size={20} />
              </span>
              <span className="settings-preview-tag">
                Not functional
              </span>
              <h3>Notifications</h3>
              <p>
                Configure future low-stock alerts, review reminders
                and email preferences.
              </p>
              <div
                className="settings-preview-example"
                aria-hidden="true"
              >
                <span className="settings-preview-dot" />
                <span className="settings-preview-caption">
                  Stock alerts · Planned
                </span>
              </div>
            </article>

            <article className="settings-preview-card">
              <span className="settings-preview-icon" aria-hidden="true">
                <Wrench size={20} />
              </span>
              <span className="settings-preview-tag">
                Not functional
              </span>
              <h3>Display preferences</h3>
              <p>
                Set future table density, default warehouse views and
                date formatting.
              </p>
              <div
                className="settings-preview-example"
                aria-hidden="true"
              >
                <span className="settings-preview-caption">
                  Compact tables · Planned
                </span>
              </div>
            </article>
          </div>
        </section>

        {isManager && (
          <>
            <section
              className="settings-section"
              aria-labelledby="settings-approval-title"
            >
              <div className="settings-section-heading">
                <div>
                  <p className="settings-eyebrow">
                    F14 · MANAGER CONFIGURATION
                  </p>
                  <h2 id="settings-approval-title">
                    Movement approval thresholds
                  </h2>
                  <p>
                    Configure when stock write-offs and decreasing
                    adjustments require Manager approval.
                  </p>
                </div>

                <span className="settings-live-label">
                  Live configuration
                </span>
              </div>

              <div className="f16-settings-link">
                <div>
                  <strong>Product categories</strong>
                  <p>
                    Manage category names and archive categories without
                    deleting product references.
                  </p>
                </div>
                <Link
                  className="btn btn-secondary"
                  to="/settings/categories"
                >
                  Manage categories
                </Link>
              </div>

              <div className="settings-admin-note">
                <ShieldCheck size={20} aria-hidden="true" />
                <p>
                  A WRITE_OFF or decreasing ADJUSTMENT requires approval
                  when its estimated value reaches the value threshold
                  or its quantity reaches the quantity threshold.
                </p>
              </div>

              <div className="settings-user-management">
                <Card title="Approval rules">
                  <div className="card-body">
                    {thresholdError && (
                      <p className="field-error" role="alert">
                        {thresholdError}
                      </p>
                    )}

                    {thresholdSuccess && (
                      <p
                        role="status"
                        className="settings-success"
                      >
                        {thresholdSuccess}
                      </p>
                    )}

                    {thresholdLoading ? (
                      <p role="status">
                        Loading approval thresholds...
                      </p>
                    ) : (
                      <>
                        <div className="f15-settings-threshold-grid">
                          <div>
                            <label
                              className="field-label"
                              htmlFor="approval-value-threshold"
                            >
                              Estimated value threshold (R)
                            </label>
                            <input
                              id="approval-value-threshold"
                              className="field-input"
                              type="number"
                              min="0"
                              step="0.01"
                              value={valueInput}
                              disabled={thresholdSaving}
                              onChange={(event) => {
                                setValueInput(event.target.value);
                                setThresholdError("");
                                setThresholdSuccess("");
                              }}
                            />
                            <p className="field-hint">
                              Requests at or above this estimated value
                              require approval.
                            </p>
                          </div>

                          <div>
                            <label
                              className="field-label"
                              htmlFor="approval-quantity-threshold"
                            >
                              Quantity threshold
                            </label>
                            <input
                              id="approval-quantity-threshold"
                              className="field-input"
                              type="number"
                              min="0"
                              step="1"
                              value={quantityInput}
                              disabled={thresholdSaving}
                              onChange={(event) => {
                                setQuantityInput(event.target.value);
                                setThresholdError("");
                                setThresholdSuccess("");
                              }}
                            />
                            <p className="field-hint">
                              Requests at or above this quantity require
                              approval.
                            </p>
                          </div>
                        </div>

                        <div className="f15-settings-actions">
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={thresholdSaving}
                            onClick={() => {
                              void saveThresholds();
                            }}
                          >
                            {thresholdSaving
                              ? "Saving..."
                              : "Save Approval Thresholds"}
                          </button>

                          <span className="field-hint">
                            Current saved value:{" "}
                            {thresholds.value_threshold} · Current
                            saved quantity:{" "}
                            {thresholds.quantity_threshold}
                          </span>
                        </div>
                      </>
                    )}
                  </div>
                </Card>
              </div>
            </section>

            <section
              className="settings-section"
              aria-labelledby="settings-admin-title"
            >
              <div className="settings-section-heading">
                <div>
                  <p className="settings-eyebrow">MANAGER ACCESS</p>
                  <h2 id="settings-admin-title">Administration</h2>
                  <p>
                    Manage staff access and warehouse assignments.
                  </p>
                </div>

                <span className="settings-live-label">
                  Live user controls
                </span>
              </div>

              <div className="f16-settings-link">
                <div>
                  <strong>Product categories</strong>
                  <p>
                    Manage category names and archive categories without
                    deleting product references.
                  </p>
                </div>
                <Link
                  className="btn btn-secondary"
                  to="/settings/categories"
                >
                  Manage categories
                </Link>
              </div>

              {/* F17: CSV products and opening-balance imports. */}
              <div className="f16-settings-link">
                <div>
                  <strong>CSV data import</strong>
                  <p>
                    Import products and opening stock balances using CSV
                    templates.
                  </p>
                </div>
                <Link
                  className="btn btn-secondary"
                  to="/settings/import"
                >
                  Import data
                </Link>
              </div>

              <div className="settings-admin-note">
                <UsersRound size={20} aria-hidden="true" />
                <p>
                  Role and home warehouse updates below are live and
                  save to the server.
                </p>
              </div>

              <div className="settings-user-management">
                <Card title="User Management">
                  {loading ? (
                    <div className="card-body" role="status">
                      Loading registered users...
                    </div>
                  ) : loadError ? (
                    <div className="card-body">
                      <p className="field-error" role="alert">
                        {loadError}
                      </p>
                    </div>
                  ) : (
                    <div className="card-body">
                      {successMessage && (
                        <p
                          role="status"
                          className="settings-success"
                        >
                          {successMessage}
                        </p>
                      )}

                      <p className="page-subtitle settings-user-count">
                        {users.length} registered user
                        {users.length === 1 ? "" : "s"}
                      </p>

                      {users.length === 0 ? (
                        <p className="table-empty">
                          No registered users found.
                        </p>
                      ) : (
                        <div className="table-wrap">
                          <table className="data-table">
                            <thead>
                              <tr>
                                <th scope="col">User</th>
                                <th scope="col">Status</th>
                                <th scope="col">Current Role</th>
                                <th scope="col">Assign Role</th>
                                <th scope="col">Home Warehouse</th>
                                <th scope="col">Action</th>
                              </tr>
                            </thead>

                            <tbody>
                              {users.map((user) => {
                                const selectedRole =
                                  selectedRoles[user.id] ??
                                  user.roleId;

                                const hasRoleChanges =
                                  selectedRole !== user.roleId;

                                const selectedLocation =
                                  selectedLocations[user.id] ??
                                  user.homeLocationId ??
                                  "";

                                const hasLocationChanges =
                                  selectedLocation !==
                                  (user.homeLocationId ?? "");

                                const saving =
                                  savingUserId === user.id;

                                const isInventoryStaff =
                                  user.roleName === "Inventory Staff";

                                return (
                                  <tr key={user.id}>
                                    <td>
                                      <strong>
                                        {[
                                          user.firstName,
                                          user.lastName,
                                        ]
                                          .filter(Boolean)
                                          .join(" ") || "Unnamed User"}
                                      </strong>

                                      <div className="field-hint">
                                        {user.email}
                                      </div>
                                    </td>

                                    <td>{user.status}</td>

                                    <td>{user.roleName}</td>

                                    <td>
                                      <label
                                        className="field-label"
                                        htmlFor={`role-${user.id}`}
                                      >
                                        <span className="settings-sr-only">
                                          Role for {user.email}
                                        </span>
                                      </label>

                                      <select
                                        id={`role-${user.id}`}
                                        className="field-select"
                                        value={selectedRole}
                                        disabled={savingUserId !== null}
                                        aria-invalid={!!rowErrors[user.id]}
                                        onChange={(event) => {
                                          setSelectedRoles((current) => ({
                                            ...current,
                                            [user.id]: event.target.value,
                                          }));

                                          setSuccessMessage("");

                                          setRowErrors((current) => ({
                                            ...current,
                                            [user.id]: "",
                                          }));
                                        }}
                                      >
                                        {roles.map((role) => (
                                          <option
                                            key={role.roleId}
                                            value={role.roleId}
                                          >
                                            {role.name}
                                          </option>
                                        ))}
                                      </select>
                                    </td>

                                    <td>
                                      {isInventoryStaff ? (
                                        <>
                                          <label
                                            className="field-label"
                                            htmlFor={`location-${user.id}`}
                                          >
                                            <span className="settings-sr-only">
                                              Home warehouse for {user.email}
                                            </span>
                                          </label>

                                          <select
                                            id={`location-${user.id}`}
                                            className="field-select"
                                            value={selectedLocation}
                                            disabled={
                                              savingUserId !== null
                                            }
                                            aria-invalid={
                                              !!rowErrors[user.id]
                                            }
                                            onChange={(event) => {
                                              setSelectedLocations(
                                                (current) => ({
                                                  ...current,
                                                  [user.id]:
                                                    event.target.value,
                                                }),
                                              );

                                              setSuccessMessage("");

                                              setRowErrors((current) => ({
                                                ...current,
                                                [user.id]: "",
                                              }));
                                            }}
                                          >
                                            <option value="">
                                              Select warehouse
                                            </option>

                                            {locations.map((location) => (
                                              <option
                                                key={location.location_id}
                                                value={location.location_id}
                                              >
                                                {location.name}
                                              </option>
                                            ))}
                                          </select>

                                          {hasLocationChanges && (
                                            <button
                                              type="button"
                                              className="btn btn-primary btn-sm settings-action-gap"
                                              disabled={
                                                savingUserId !== null ||
                                                !selectedLocation
                                              }
                                              onClick={() => {
                                                void saveHomeLocation(user);
                                              }}
                                            >
                                              {saving
                                                ? "Saving..."
                                                : "Save Warehouse"}
                                            </button>
                                          )}
                                        </>
                                      ) : (
                                        <span className="field-hint">
                                          Not applicable
                                        </span>
                                      )}
                                    </td>

                                    <td>
                                      <button
                                        type="button"
                                        className="btn btn-primary btn-sm"
                                        disabled={
                                          !hasRoleChanges ||
                                          savingUserId !== null
                                        }
                                        onClick={() => {
                                          void saveRole(user);
                                        }}
                                      >
                                        {saving ? "Saving..." : "Save Role"}
                                      </button>

                                      <button
                                        type="button"
                                        className={`btn btn-sm settings-action-gap ${
                                          user.status === "active"
                                            ? "btn-danger"
                                            : "btn-secondary"
                                        }`}
                                        disabled={
                                          savingUserId !== null ||
                                          (user.id === signedInUser?.id &&
                                            user.status === "active")
                                        }
                                        onClick={() => {
                                          void changeAccountStatus(user);
                                        }}
                                      >
                                        {saving
                                          ? "Saving…"
                                          : user.status === "active"
                                            ? "Deactivate"
                                            : "Reactivate"}
                                      </button>

                                      {rowErrors[user.id] && (
                                        <p
                                          className="field-error settings-row-error"
                                          role="alert"
                                        >
                                          {rowErrors[user.id]}
                                        </p>
                                      )}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}
                </Card>
              </div>
            </section>

            <InvitationManagement
              roles={roles}
              locations={locations}
            />

            <section
              className="settings-section"
              aria-labelledby="settings-system-title"
            >
              <div className="settings-section-heading">
                <div>
                  <p className="settings-eyebrow">
                    PLANNED · MANAGERS
                  </p>
                  <h2 id="settings-system-title">
                    System configuration
                  </h2>
                  <p>
                    Future administrative configuration tools. Nothing
                    here is active.
                  </p>
                </div>

                <span className="settings-mock-label">
                  Mock · Coming later
                </span>
              </div>

              <article className="settings-preview-card settings-preview-card-wide">
                <span className="settings-preview-icon" aria-hidden="true">
                  <ShieldCheck size={20} />
                </span>
                <span className="settings-preview-tag">
                  Not functional
                </span>
                <h3>Security and audit preferences</h3>
                <p>
                  Future session policies, audit-retention controls and
                  access-review reminders.
                </p>
              </article>
            </section>
          </>
        )}
      </div>
    </AppLayout>
  );
}
