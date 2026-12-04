
import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router-dom";
import AppLayout from "../components/AppLayout";
import PageHeader from "../components/PageHeader";
import Card from "../components/Card";
import QtyInput, {
  emptyQtyInputValue,
  type QtyInputValue,
} from "../components/QtyInput";
import SelectField from "../components/SelectField";
import Field from "../components/Field";
import {
  createStockMovement,
  getInventory,
  getProductDetails,
  getLocations,
  getProducts,
  getReasonCodes,
} from "../services/api";
import type {
  InventoryRecord,
  LocationOption,
  ProductOption,
  ReasonCode,
  StockMovementType,
  PendingMovementRequest,
} from "../services/api";

const API_BASE_URL = `${
  import.meta.env.VITE_API_URL ?? "http://localhost:5000"
}/api`;

const MOVEMENT_OPTIONS: {
  value: StockMovementType;
  label: string;
}[] = [
  { value: "RECEIPT", label: "Receipt" },
  { value: "SALE", label: "Sale" },
  { value: "CUSTOMER_RETURN", label: "Customer Return" },
  { value: "WRITE_OFF", label: "Write-off" },
  { value: "ADJUSTMENT", label: "Adjustment" },
];

interface MyApprovalRequest {
  request_id: string;
  product_id: string;
  product_name: string;
  product_sku?: string;
  location_id: string;
  location_name: string;
  movement_type: string;
  quantity: string | number;
  direction?: string | null;
  estimated_unit_cost?: string | number | null;
  estimated_value?: string | number | null;
  cost_estimate_unavailable?: boolean;
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
  review_comment?: string | null;
  created_at: string;
  reviewed_at?: string | null;
}

interface MyApprovalResponse {
  requests?: MyApprovalRequest[];
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "An unexpected error occurred.";
}

function formatCurrency(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") {
    return "Unavailable";
  }

  const amount = Number(value);

  if (!Number.isFinite(amount)) {
    return "Unavailable";
  }

  return new Intl.NumberFormat("en-ZA", {
    style: "currency",
    currency: "ZAR",
  }).format(amount);
}

function formatDate(value: string | null | undefined): string {
  if (!value) return "Not available";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "Unknown date";
  }

  return date.toLocaleString("en-ZA");
}

function getStatusColor(status: string): {
  background: string;
  color: string;
} {
  switch (status) {
    case "APPROVED":
      return { background: "#dcfce7", color: "#166534" };
    case "REJECTED":
      return { background: "#fee2e2", color: "#991b1b" };
    case "CANCELLED":
      return { background: "#e2e8f0", color: "#334155" };
    default:
      return { background: "#fef3c7", color: "#92400e" };
  }
}

export default function AdjustStock() {
  const [products, setProducts] = useState<ProductOption[]>([]);
  const [locations, setLocations] = useState<LocationOption[]>([]);
  const [inventory, setInventory] = useState<InventoryRecord[]>([]);
  const [reasonCodes, setReasonCodes] = useState<ReasonCode[]>([]);
  const [reasonCodesType, setReasonCodesType] =
    useState<StockMovementType | null>(null);

  const [movementType, setMovementType] =
    useState<StockMovementType>("ADJUSTMENT");

  const [productId, setProductId] = useState("");
  const [locationId, setLocationId] = useState("");
  const [reasonCodeId, setReasonCodeId] = useState("");
  const [qtyInput, setQtyInput] = useState<QtyInputValue>({
    ...emptyQtyInputValue(),
    packQuantity: "1",
    baseQuantity: "1",
  });
  const [unitOfMeasure, setUnitOfMeasure] = useState("base units");
  const [direction, setDirection] =
    useState<"increase" | "decrease">("increase");

  const [referenceNo, setReferenceNo] = useState("");
  const [notes, setNotes] = useState("");

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [pendingRequest, setPendingRequest] =
    useState<PendingMovementRequest | null>(null);

  const [myRequests, setMyRequests] = useState<MyApprovalRequest[]>([]);
  const [requestsLoading, setRequestsLoading] = useState(true);
  const [requestsError, setRequestsError] = useState("");
  const [requestsMessage, setRequestsMessage] = useState("");
  const [cancellingRequestId, setCancellingRequestId] =
    useState<string | null>(null);

  const loadingReasons = reasonCodesType !== movementType;

  const loadMyRequests = useCallback(async () => {
    try {
      const response = await fetch(`${API_BASE_URL}/approvals/mine`, {
        method: "GET",
        credentials: "include",
        cache: "no-store",
      });

      const result = await response.json();

      if (!response.ok) {
        throw new Error(
          result.error ||
            result.message ||
            "Unable to load your movement requests.",
        );
      }

      const data = result as MyApprovalResponse;

      setMyRequests(Array.isArray(data.requests) ? data.requests : []);
      setRequestsError("");
    } catch (requestError) {
      setRequestsError(getErrorMessage(requestError));
    } finally {
      setRequestsLoading(false);
    }
  }, []);

  const handleCancelRequest = async (requestId: string) => {
    setRequestsError("");
    setRequestsMessage("");
    setCancellingRequestId(requestId);

    try {
      const response = await fetch(
        `${API_BASE_URL}/approvals/${encodeURIComponent(requestId)}/cancel`,
        {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({}),
        },
      );

      const result = await response.json();

      if (!response.ok) {
        throw new Error(
          result.error ||
            result.message ||
            "Unable to cancel this request.",
        );
      }

      setRequestsMessage(
        "Your movement request was cancelled successfully.",
      );

      await loadMyRequests();
    } catch (cancelError) {
      setRequestsError(getErrorMessage(cancelError));
    } finally {
      setCancellingRequestId(null);
    }
  };

  // Load products, locations and existing inventory.
  useEffect(() => {
    let active = true;

    Promise.all([
      getProducts(),
      getLocations(),
      getInventory(),
    ])
      .then(([loadedProducts, loadedLocations, loadedInventory]) => {
        if (!active) return;

        setProducts(loadedProducts);
        setLocations(loadedLocations);
        setInventory(loadedInventory);

        setProductId(loadedProducts[0]?.product_id ?? "");
        setLocationId(loadedLocations[0]?.location_id ?? "");
      })
      .catch((loadError: unknown) => {
        if (active) {
          setError(getErrorMessage(loadError));
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, []);

  // Load the current user's approval requests.
  useEffect(() => {
    let active = true;

    const fetchRequests = async () => {
      try {
        const response = await fetch(`${API_BASE_URL}/approvals/mine`, {
          method: "GET",
          credentials: "include",
          cache: "no-store",
        });

        const result = await response.json();

        if (!response.ok) {
          throw new Error(
            result.error ||
              result.message ||
              "Unable to load your movement requests.",
          );
        }

        const data = result as MyApprovalResponse;

        if (active) {
          setMyRequests(
            Array.isArray(data.requests) ? data.requests : [],
          );
          setRequestsError("");
        }
      } catch (requestError) {
        if (active) {
          setRequestsError(getErrorMessage(requestError));
        }
      } finally {
        if (active) {
          setRequestsLoading(false);
        }
      }
    };

    void fetchRequests();

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!productId) return;

    let active = true;

    getProductDetails(productId)
      .then((detail) => {
        if (active) {
          setUnitOfMeasure(detail.product.unit_of_measure);
        }
      })
      .catch(() => {
        if (active) {
          setUnitOfMeasure("base units");
        }
      });

    return () => {
      active = false;
    };
  }, [productId]);

  // Load reason codes for the selected movement type.
  useEffect(() => {
    let active = true;

    getReasonCodes(movementType)
      .then((codes) => {
        if (!active) return;

        setReasonCodes(codes);
        setReasonCodeId(codes[0]?.reason_code_id ?? "");
        setReasonCodesType(movementType);
      })
      .catch((reasonError: unknown) => {
        if (!active) return;

        setReasonCodes([]);
        setReasonCodeId("");
        setReasonCodesType(movementType);
        setError(getErrorMessage(reasonError));
      });

    return () => {
      active = false;
    };
  }, [movementType]);

  const currentQuantity = useMemo(
    () =>
      inventory.find(
        (record) =>
          record.product_id === productId &&
          record.location_id === locationId,
      )?.quantity ?? 0,
    [inventory, locationId, productId],
  );

  const selectedReason = reasonCodes.find(
    (reason) => reason.reason_code_id === reasonCodeId,
  );

  const quantityAmount =
    qtyInput.valid && qtyInput.baseQuantity !== null
      ? Number(qtyInput.baseQuantity)
      : NaN;

  const previewIsSafe =
    Number.isSafeInteger(quantityAmount) &&
    Number.isSafeInteger(currentQuantity);

  const signedChange =
    movementType === "RECEIPT" ||
    movementType === "CUSTOMER_RETURN"
      ? quantityAmount
      : movementType === "ADJUSTMENT"
        ? direction === "increase"
          ? quantityAmount
          : -quantityAmount
        : -quantityAmount;

  const newQuantity = previewIsSafe
    ? currentQuantity + signedChange
    : NaN;

  const hasSelection = Boolean(productId && locationId);

  const requiresReference =
    movementType === "RECEIPT" || movementType === "SALE";

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    setError("");
    setSuccess("");
    setPendingRequest(null);

    if (!hasSelection) {
      setError("Select an active product and location.");
      return;
    }

    if (
      !Number.isFinite(quantityAmount) ||
      quantityAmount <= 0 ||
      !qtyInput.valid ||
      qtyInput.baseQuantity === null ||
      !/^[1-9][0-9]*$/.test(qtyInput.baseQuantity)
    ) {
      setError("Enter a valid positive quantity.");
      return;
    }

    if (
      (movementType === "SALE" ||
        movementType === "WRITE_OFF" ||
        (movementType === "ADJUSTMENT" && direction === "decrease")) &&
      Number.isFinite(newQuantity) &&
      newQuantity < 0
    ) {
      setError("This movement cannot reduce stock below zero.");
      return;
    }

    if (loadingReasons || !reasonCodeId || !selectedReason) {
      setError("Wait for the reason codes to load and select a valid reason.");
      return;
    }

    if (requiresReference && !referenceNo.trim()) {
      setError("A reference number is required for this movement.");
      return;
    }

    if (referenceNo.trim().length > 60) {
      setError("The reference number cannot exceed 60 characters.");
      return;
    }

    if (notes.trim().length > 2000) {
      setError("Notes cannot exceed 2000 characters.");
      return;
    }

    if (selectedReason.requires_note && !notes.trim()) {
      setError("Notes are required for the selected reason.");
      return;
    }

    setSaving(true);

    try {
      const movementInput = {
        product_id: productId,
        location_id: locationId,
        movement_type: movementType,
        pack_id: qtyInput.packId,
        pack_quantity: qtyInput.packQuantity,
        loose_quantity: qtyInput.looseQuantity,
        reason_code_id: reasonCodeId,
        ...(movementType === "ADJUSTMENT" ? { direction } : {}),
        ...(referenceNo.trim()
          ? { reference_no: referenceNo.trim() }
          : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      };

      const result = await createStockMovement(movementInput);

      if (result.kind === "pending") {
        setPendingRequest(result.request);
        setSuccess(
          result.message ??
            "Your movement request has been submitted and is awaiting Manager approval.",
        );

        await loadMyRequests();
      } else {
        setPendingRequest(null);
        setSuccess("Stock movement recorded successfully.");

        setQtyInput({
          ...emptyQtyInputValue(),
          packQuantity: "1",
          baseQuantity: "1",
        });
        setReferenceNo("");
        setNotes("");

        try {
          const updatedInventory = await getInventory();
          setInventory(updatedInventory);
        } catch {
          setSuccess(
            "Stock movement recorded successfully. Reload the page to refresh the displayed stock quantity.",
          );
        }
      }
    } catch (submitError: unknown) {
      setError(getErrorMessage(submitError));
    } finally {
      setSaving(false);
    }
  }

  const pendingCount = myRequests.filter(
    (request) => request.status === "PENDING",
  ).length;

  return (
    <AppLayout>
      <PageHeader title="Record Stock Movement" />

      <div className="form-with-sidebar">
        <form onSubmit={handleSubmit}>
          <SelectField
            label="Movement Type *"
            options={MOVEMENT_OPTIONS}
            value={movementType}
            onChange={(event) =>
              setMovementType(event.target.value as StockMovementType)
            }
            required
            disabled={loading || saving}
          />

          <SelectField
            label="Product *"
            options={products.map((product) => ({
              value: product.product_id,
              label: `${product.name} (${product.sku})`,
            }))}
            value={productId}
            onChange={(event) => {
              setProductId(event.target.value);
              setQtyInput({
                ...emptyQtyInputValue(),
                packQuantity: "1",
                baseQuantity: "1",
              });
            }}
            required
            disabled={loading || products.length === 0 || saving}
          />

          <SelectField
            label="Location *"
            options={locations.map((location) => ({
              value: location.location_id,
              label: location.name,
            }))}
            value={locationId}
            onChange={(event) => setLocationId(event.target.value)}
            required
            disabled={loading || locations.length === 0 || saving}
          />

          <div className="field">
            <span className="field-label">Current Quantity</span>
            <p className="calc-result">{currentQuantity}</p>
          </div>

          {movementType === "ADJUSTMENT" && (
            <SelectField
              label="Adjustment Direction *"
              options={[
                { value: "increase", label: "Increase stock" },
                { value: "decrease", label: "Decrease stock" },
              ]}
              value={direction}
              onChange={(event) =>
                setDirection(event.target.value as "increase" | "decrease")
              }
              required
              disabled={loading || saving}
            />
          )}

          <QtyInput
            key={productId}
            productId={productId}
            unitOfMeasure={unitOfMeasure}
            value={qtyInput}
            onChange={setQtyInput}
            label="Movement quantity *"
            allowZero={false}
            disabled={loading || !hasSelection || saving}
          />

          <div className="field">
            <span className="field-label">New Quantity</span>
            <p
              className="calc-result"
              style={{
                color:
                  Number.isFinite(newQuantity) && newQuantity < 0
                    ? "var(--color-danger)"
                    : "var(--color-success)",
              }}
            >
              {Number.isFinite(newQuantity) ? newQuantity : "—"}
            </p>
          </div>

          <SelectField
            label="Reason *"
            placeholder={
              loadingReasons ? "Loading reasons..." : "Select reason"
            }
            options={reasonCodes.map((reason) => ({
              value: reason.reason_code_id,
              label: reason.label,
            }))}
            value={reasonCodeId}
            onChange={(event) => setReasonCodeId(event.target.value)}
            required
            disabled={
              loading ||
              loadingReasons ||
              reasonCodes.length === 0 ||
              saving
            }
          />

          {requiresReference && (
            <Field
              label="Reference Number *"
              type="text"
              value={referenceNo}
              onChange={(event) => setReferenceNo(event.target.value)}
              maxLength={60}
              required
              disabled={loading || saving}
            />
          )}

          <div className="field">
            <label className="field-label" htmlFor="movement-notes">
              Notes {selectedReason?.requires_note ? "*" : ""}
            </label>
            <textarea
              id="movement-notes"
              className="field-textarea"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              maxLength={2000}
              required={selectedReason?.requires_note ?? false}
              disabled={loading || saving}
            />
            {selectedReason?.requires_note && (
              <p className="field-hint">
                Notes are required for the selected reason.
              </p>
            )}
          </div>

          {loading && (
            <p role="status">Loading products and stock...</p>
          )}

          {!loading && products.length === 0 && (
            <p role="alert">No active products are available.</p>
          )}

          {!loading && locations.length === 0 && (
            <p role="alert">No active locations are available.</p>
          )}

          {!loading && !loadingReasons && reasonCodes.length === 0 && (
            <p role="alert">
              No active reason codes are configured for this movement type.
            </p>
          )}

          {error && (
            <p role="alert" className="field-error">
              {error}
            </p>
          )}

          {success && <p role="status">{success}</p>}

          {pendingRequest && (
            <div className="field-hint" role="status">
              <strong>Manager approval required</strong>

              <p>
                Your{" "}
                {pendingRequest.movement_type
                  .replace("_", " ")
                  .toLowerCase()}{" "}
                request has been submitted. Stock has not been changed yet.
              </p>

              <p>Request reference: {pendingRequest.request_id}</p>
              <p>Quantity requested: {pendingRequest.quantity}</p>

              {pendingRequest.estimated_value !== null ? (
                <p>
                  Estimated value: R
                  {Number(pendingRequest.estimated_value).toFixed(2)}
                </p>
              ) : (
                <p>
                  {pendingRequest.cost_estimate_unavailable
                    ? "A cost estimate was unavailable when the request was submitted."
                    : "Estimated value is unavailable."}
                </p>
              )}

              <p>
                Current status: <strong>{pendingRequest.status}</strong>
              </p>
            </div>
          )}

          <div className="page-actions">
            <Link to="/product_list" className="btn btn-secondary">
              Cancel
            </Link>

            <button
              type="submit"
              className="btn btn-primary"
              disabled={
                loading ||
                loadingReasons ||
                saving ||
                !hasSelection ||
                reasonCodes.length === 0
              }
            >
              {saving ? "Saving..." : "Record Movement"}
            </button>
          </div>
        </form>

        <Card title="Movement Summary">
          <p className="calc-line">
            Movement:{" "}
            {
              MOVEMENT_OPTIONS.find(
                (option) => option.value === movementType,
              )?.label
            }
          </p>

          <p className="calc-line">
            Current quantity: {currentQuantity}
          </p>

          <p className="calc-line">
            Quantity change:{" "}
            {Number.isFinite(signedChange) ? signedChange : "—"}
          </p>

          <p className="calc-result">
            New quantity:{" "}
            {Number.isFinite(newQuantity) ? newQuantity : "—"}
          </p>

          <p className="field-hint">
            The server validates stock availability, product status,
            location status and quantity rules before saving.
          </p>
        </Card>
      </div>

      <div style={{ marginTop: "24px" }}>
        <Card title="My Movement Requests">
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: "12px",
              marginBottom: "16px",
            }}
          >
            <div>
              <p style={{ margin: 0, color: "#64748b" }}>
                Track the decisions on your submitted movement requests.
              </p>
              <p style={{ marginBottom: 0 }}>
                Pending requests: <strong>{pendingCount}</strong>
              </p>
            </div>

            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setRequestsLoading(true);
                setRequestsMessage("");
                void loadMyRequests();
              }}
              disabled={requestsLoading || cancellingRequestId !== null}
            >
              Refresh requests
            </button>
          </div>

          {requestsError && (
            <p role="alert" className="field-error">
              {requestsError}
            </p>
          )}

          {requestsMessage && (
            <p role="status" style={{ color: "#166534" }}>
              {requestsMessage}
            </p>
          )}

          {requestsLoading ? (
            <p>Loading your movement requests...</p>
          ) : myRequests.length === 0 ? (
            <p>
              You have not submitted any movement requests requiring approval.
            </p>
          ) : (
            <div style={{ display: "grid", gap: "14px" }}>
              {myRequests.map((request) => {
                const statusStyle = getStatusColor(request.status);

                return (
                  <section
                    key={request.request_id}
                    style={{
                      border: "1px solid #e2e8f0",
                      borderRadius: "8px",
                      padding: "16px",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: "10px",
                      }}
                    >
                      <strong>
                        {request.movement_type.replace("_", " ")}
                      </strong>

                      <span
                        style={{
                          backgroundColor: statusStyle.background,
                          color: statusStyle.color,
                          borderRadius: "999px",
                          padding: "5px 10px",
                          fontSize: "12px",
                          fontWeight: 700,
                        }}
                      >
                        {request.status}
                      </span>
                    </div>

                    <p>
                      <strong>Product:</strong> {request.product_name}
                      {request.product_sku
                        ? ` (${request.product_sku})`
                        : ""}
                    </p>

                    <p>
                      <strong>Location:</strong> {request.location_name}
                    </p>

                    <p>
                      <strong>Quantity:</strong> {request.quantity}
                      {request.direction
                        ? ` (${request.direction})`
                        : ""}
                    </p>

                    <p>
                      <strong>Estimated value:</strong>{" "}
                      {request.cost_estimate_unavailable
                        ? "Cost estimate unavailable"
                        : formatCurrency(request.estimated_value)}
                    </p>

                    <p>
                      <strong>Submitted:</strong>{" "}
                      {formatDate(request.created_at)}
                    </p>

                    {request.reviewed_at && (
                      <p>
                        <strong>Reviewed:</strong>{" "}
                        {formatDate(request.reviewed_at)}
                      </p>
                    )}

                    {request.review_comment && (
                      <div
                        style={{
                          backgroundColor: "#f8fafc",
                          padding: "10px",
                          borderRadius: "6px",
                          marginTop: "10px",
                        }}
                      >
                        <strong>Manager review comment</strong>
                        <p style={{ marginBottom: 0 }}>
                          {request.review_comment}
                        </p>
                      </div>
                    )}

                    {request.status === "PENDING" && (
                      <>
                        <p
                          style={{
                            color: "#92400e",
                            marginBottom: 0,
                            marginTop: "10px",
                          }}
                        >
                          Your request is awaiting Manager review. Stock has
                          not been changed yet.
                        </p>

                        <button
                          type="button"
                          className="btn btn-secondary"
                          style={{ marginTop: "12px" }}
                          onClick={() =>
                            void handleCancelRequest(request.request_id)
                          }
                          disabled={cancellingRequestId !== null}
                        >
                          {cancellingRequestId === request.request_id
                            ? "Cancelling..."
                            : "Cancel Request"}
                        </button>
                      </>
                    )}

                    {request.status === "APPROVED" && (
                      <p
                        style={{
                          color: "#166534",
                          marginBottom: 0,
                          marginTop: "10px",
                        }}
                      >
                        Your request was approved and the stock movement was
                        posted.
                      </p>
                    )}

                    {request.status === "REJECTED" && (
                      <p
                        style={{
                          color: "#991b1b",
                          marginBottom: 0,
                          marginTop: "10px",
                        }}
                      >
                        Your request was rejected. Stock was not changed.
                      </p>
                    )}

                    {request.status === "CANCELLED" && (
                      <p
                        style={{
                          color: "#334155",
                          marginBottom: 0,
                          marginTop: "10px",
                        }}
                      >
                        This request was cancelled. Stock was not changed.
                      </p>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </Card>
      </div>
    </AppLayout>
  );
}
