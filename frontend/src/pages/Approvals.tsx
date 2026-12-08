
import { useCallback, useEffect, useState } from "react";
import AppLayout from "../components/AppLayout";
import PageHeader from "../components/PageHeader";
import { useAuth } from "../utils/AuthContext";

const API_BASE_URL = `${
  import.meta.env.VITE_API_URL ?? "http://localhost:5000"
}/api`;

interface ApprovalRequest {
  request_id: string;
  product_id: string;
  product_name?: string;
  product_sku?: string;
  location_id: string;
  location_name?: string;
  requested_by: string;
  requester_name?: string;
  movement_type: "WRITE_OFF" | "ADJUSTMENT";
  quantity: string | number;
  direction?: string | null;
  reason_label?: string | null;
  reference_no?: string | null;
  notes?: string | null;
  estimated_unit_cost?: string | number | null;
  estimated_value?: string | number | null;
  cost_estimate_unavailable?: boolean;
  status: string;
  created_at: string;
}

interface ApprovalResponse {
  approvals?: ApprovalRequest[];
}

type Decision = "approve" | "reject";

export default function Approvals() {
  const { user } = useAuth();

  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [comments, setComments] = useState<Record<string, string>>({});
  const [busyRequestId, setBusyRequestId] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState("");

  const loadApprovals = useCallback(async () => {
    try {
      const response = await fetch(
        `${API_BASE_URL}/approvals?status=PENDING`,
        {
          method: "GET",
          credentials: "include",
          cache: "no-store",
        },
      );

      const result = await response.json();

      if (!response.ok) {
        throw new Error(
          result.error || result.message || "Unable to load approval requests.",
        );
      }

      const data = result as ApprovalResponse;
      const requests = data.approvals ?? [];

      setApprovals(
        Array.isArray(requests)
          ? requests.filter((request) => request.status === "PENDING")
          : [],
      );

      setError("");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "An unexpected error occurred while loading approvals.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    const fetchApprovals = async () => {
      try {
        const response = await fetch(
          `${API_BASE_URL}/approvals?status=PENDING`,
          {
            method: "GET",
            credentials: "include",
            cache: "no-store",
          },
        );

        const result = await response.json();

        if (!response.ok) {
          throw new Error(
            result.error || result.message || "Unable to load approval requests.",
          );
        }

        const data = result as ApprovalResponse;
        const requests = data.approvals ?? [];

        if (!cancelled) {
          setApprovals(
            Array.isArray(requests)
              ? requests.filter((request) => request.status === "PENDING")
              : [],
          );
          setError("");
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : "An unexpected error occurred while loading approvals.",
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void fetchApprovals();

    return () => {
      cancelled = true;
    };
  }, []);

  async function handleDecision(
    requestId: string,
    decision: Decision,
  ) {
    const comment = comments[requestId]?.trim() ?? "";

    if (!comment) {
      setError("A review comment is required before making a decision.");
      return;
    }

    setBusyRequestId(requestId);
    setError("");
    setSuccessMessage("");

    try {
      const response = await fetch(
        `${API_BASE_URL}/approvals/${requestId}/${decision}`,
        {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            comment,
          }),
        },
      );

      const result = await response.json();

      if (!response.ok) {
        throw new Error(
          result.error ||
            result.message ||
            `Unable to ${decision} this request.`,
        );
      }

      setApprovals((current) =>
        current.filter((request) => request.request_id !== requestId),
      );

      setComments((current) => {
        const updated = { ...current };
        delete updated[requestId];
        return updated;
      });

      window.dispatchEvent(new Event("approvals-updated"));

      setSuccessMessage(
        decision === "approve"
          ? "The movement request was approved and posted successfully."
          : "The movement request was rejected.",
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : `Unable to ${decision} this request.`,
      );
    } finally {
      setBusyRequestId(null);
    }
  }

  function formatCurrency(value: string | number | null | undefined) {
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

  function formatDate(value: string) {
    const date = new Date(value);

    if (Number.isNaN(date.getTime())) {
      return "Unknown date";
    }

    return date.toLocaleString("en-ZA");
  }

  function formatDirection(direction?: string | null) {
    if (!direction) return "Not applicable";

    return direction.replaceAll("_", " ").toLowerCase();
  }

  if (user?.roleName !== "Manager") {
    return (
      <AppLayout>
        <PageHeader title="Manager Approvals" />
        <div className="card">
          <p>You do not have permission to access Manager approvals.</p>
        </div>
      </AppLayout>
    );
  }

  return (
    <AppLayout>
      <PageHeader title="Manager Approvals" />

      <div className="card">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "12px",
            flexWrap: "wrap",
            marginBottom: "20px",
          }}
        >
          <div>
            <h2 style={{ margin: 0 }}>Pending movement requests</h2>
            <p style={{ color: "#64748b", marginBottom: 0 }}>
              Review large write-offs and stock adjustments before they are
              posted.
            </p>
          </div>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setLoading(true);
              void loadApprovals();
            }}
            disabled={loading}
          >
            Refresh
          </button>
        </div>

        {error && (
          <div
            role="alert"
            style={{
              padding: "12px",
              marginBottom: "16px",
              borderRadius: "6px",
              backgroundColor: "#fee2e2",
              color: "#991b1b",
            }}
          >
            {error}
          </div>
        )}

        {successMessage && (
          <div
            role="status"
            style={{
              padding: "12px",
              marginBottom: "16px",
              borderRadius: "6px",
              backgroundColor: "#dcfce7",
              color: "#166534",
            }}
          >
            {successMessage}
          </div>
        )}

        {loading ? (
          <p>Loading approval requests...</p>
        ) : approvals.length === 0 ? (
          <div style={{ padding: "24px 0", textAlign: "center" }}>
            <h3>No pending approvals</h3>
            <p style={{ color: "#64748b" }}>
              There are currently no movement requests waiting for review.
            </p>
          </div>
        ) : (
          <div style={{ display: "grid", gap: "20px" }}>
            {approvals.map((request) => {
              const isBusy = busyRequestId === request.request_id;

              return (
                <section
                  key={request.request_id}
                  style={{
                    border: "1px solid #e2e8f0",
                    borderRadius: "8px",
                    padding: "18px",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: "10px",
                      marginBottom: "14px",
                    }}
                  >
                    <h3 style={{ margin: 0 }}>
                      {request.movement_type.replace("_", " ")}
                    </h3>

                    <span
                      style={{
                        backgroundColor: "#fef3c7",
                        color: "#92400e",
                        borderRadius: "999px",
                        padding: "5px 10px",
                        fontSize: "12px",
                        fontWeight: 700,
                      }}
                    >
                      PENDING
                    </span>
                  </div>

                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))",
                      gap: "14px",
                      marginBottom: "16px",
                    }}
                  >
                    <div>
                      <strong>Product</strong>
                      <p>
                        {request.product_name || request.product_id}
                        {request.product_sku
                          ? ` (${request.product_sku})`
                          : ""}
                      </p>
                    </div>

                    <div>
                      <strong>Location</strong>
                      <p>{request.location_name || request.location_id}</p>
                    </div>

                    <div>
                      <strong>Quantity</strong>
                      <p>{request.quantity}</p>
                    </div>

                    {request.movement_type === "ADJUSTMENT" && (
                      <div>
                        <strong>Adjustment direction</strong>
                        <p>{formatDirection(request.direction)}</p>
                      </div>
                    )}

                    <div>
                      <strong>Estimated value</strong>
                      <p>
                        {request.cost_estimate_unavailable
                          ? "Cost estimate unavailable"
                          : formatCurrency(request.estimated_value)}
                      </p>
                    </div>

                    <div>
                      <strong>Estimated unit cost</strong>
                      <p>{formatCurrency(request.estimated_unit_cost)}</p>
                    </div>

                    <div>
                      <strong>Requested by</strong>
                      <p>
                        {request.requester_name || request.requested_by}
                      </p>
                    </div>

                    <div>
                      <strong>Reason</strong>
                      <p>{request.reason_label || "Not provided"}</p>
                    </div>

                    <div>
                      <strong>Reference</strong>
                      <p>{request.reference_no || "—"}</p>
                    </div>

                    <div>
                      <strong>Submitted</strong>
                      <p>{formatDate(request.created_at)}</p>
                    </div>
                  </div>

                  {request.notes && (
                    <div style={{ marginBottom: "16px" }}>
                      <strong>Requester notes</strong>
                      <p>{request.notes}</p>
                    </div>
                  )}

                  <div
                    style={{
                      borderTop: "1px solid #e2e8f0",
                      paddingTop: "16px",
                    }}
                  >
                    <label
                      htmlFor={`review-${request.request_id}`}
                      style={{
                        display: "block",
                        fontWeight: 600,
                        marginBottom: "8px",
                      }}
                    >
                      Review comment (required)
                    </label>

                    <textarea
                      id={`review-${request.request_id}`}
                      className="field-input"
                      rows={3}
                      value={comments[request.request_id] ?? ""}
                      onChange={(event) =>
                        setComments((current) => ({
                          ...current,
                          [request.request_id]: event.target.value,
                        }))
                      }
                      placeholder="Enter the reason for your decision..."
                      disabled={isBusy}
                      style={{ width: "100%", resize: "vertical" }}
                    />

                    <div
                      style={{
                        display: "flex",
                        gap: "10px",
                        flexWrap: "wrap",
                        marginTop: "12px",
                      }}
                    >
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={
                          isBusy ||
                          !(comments[request.request_id] ?? "").trim()
                        }
                        onClick={() =>
                          void handleDecision(request.request_id, "approve")
                        }
                      >
                        {isBusy ? "Processing..." : "Approve and Post"}
                      </button>

                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={
                          isBusy ||
                          !(comments[request.request_id] ?? "").trim()
                        }
                        onClick={() =>
                          void handleDecision(request.request_id, "reject")
                        }
                      >
                        Reject
                      </button>
                    </div>
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </div>
    </AppLayout>
  );
}
