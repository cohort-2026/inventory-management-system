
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

  // Used by the manual Refresh button.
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
          result.error ||
            result.message ||
            "Unable to load approval requests.",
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

  // Initial loading is handled separately from the manual refresh function.
  useEffect(() => {
    let isActive = true;

    async function fetchInitialApprovals() {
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
            result.error ||
              result.message ||
              "Unable to load approval requests.",
          );
        }

        const data = result as ApprovalResponse;
        const requests = data.approvals ?? [];

        if (isActive) {
          setApprovals(
            Array.isArray(requests)
              ? requests.filter(
                  (request) => request.status === "PENDING",
                )
              : [],
          );

          setError("");
        }
      } catch (err) {
        if (isActive) {
          setError(
            err instanceof Error
              ? err.message
              : "An unexpected error occurred while loading approvals.",
          );
        }
      } finally {
        if (isActive) {
          setLoading(false);
        }
      }
    }

    void fetchInitialApprovals();

    return () => {
      isActive = false;
    };
  }, []);

  function handleRefresh() {
    setLoading(true);
    setError("");
    setSuccessMessage("");
    void loadApprovals();
  }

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
          body: JSON.stringify({ comment }),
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
        current.filter(
          (request) => request.request_id !== requestId,
        ),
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

  function formatCurrency(
    value: string | number | null | undefined,
  ) {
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
    if (!direction) {
      return "Not applicable";
    }

    return direction.replaceAll("_", " ").toLowerCase();
  }

  if (user?.roleName !== "Manager") {
    return (
      <AppLayout>
        <PageHeader title="Manager Approvals" />

        <main className="approvals-page">
          <div
            className="approvals-alert approvals-alert--error"
            role="alert"
          >
            You do not have permission to access Manager approvals.
          </div>
        </main>
      </AppLayout>
    );
  }

  return (
    <AppLayout>
      <PageHeader title="Manager Approvals" />

      <main className="approvals-page">
        <section className="approvals-panel">
          <header className="approvals-header">
            <div className="approvals-header__content">
              <span className="approvals-eyebrow">
                MANAGEMENT WORKSPACE
              </span>

              <h2>Pending movement requests</h2>

              <p>
                Review large write-offs and stock adjustments before they
                are posted.
              </p>
            </div>

            <button
              type="button"
              className="btn btn-secondary approvals-refresh-button"
              onClick={handleRefresh}
              disabled={loading}
            >
              <span
                className={
                  loading
                    ? "approvals-refresh-icon is-spinning"
                    : "approvals-refresh-icon"
                }
              >
                ↻
              </span>

              {loading ? "Refreshing..." : "Refresh requests"}
            </button>
          </header>

          <div className="approvals-summary">
            <div className="approvals-summary__icon">!</div>

            <div>
              <strong>
                {approvals.length} pending request
                {approvals.length === 1 ? "" : "s"}
              </strong>

              <span>Awaiting your review and decision</span>
            </div>
          </div>

          {error && (
            <div
              className="approvals-alert approvals-alert--error"
              role="alert"
            >
              <strong>Something went wrong</strong>
              <span>{error}</span>
            </div>
          )}

          {successMessage && (
            <div
              className="approvals-alert approvals-alert--success"
              role="status"
            >
              <strong>Decision recorded</strong>
              <span>{successMessage}</span>
            </div>
          )}

          {loading ? (
            <div className="approvals-state">
              <div className="approvals-loader" />
              <h3>Loading approval requests</h3>
              <p>
                Please wait while we retrieve pending requests.
              </p>
            </div>
          ) : approvals.length === 0 ? (
            <div className="approvals-state approvals-state--empty">
              <div className="approvals-empty-icon">✓</div>

              <h3>All caught up!</h3>

              <p>
                There are currently no movement requests waiting for
                review.
              </p>

              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleRefresh}
              >
                Check again
              </button>
            </div>
          ) : (
            <div className="approvals-list">
              {approvals.map((request) => {
                const isBusy =
                  busyRequestId === request.request_id;

                const comment =
                  comments[request.request_id] ?? "";

                return (
                  <article
                    className="approvals-request"
                    key={request.request_id}
                  >
                    <div className="approvals-request__header">
                      <div className="approvals-request__title">
                        <span className="approvals-request__type">
                          {request.movement_type === "WRITE_OFF"
                            ? "Write-off request"
                            : "Stock adjustment"}
                        </span>

                        <h3>
                          {request.product_name || request.product_id}
                        </h3>

                        {request.product_sku && (
                          <span className="approvals-product-sku">
                            SKU: {request.product_sku}
                          </span>
                        )}
                      </div>

                      <span className="approvals-status">
                        <span className="approvals-status__dot" />
                        Pending
                      </span>
                    </div>

                    <div className="approvals-details">
                      <div className="approvals-detail">
                        <span className="approvals-detail__label">
                          Location
                        </span>
                        <strong>
                          {request.location_name || request.location_id}
                        </strong>
                      </div>

                      <div className="approvals-detail">
                        <span className="approvals-detail__label">
                          Quantity
                        </span>
                        <strong>{request.quantity}</strong>
                      </div>

                      {request.movement_type === "ADJUSTMENT" && (
                        <div className="approvals-detail">
                          <span className="approvals-detail__label">
                            Adjustment direction
                          </span>
                          <strong>
                            {formatDirection(request.direction)}
                          </strong>
                        </div>
                      )}

                      <div className="approvals-detail approvals-detail--highlight">
                        <span className="approvals-detail__label">
                          Estimated value
                        </span>
                        <strong>
                          {request.cost_estimate_unavailable
                            ? "Cost estimate unavailable"
                            : formatCurrency(request.estimated_value)}
                        </strong>
                      </div>

                      <div className="approvals-detail">
                        <span className="approvals-detail__label">
                          Estimated unit cost
                        </span>
                        <strong>
                          {formatCurrency(request.estimated_unit_cost)}
                        </strong>
                      </div>

                      <div className="approvals-detail">
                        <span className="approvals-detail__label">
                          Requested by
                        </span>
                        <strong>
                          {request.requester_name ||
                            request.requested_by}
                        </strong>
                      </div>

                      <div className="approvals-detail">
                        <span className="approvals-detail__label">
                          Reason
                        </span>
                        <strong>
                          {request.reason_label || "Not provided"}
                        </strong>
                      </div>

                      <div className="approvals-detail">
                        <span className="approvals-detail__label">
                          Reference
                        </span>
                        <strong>{request.reference_no || "—"}</strong>
                      </div>

                      <div className="approvals-detail">
                        <span className="approvals-detail__label">
                          Submitted
                        </span>
                        <strong>{formatDate(request.created_at)}</strong>
                      </div>
                    </div>

                    {request.notes && (
                      <div className="approvals-notes">
                        <span className="approvals-detail__label">
                          Requester notes
                        </span>
                        <p>{request.notes}</p>
                      </div>
                    )}

                    <div className="approvals-review">
                      <div className="approvals-review__heading">
                        <div>
                          <h4>Review this request</h4>
                          <p>
                            Add a comment explaining your approval or
                            rejection.
                          </p>
                        </div>

                        <span className="approvals-required">
                          Required
                        </span>
                      </div>

                      <label
                        className="approvals-review__label"
                        htmlFor={`review-${request.request_id}`}
                      >
                        Review comment
                      </label>

                      <textarea
                        id={`review-${request.request_id}`}
                        className="field-input approvals-comment"
                        rows={3}
                        value={comment}
                        onChange={(event) =>
                          setComments((current) => ({
                            ...current,
                            [request.request_id]: event.target.value,
                          }))
                        }
                        placeholder="Enter the reason for your decision..."
                        disabled={isBusy}
                      />

                      <div className="approvals-actions">
                        <button
                          type="button"
                          className="btn approvals-approve-button"
                          disabled={isBusy || !comment.trim()}
                          onClick={() =>
                            void handleDecision(
                              request.request_id,
                              "approve",
                            )
                          }
                        >
                          {isBusy
                            ? "Processing..."
                            : "Approve and Post"}
                        </button>

                        <button
                          type="button"
                          className="btn approvals-reject-button"
                          disabled={isBusy || !comment.trim()}
                          onClick={() =>
                            void handleDecision(
                              request.request_id,
                              "reject",
                            )
                          }
                        >
                          Reject request
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </main>
    </AppLayout>
  );
}
