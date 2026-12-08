
import { useState } from "react";
import AppLayout from "../components/AppLayout";
import PageHeader from "../components/PageHeader";
import Card from "../components/Card";

const API_BASE =
  import.meta.env.VITE_API_URL ?? "http://localhost:5000";

type ImportType = "PRODUCTS" | "OPENING_BALANCES";

type ImportJob = {
  job_id: string;
  import_type: ImportType;
  status: string;
  original_filename: string;
  total_rows: number;
  valid_rows: number;
  invalid_rows: number;
  warning_count: number;
  committed_at?: string | null;
};

type ImportIssue = {
  row_number: number;
  severity: "ERROR" | "WARNING";
  column_name?: string | null;
  message: string;
};

type PreviewRow = {
  row_number: number;
  row_data: Record<string, string>;
  is_valid: boolean;
};

type ImportResponse = {
  job?: ImportJob;
  errors?: ImportIssue[];
  issues?: ImportIssue[];
  rows?: PreviewRow[];
  [key: string]: unknown;
};

type FieldDefinition = {
  name: string;
  required: boolean;
};

const PRODUCT_FIELDS: FieldDefinition[] = [
  { name: "sku", required: true },
  { name: "name", required: true },
  { name: "category", required: true },
  { name: "unit_of_measure", required: true },
  { name: "reorder_level", required: false },
  { name: "description", required: false },
  { name: "status", required: false },
];

const OPENING_BALANCE_FIELDS: FieldDefinition[] = [
  { name: "sku", required: true },
  { name: "location_code", required: true },
  { name: "quantity", required: true },
];

function getFields(type: ImportType): FieldDefinition[] {
  return type === "PRODUCTS"
    ? PRODUCT_FIELDS
    : OPENING_BALANCE_FIELDS;
}

function parseCsvHeaders(content: string): string[] {
  const input = content.replace(/^\uFEFF/, "");
  const headers: string[] = [];

  let field = "";
  let quoted = false;

  for (let i = 0; i < input.length; i += 1) {
    const char = input[i];

    if (quoted) {
      if (char === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }

      continue;
    }

    if (char === '"' && field.length === 0) {
      quoted = true;
    } else if (char === ",") {
      headers.push(field.trim().toLowerCase());
      field = "";
    } else if (char === "\n" || char === "\r") {
      headers.push(field.trim().toLowerCase());
      return headers;
    } else {
      field += char;
    }
  }

  if (quoted) {
    throw new Error("CSV contains an unclosed quoted heading.");
  }

  headers.push(field.trim().toLowerCase());
  return headers;
}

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

function getJob(data: ImportResponse): ImportJob | null {
  const candidate = data.job ?? data;

  if (
    typeof candidate !== "object" ||
    candidate === null ||
    !("job_id" in candidate) ||
    typeof candidate.job_id !== "string"
  ) {
    return null;
  }

  return candidate as ImportJob;
}

export default function ImportData() {
  const [importType, setImportType] =
    useState<ImportType>("PRODUCTS");
  const [file, setFile] = useState<File | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [job, setJob] = useState<ImportJob | null>(null);
  const [issues, setIssues] = useState<ImportIssue[]>([]);
  const [previewRows, setPreviewRows] = useState<PreviewRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const fields = getFields(importType);

  function resetPreview(): void {
    setJob(null);
    setIssues([]);
    setPreviewRows([]);
    setError("");
    setSuccess("");
  }

  function changeImportType(type: ImportType): void {
    setImportType(type);
    setFile(null);
    setHeaders([]);
    setMapping({});
    resetPreview();
  }

  async function handleFileChange(
    selectedFile: File | null,
  ): Promise<void> {
    setFile(selectedFile);
    setHeaders([]);
    setMapping({});
    resetPreview();

    if (!selectedFile) return;

    try {
      if (!selectedFile.name.toLowerCase().endsWith(".csv")) {
        throw new Error("Please select a CSV file.");
      }

      const content = await selectedFile.text();

      if (!content.trim()) {
        throw new Error("The selected CSV file is empty.");
      }

      const detectedHeaders = parseCsvHeaders(content);

      if (
        detectedHeaders.some((header) => !header) ||
        new Set(detectedHeaders).size !== detectedHeaders.length
      ) {
        throw new Error(
          "The CSV contains empty or duplicate column headings.",
        );
      }

      setHeaders(detectedHeaders);

      const initialMapping: Record<string, string> = {};

      for (const field of getFields(importType)) {
        initialMapping[field.name] = detectedHeaders.includes(
          field.name,
        )
          ? field.name
          : "";
      }

      setMapping(initialMapping);
    } catch (reason) {
      setFile(null);
      setError(
        reason instanceof Error
          ? reason.message
          : "Unable to read the CSV file.",
      );
    }
  }

  async function downloadTemplate(): Promise<void> {
    setError("");
    setSuccess("");

    try {
      const response = await fetch(
        `${API_BASE}/api/imports/templates/${importType}`,
        {
          credentials: "include",
          cache: "no-store",
        },
      );

      if (!response.ok) {
        throw new Error(await readError(response));
      }

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");

      anchor.href = url;
      anchor.download =
        importType === "PRODUCTS"
          ? "products-import-template.csv"
          : "opening-balances-import-template.csv";

      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Unable to download the template.",
      );
    }
  }

  async function loadJob(jobId: string): Promise<void> {
    const response = await fetch(
      `${API_BASE}/api/imports/${encodeURIComponent(jobId)}`,
      {
        credentials: "include",
        cache: "no-store",
      },
    );

    if (!response.ok) {
      throw new Error(await readError(response));
    }

    const data = (await response.json()) as ImportResponse;
    const loadedJob = getJob(data);

    if (!loadedJob) {
      throw new Error("The server returned an invalid import job.");
    }

    setJob(loadedJob);
    setIssues(
      Array.isArray(data.errors)
        ? data.errors
        : Array.isArray(data.issues)
          ? data.issues
          : [],
    );
    setPreviewRows(
      Array.isArray(data.rows) ? data.rows : [],
    );
  }

  async function validateImport(): Promise<void> {
    if (!file || loading) return;

    const missingMappings = fields
      .filter(
        (field) =>
          field.required && !mapping[field.name],
      )
      .map((field) => field.name);

    if (missingMappings.length > 0) {
      setError(
        `Map all required fields: ${missingMappings.join(", ")}.`,
      );
      return;
    }

    const selectedSources = fields
      .map((field) => mapping[field.name])
      .filter(Boolean);

    if (new Set(selectedSources).size !== selectedSources.length) {
      setError("Each field must use a different CSV column.");
      return;
    }

    setLoading(true);
    resetPreview();

    try {
      const csv = await file.text();

      const response = await fetch(`${API_BASE}/api/imports`, {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          import_type: importType,
          filename: file.name,
          csv,
          column_mapping: Object.fromEntries(
            fields
              .filter((field) => mapping[field.name])
              .map((field) => [
                field.name,
                mapping[field.name],
              ]),
          ),
        }),
      });

      if (!response.ok) {
        throw new Error(await readError(response));
      }

      const data = (await response.json()) as ImportResponse;
      const createdJob = getJob(data);

      if (!createdJob) {
        throw new Error(
          "The server did not return an import job ID.",
        );
      }

      await loadJob(createdJob.job_id);
      setSuccess(
        "CSV uploaded and validated. Review the results below.",
      );
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Unable to validate this CSV file.",
      );
    } finally {
      setLoading(false);
    }
  }

  async function commitImport(): Promise<void> {
    if (!job || committing || job.invalid_rows > 0) return;

    const confirmed = window.confirm(
      "Commit this import? This will update product records or stock balances.",
    );

    if (!confirmed) return;

    setCommitting(true);
    setError("");
    setSuccess("");

    try {
      const response = await fetch(
        `${API_BASE}/api/imports/${encodeURIComponent(job.job_id)}/commit`,
        {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
          },
        },
      );

      if (!response.ok) {
        throw new Error(await readError(response));
      }

      await loadJob(job.job_id);
      setSuccess("Import committed successfully.");
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Unable to commit the import.",
      );
    } finally {
      setCommitting(false);
    }
  }

  return (
    <AppLayout>
      <div className="settings-workspace">
        <PageHeader
          breadcrumb="Workspace / Settings / Import"
          title="CSV Import"
          subtitle="Import products and opening stock balances into your inventory system."
        />

        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}

        {success && (
          <p className="settings-success" role="status">
            {success}
          </p>
        )}

        <Card title="1. Choose import type">
          <div className="card-body">
            <label className="field-label" htmlFor="import-type">
              Import type
            </label>

            <select
              id="import-type"
              className="field-select"
              value={importType}
              disabled={loading || committing}
              onChange={(event) =>
                changeImportType(
                  event.target.value as ImportType,
                )
              }
            >
              <option value="PRODUCTS">Products</option>
              <option value="OPENING_BALANCES">
                Opening balances
              </option>
            </select>

            <p className="field-hint">
              {importType === "PRODUCTS"
                ? "Create new products or update existing products using their SKU."
                : "Import starting stock quantities for products at their respective locations."}
            </p>

            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void downloadTemplate()}
              disabled={loading || committing}
            >
              Download CSV template
            </button>
          </div>
        </Card>

        <Card title="2. Select CSV file">
          <div className="card-body">
            <label className="field-label" htmlFor="import-file">
              CSV file
            </label>

            <input
              id="import-file"
              className="field-input"
              type="file"
              accept=".csv,text/csv"
              disabled={loading || committing}
              onChange={(event) =>
                void handleFileChange(
                  event.target.files?.[0] ?? null,
                )
              }
            />

            {file && (
              <p className="field-hint">
                Selected: {file.name} (
                {(file.size / 1024).toFixed(1)} KB)
              </p>
            )}
          </div>
        </Card>

        {file && headers.length > 0 && (
          <Card title="3. Map CSV columns">
            <div className="card-body">
              <p className="field-hint">
                Match each inventory field to the corresponding
                heading in your CSV file. Required fields must be
                mapped before uploading.
              </p>

              {fields.map((field) => (
                <div
                  className="form-group"
                  key={field.name}
                >
                  <label
                    className="field-label"
                    htmlFor={`mapping-${field.name}`}
                  >
                    {field.name.replaceAll("_", " ")}
                    {field.required ? " *" : " (optional)"}
                  </label>

                  <select
                    id={`mapping-${field.name}`}
                    className="field-select"
                    value={mapping[field.name] ?? ""}
                    disabled={loading || committing}
                    onChange={(event) =>
                      setMapping((current) => ({
                        ...current,
                        [field.name]: event.target.value,
                      }))
                    }
                  >
                    <option value="">
                      {field.required
                        ? "Select CSV column"
                        : "Do not import this field"}
                    </option>

                    {headers.map((header) => (
                      <option value={header} key={header}>
                        {header}
                      </option>
                    ))}
                  </select>
                </div>
              ))}

              <button
                type="button"
                className="btn btn-primary"
                disabled={loading || committing}
                onClick={() => void validateImport()}
              >
                {loading
                  ? "Uploading and validating..."
                  : "Upload and validate"}
              </button>
            </div>
          </Card>
        )}

        {job && (
          <Card title="4. Validation results">
            <div className="card-body">
              <p>
                <strong>File:</strong> {job.original_filename}
              </p>
              <p>
                <strong>Status:</strong> {job.status}
              </p>

              <div className="settings-preview-grid">
                <article className="settings-preview-card">
                  <h3>{job.total_rows}</h3>
                  <p>Total rows</p>
                </article>

                <article className="settings-preview-card">
                  <h3>{job.valid_rows}</h3>
                  <p>Valid rows</p>
                </article>

                <article className="settings-preview-card">
                  <h3>{job.invalid_rows}</h3>
                  <p>Invalid rows</p>
                </article>

                <article className="settings-preview-card">
                  <h3>{job.warning_count}</h3>
                  <p>Warnings</p>
                </article>
              </div>

              {previewRows.length > 0 && (
                <>
                  <h3>Imported row preview</h3>
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Row</th>
                          {Object.keys(
                            previewRows[0].row_data,
                          ).map((header) => (
                            <th key={header}>{header}</th>
                          ))}
                          <th>Validation</th>
                        </tr>
                      </thead>
                      <tbody>
                        {previewRows.map((row) => (
                          <tr key={row.row_number}>
                            <td>{row.row_number}</td>
                            {Object.keys(row.row_data).map(
                              (header) => (
                                <td key={header}>
                                  {row.row_data[header]}
                                </td>
                              ),
                            )}
                            <td>
                              {row.is_valid
                                ? "Valid"
                                : "Invalid"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {job.total_rows > previewRows.length && (
                    <p className="field-hint">
                      Showing the first {previewRows.length} rows
                      of {job.total_rows}.
                    </p>
                  )}
                </>
              )}

              <h3>Validation issues</h3>

              {issues.length > 0 ? (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Row</th>
                        <th>Severity</th>
                        <th>Column</th>
                        <th>Message</th>
                      </tr>
                    </thead>
                    <tbody>
                      {issues.map((issue, index) => (
                        <tr key={`${issue.row_number}-${index}`}>
                          <td>{issue.row_number}</td>
                          <td>{issue.severity}</td>
                          <td>{issue.column_name || "—"}</td>
                          <td>{issue.message}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p>No validation errors or warnings were returned.</p>
              )}

              {job.status === "COMMITTED" ? (
                <p className="settings-success">
                  This import has already been committed.
                </p>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={
                    committing ||
                    loading ||
                    job.invalid_rows > 0 ||
                    job.total_rows === 0
                  }
                  onClick={() => void commitImport()}
                >
                  {committing
                    ? "Committing..."
                    : "Commit import"}
                </button>
              )}

              {job.invalid_rows > 0 && (
                <p className="field-error">
                  Fix the invalid rows and upload the corrected CSV
                  before committing.
                </p>
              )}
            </div>
          </Card>
        )}
      </div>
    </AppLayout>
  );
}
