
import type { Response } from 'express';
import type { PoolClient } from 'pg';

import { dbPool } from '../db/pool';
import { withTransaction } from '../db/withTransaction';
import { postMovement } from '../services/stockMovementService';
import type { SessionAuthenticatedRequest } from '../middleware/requireSession';
import { parseCsv } from '../utils/csvParser';

type ImportType = 'PRODUCTS' | 'OPENING_BALANCES';
type Severity = 'ERROR' | 'WARNING';

type ValidationIssue = {
  rowNumber: number;
  severity: Severity;
  columnName: string | null;
  message: string;
};

type ValidatedRow = {
  rowNumber: number;
  values: Record<string, string>;
};

type ProductInfo = {
  productId: string;
  unitOfMeasure: string;
};

const MAX_CSV_LENGTH = 2_000_000;
const OPENING_BALANCE_REASON_CODE = 'OPENING_BALANCE_IMPORT';

function sendError(
  res: Response,
  status: number,
  message: string,
): void {
  res.status(status).json({ error: message });
}

function validImportType(value: unknown): value is ImportType {
  return value === 'PRODUCTS' || value === 'OPENING_BALANCES';
}

function getRequiredHeaders(type: ImportType): string[] {
  return type === 'PRODUCTS'
    ? ['sku', 'name', 'category', 'unit_of_measure']
    : ['sku', 'location_code', 'quantity'];
}

function parseNonNegativeNumber(value: string): boolean {
  if (!value.trim()) return false;

  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0;
}

function parsePositiveNumber(value: string): boolean {
  if (!value.trim()) return false;

  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0;
}

function isWholeNumberQuantity(value: string): boolean {
  return /^\d+(?:\.0+)?$/.test(value.trim());
}

async function validateRows(
  client: PoolClient,
  type: ImportType,
  rows: ValidatedRow[],
): Promise<ValidationIssue[]> {
  const issues: ValidationIssue[] = [];

  const productCache = new Map<string, ProductInfo | null>();
  const categoryCache = new Map<string, boolean>();
  const locationCache = new Map<string, string | null>();
  const stockCache = new Map<string, number>();
  const seenKeys = new Set<string>();

  for (const row of rows) {
    const values = row.values;
    const sku = (values.sku ?? '').trim();

    if (!sku) {
      issues.push({
        rowNumber: row.rowNumber,
        severity: 'ERROR',
        columnName: 'sku',
        message: 'SKU is required.',
      });
      continue;
    }

    if (type === 'PRODUCTS') {
      const name = (values.name ?? '').trim();
      const category = (values.category ?? '').trim();
      const unit = (values.unit_of_measure ?? '').trim();
      const reorder = values.reorder_level ?? '0';
      const status = (values.status || 'active').trim().toLowerCase();

      if (!name) {
        issues.push({
          rowNumber: row.rowNumber,
          severity: 'ERROR',
          columnName: 'name',
          message: 'Product name is required.',
        });
      }

      if (!category) {
        issues.push({
          rowNumber: row.rowNumber,
          severity: 'ERROR',
          columnName: 'category',
          message: 'Category is required.',
        });
      } else if (!categoryCache.has(category.toLowerCase())) {
        const result = await client.query(
          `SELECT category_id
           FROM public.categories
           WHERE LOWER(name) = LOWER($1)
             AND status = 'active'
           LIMIT 1`,
          [category],
        );

        categoryCache.set(
          category.toLowerCase(),
          result.rows.length > 0,
        );
      }

      if (
        category &&
        !categoryCache.get(category.toLowerCase())
      ) {
        issues.push({
          rowNumber: row.rowNumber,
          severity: 'ERROR',
          columnName: 'category',
          message: `Active category "${category}" was not found.`,
        });
      }

      if (!unit) {
        issues.push({
          rowNumber: row.rowNumber,
          severity: 'ERROR',
          columnName: 'unit_of_measure',
          message: 'Unit of measure is required.',
        });
      }

      if (!parseNonNegativeNumber(reorder)) {
        issues.push({
          rowNumber: row.rowNumber,
          severity: 'ERROR',
          columnName: 'reorder_level',
          message: 'Reorder level must be a non-negative number.',
        });
      }

      if (!['active', 'archived'].includes(status)) {
        issues.push({
          rowNumber: row.rowNumber,
          severity: 'ERROR',
          columnName: 'status',
          message: 'Status must be active or archived.',
        });
      }

      const duplicateKey = sku.toLowerCase();

      if (seenKeys.has(duplicateKey)) {
        issues.push({
          rowNumber: row.rowNumber,
          severity: 'ERROR',
          columnName: 'sku',
          message:
            'SKU appears more than once in this import, ignoring letter case.',
        });
      }

      seenKeys.add(duplicateKey);
    } else {
      const locationCode = (values.location_code ?? '').trim();
      const quantity = (values.quantity ?? '').trim();
      const duplicateKey =
        `${sku.toLowerCase()}|${locationCode.toLowerCase()}`;

      if (!locationCode) {
        issues.push({
          rowNumber: row.rowNumber,
          severity: 'ERROR',
          columnName: 'location_code',
          message: 'Location code is required.',
        });
      }

      if (!parsePositiveNumber(quantity)) {
        issues.push({
          rowNumber: row.rowNumber,
          severity: 'ERROR',
          columnName: 'quantity',
          message: 'Opening balance must be greater than zero.',
        });
      }

      if (seenKeys.has(duplicateKey)) {
        issues.push({
          rowNumber: row.rowNumber,
          severity: 'ERROR',
          columnName: 'sku',
          message: 'The same SKU and location appear more than once.',
        });
      }

      seenKeys.add(duplicateKey);

      const productKey = sku.toLowerCase();

      if (!productCache.has(productKey)) {
        const result = await client.query(
          `SELECT product_id, unit_of_measure
           FROM public.products
           WHERE LOWER(sku) = LOWER($1)
             AND status = 'active'
           LIMIT 1`,
          [sku],
        );

        const product = result.rows[0];

        productCache.set(
          productKey,
          product
            ? {
                productId: product.product_id,
                unitOfMeasure: product.unit_of_measure,
              }
            : null,
        );
      }

      const product = productCache.get(productKey);

      if (!product) {
        issues.push({
          rowNumber: row.rowNumber,
          severity: 'ERROR',
          columnName: 'sku',
          message: `Active product with SKU "${sku}" was not found.`,
        });
      } else if (
        parsePositiveNumber(quantity) &&
        product.unitOfMeasure.toLowerCase() === 'each' &&
        !isWholeNumberQuantity(quantity)
      ) {
        issues.push({
          rowNumber: row.rowNumber,
          severity: 'ERROR',
          columnName: 'quantity',
          message:
            'Products measured as each must use whole-number quantities.',
        });
      }

      const locationKey = locationCode.toLowerCase();

      if (locationCode && !locationCache.has(locationKey)) {
        const result = await client.query(
          `SELECT location_id
           FROM public.locations
           WHERE LOWER(code) = LOWER($1)
             AND status = 'active'
           LIMIT 1`,
          [locationCode],
        );

        locationCache.set(
          locationKey,
          result.rows[0]?.location_id ?? null,
        );
      }

      const locationId = locationCache.get(locationKey);

      if (locationCode && !locationId) {
        issues.push({
          rowNumber: row.rowNumber,
          severity: 'ERROR',
          columnName: 'location_code',
          message: `Active location "${locationCode}" was not found.`,
        });
      }

      if (
        product &&
        locationId &&
        parsePositiveNumber(quantity)
      ) {
        const stockKey = duplicateKey;

        if (!stockCache.has(stockKey)) {
          const result = await client.query(
            `SELECT COALESCE(inv.quantity, 0)::text AS quantity
             FROM public.inventory inv
             WHERE inv.product_id = $1
               AND inv.location_id = $2`,
            [product.productId, locationId],
          );

          stockCache.set(
            stockKey,
            Number(result.rows[0]?.quantity ?? 0),
          );
        }

        if ((stockCache.get(stockKey) ?? 0) > 0) {
          issues.push({
            rowNumber: row.rowNumber,
            severity: 'WARNING',
            columnName: 'quantity',
            message:
              'This location already has stock for this product. Committing will add the opening balance to the existing quantity.',
          });
        }
      }
    }
  }

  return issues;
}

export async function createImport(
  req: SessionAuthenticatedRequest,
  res: Response,
): Promise<void> {
  const { import_type, filename, csv } = req.body ?? {};

  if (!validImportType(import_type)) {
    sendError(
      res,
      400,
      'import_type must be PRODUCTS or OPENING_BALANCES.',
    );
    return;
  }

  if (typeof csv !== 'string' || !csv.trim()) {
    sendError(res, 400, 'CSV content is required.');
    return;
  }

  if (csv.length > MAX_CSV_LENGTH) {
    sendError(res, 413, 'CSV file is too large. Maximum size is 2 MB.');
    return;
  }

  const originalFilename =
    typeof filename === 'string' && filename.trim()
      ? filename.trim().slice(0, 255)
      : 'import.csv';

  let parsed;

  try {
    parsed = parseCsv(csv);
  } catch (error) {
    sendError(
      res,
      400,
      error instanceof Error ? error.message : 'Invalid CSV file.',
    );
    return;
  }

  const requiredHeaders = getRequiredHeaders(import_type);
  const rawMapping = req.body.column_mapping;

  if (
    rawMapping !== undefined &&
    (typeof rawMapping !== 'object' ||
      rawMapping === null ||
      Array.isArray(rawMapping))
  ) {
    sendError(res, 400, 'column_mapping must be an object.');
    return;
  }

  const columnMapping = (rawMapping ?? {}) as Record<
    string,
    unknown
  >;

  const allowedTargets =
    import_type === 'PRODUCTS'
      ? [
          'sku',
          'name',
          'category',
          'unit_of_measure',
          'reorder_level',
          'description',
          'status',
        ]
      : ['sku', 'location_code', 'quantity'];

  for (const [target, source] of Object.entries(columnMapping)) {
    if (!allowedTargets.includes(target)) {
      sendError(
        res,
        400,
        `Unsupported target column "${target}".`,
      );
      return;
    }

    if (
      typeof source !== 'string' ||
      !parsed.headers.includes(source)
    ) {
      sendError(
        res,
        400,
        `Invalid source column mapping for "${target}".`,
      );
      return;
    }
  }

  if (Object.keys(columnMapping).length > 0) {
    const missingMappings = requiredHeaders.filter(
      (header) =>
        typeof columnMapping[header] !== 'string' ||
        !columnMapping[header],
    );

    if (missingMappings.length > 0) {
      sendError(
        res,
        400,
        `Map all required columns: ${missingMappings.join(', ')}.`,
      );
      return;
    }

    const mappedSources = Object.values(columnMapping);

    if (new Set(mappedSources).size !== mappedSources.length) {
      sendError(
        res,
        400,
        'Each CSV column can only be mapped once.',
      );
      return;
    }

    parsed = {
      ...parsed,
      headers: Object.keys(columnMapping),
      rows: parsed.rows.map((row) => ({
        ...row,
        values: Object.fromEntries(
          Object.entries(columnMapping).map(([target, source]) => [
            target,
            row.values[source as string] ?? '',
          ]),
        ),
      })),
    };
  }

  const missingHeaders = requiredHeaders.filter(
    (header) => !parsed.headers.includes(header),
  );

  if (missingHeaders.length > 0) {
    sendError(
      res,
      400,
      `Missing required CSV columns: ${missingHeaders.join(', ')}.`,
    );
    return;
  }

  try {
    const result = await withTransaction(async (client) => {
      const rows: ValidatedRow[] = parsed.rows.map((row) => ({
        rowNumber: row.rowNumber,
        values: row.values,
      }));

      const issues = await validateRows(client, import_type, rows);

      const invalidRows = new Set(
        issues
          .filter((issue) => issue.severity === 'ERROR')
          .map((issue) => issue.rowNumber),
      );

      const warningCount = issues.filter(
        (issue) => issue.severity === 'WARNING',
      ).length;

      const jobResult = await client.query(
        `INSERT INTO public.import_jobs (
           import_type,
           status,
           original_filename,
           created_by,
           total_rows,
           valid_rows,
           invalid_rows,
           warning_count
         )
         VALUES ($1, 'VALIDATED', $2, $3, $4, $5, $6, $7)
         RETURNING job_id`,
        [
          import_type,
          originalFilename,
          req.authenticatedUser!.id,
          rows.length,
          rows.length - invalidRows.size,
          invalidRows.size,
          warningCount,
        ],
      );

      const jobId = jobResult.rows[0].job_id as string;

      for (const row of rows) {
        await client.query(
          `INSERT INTO public.import_rows (
             job_id,
             row_number,
             row_data,
             is_valid
           )
           VALUES ($1, $2, $3::jsonb, $4)`,
          [
            jobId,
            row.rowNumber,
            JSON.stringify(row.values),
            !invalidRows.has(row.rowNumber),
          ],
        );
      }

      for (const issue of issues) {
        await client.query(
          `INSERT INTO public.import_errors (
             job_id,
             row_number,
             severity,
             column_name,
             message
           )
           VALUES ($1, $2, $3, $4, $5)`,
          [
            jobId,
            issue.rowNumber,
            issue.severity,
            issue.columnName,
            issue.message,
          ],
        );
      }

      return {
        job_id: jobId,
        import_type,
        status: 'VALIDATED',
        total_rows: rows.length,
        valid_rows: rows.length - invalidRows.size,
        invalid_rows: invalidRows.size,
        warning_count: warningCount,
        errors: issues,
      };
    });

    res.status(201).json(result);
  } catch (error) {
    console.error('Import validation failed:', error);
    sendError(res, 500, 'Could not validate and save the import.');
  }
}

export async function getImport(
  req: SessionAuthenticatedRequest,
  res: Response,
): Promise<void> {
  try {
    const jobResult = await dbPool.query(
      `SELECT job_id,
              import_type,
              status,
              original_filename,
              total_rows,
              valid_rows,
              invalid_rows,
              warning_count,
              created_at,
              committed_at
       FROM public.import_jobs
       WHERE job_id = $1
         AND created_by = $2`,
      [req.params.id, req.authenticatedUser!.id],
    );

    if (!jobResult.rows[0]) {
      sendError(res, 404, 'Import job not found.');
      return;
    }

    const errorsResult = await dbPool.query(
      `SELECT row_number, severity, column_name, message
       FROM public.import_errors
       WHERE job_id = $1
       ORDER BY row_number, import_error_id`,
      [req.params.id],
    );

    const rowsResult = await dbPool.query(
      `SELECT row_number, row_data, is_valid
       FROM public.import_rows
       WHERE job_id = $1
       ORDER BY row_number
       LIMIT 100`,
      [req.params.id],
    );

    res.json({
      ...jobResult.rows[0],
      errors: errorsResult.rows,
      rows: rowsResult.rows,
    });
  } catch (error) {
    console.error('Could not retrieve import:', error);
    sendError(res, 500, 'Could not retrieve import details.');
  }
}

export async function commitImport(
  req: SessionAuthenticatedRequest,
  res: Response,
): Promise<void> {
  try {
    const result = await withTransaction(async (client) => {
      const jobResult = await client.query(
        `SELECT job_id,
                import_type,
                status,
                created_by,
                invalid_rows
         FROM public.import_jobs
         WHERE job_id = $1
           AND created_by = $2
         FOR UPDATE`,
        [req.params.id, req.authenticatedUser!.id],
      );

      const job = jobResult.rows[0];

      if (!job) {
        throw Object.assign(
          new Error('Import job not found.'),
          { statusCode: 404 },
        );
      }

      if (job.status !== 'VALIDATED') {
        throw Object.assign(
          new Error('This import has already been processed.'),
          { statusCode: 409 },
        );
      }

      if (Number(job.invalid_rows) > 0) {
        throw Object.assign(
          new Error(
            'Fix all validation errors before committing this import.',
          ),
          { statusCode: 400 },
        );
      }

      const rowsResult = await client.query(
        `SELECT row_number, row_data
         FROM public.import_rows
         WHERE job_id = $1
           AND is_valid = true
         ORDER BY row_number`,
        [job.job_id],
      );

      let committedRows = 0;

      if (job.import_type === 'PRODUCTS') {
        for (const row of rowsResult.rows) {
          const values = row.row_data as Record<string, string>;

          const categoryResult = await client.query(
            `SELECT category_id
             FROM public.categories
             WHERE LOWER(name) = LOWER($1)
               AND status = 'active'
             LIMIT 1`,
            [values.category ?? ''],
          );

          const categoryId = categoryResult.rows[0]?.category_id;

          if (!categoryId) {
            throw new Error(
              `Category "${values.category ?? ''}" is no longer active.`,
            );
          }

          const existingProduct = await client.query(
            `SELECT product_id
             FROM public.products
             WHERE LOWER(sku) = LOWER($1)
             LIMIT 1
             FOR UPDATE`,
            [(values.sku ?? '').trim()],
          );

          const productValues = [
            categoryId,
            (values.name ?? '').trim(),
            (values.sku ?? '').trim(),
            values.description?.trim() || null,
            (values.unit_of_measure ?? '').trim(),
            values.reorder_level?.trim() || '0',
            (values.status || 'active').trim().toLowerCase(),
          ];

          if (existingProduct.rows[0]) {
            await client.query(
              `UPDATE public.products
               SET category_id = $1,
                   name = $2,
                   description = $3,
                   unit_of_measure = $4,
                   reorder_level = $5::numeric,
                   status = $6,
                   updated_at = NOW()
               WHERE product_id = $7`,
              [
                categoryId,
                (values.name ?? '').trim(),
                values.description?.trim() || null,
                (values.unit_of_measure ?? '').trim(),
                values.reorder_level?.trim() || '0',
                (values.status || 'active').trim().toLowerCase(),
                existingProduct.rows[0].product_id,
              ],
            );
          } else {
            await client.query(
              `INSERT INTO public.products (
                 category_id,
                 name,
                 sku,
                 description,
                 unit_of_measure,
                 reorder_level,
                 status
               )
               VALUES ($1, $2, $3, $4, $5, $6::numeric, $7)`,
              productValues,
            );
          }

          committedRows += 1;
        }
      } else {
        const reasonResult = await client.query(
          `SELECT reason_code_id, requires_note
           FROM public.reason_codes
           WHERE movement_type = 'RECEIPT'
             AND code = $1
             AND active = true
           LIMIT 1`,
          [OPENING_BALANCE_REASON_CODE],
        );

        const reasonCode = reasonResult.rows[0];

        if (!reasonCode) {
          throw new Error(
            'The OPENING_BALANCE_IMPORT RECEIPT reason code is not configured. Apply the F17 migration first.',
          );
        }

        for (const row of rowsResult.rows) {
          const values = row.row_data as Record<string, string>;

          const productResult = await client.query(
            `SELECT product_id
             FROM public.products
             WHERE LOWER(sku) = LOWER($1)
               AND status = 'active'
             LIMIT 1`,
            [(values.sku ?? '').trim()],
          );

          const locationResult = await client.query(
            `SELECT location_id
             FROM public.locations
             WHERE LOWER(code) = LOWER($1)
               AND status = 'active'
             LIMIT 1`,
            [(values.location_code ?? '').trim()],
          );

          const productId = productResult.rows[0]?.product_id;
          const locationId = locationResult.rows[0]?.location_id;

          if (!productId || !locationId) {
            throw new Error(
              `Row ${row.row_number}: product or active location is no longer available.`,
            );
          }

          const lockResult = await client.query(
            `SELECT p.product_id, l.location_id
             FROM public.products p
             CROSS JOIN public.locations l
             WHERE p.product_id = $1
               AND l.location_id = $2
             FOR UPDATE OF p, l`,
            [productId, locationId],
          );

          if (!lockResult.rows[0]) {
            throw new Error(
              `Row ${row.row_number}: product or location is no longer available.`,
            );
          }

          const currentStockResult = await client.query(
            `SELECT quantity::text AS quantity
             FROM public.inventory
             WHERE product_id = $1
               AND location_id = $2
             FOR UPDATE`,
            [productId, locationId],
          );

          const currentStock = Number(
            currentStockResult.rows[0]?.quantity ?? 0,
          );

          if (currentStock > 0) {
            const existingWarning = await client.query(
              `SELECT import_error_id
               FROM public.import_errors
               WHERE job_id = $1
                 AND row_number = $2
                 AND severity = 'WARNING'
               LIMIT 1`,
              [job.job_id, row.row_number],
            );

            if (existingWarning.rows.length === 0) {
              await client.query(
                `INSERT INTO public.import_errors (
                   job_id,
                   row_number,
                   severity,
                   column_name,
                   message
                 )
                 VALUES ($1, $2, 'WARNING', 'quantity', $3)`,
                [
                  job.job_id,
                  row.row_number,
                  'Stock already exists at this location at commit time. The opening balance will be added to the existing quantity.',
                ],
              );

              await client.query(
                `UPDATE public.import_jobs
                 SET warning_count = warning_count + 1,
                     updated_at = NOW()
                 WHERE job_id = $1`,
                [job.job_id],
              );
            }
          }

          await postMovement(client, {
            product_id: productId,
            location_id: locationId,
            user_id: req.authenticatedUser!.id,
            movement_type: 'RECEIPT',
            quantity: values.quantity ?? '',
            reason_code_id: reasonCode.reason_code_id,
            reference_no:
              `IMP-${String(job.job_id).slice(0, 8)}-${row.row_number}`,
            reference_id: job.job_id,
            notes: reasonCode.requires_note
              ? `Opening balance imported from ${job.job_id}.`
              : null,
          });

          committedRows += 1;
        }
      }

      await client.query(
        `UPDATE public.import_jobs
         SET status = 'COMMITTED',
             committed_at = NOW(),
             updated_at = NOW()
         WHERE job_id = $1`,
        [job.job_id],
      );

      return {
        job_id: job.job_id,
        status: 'COMMITTED',
        committed_rows: committedRows,
      };
    });

    res.json(result);
  } catch (error) {
    const statusCode =
      typeof error === 'object' &&
      error !== null &&
      'statusCode' in error &&
      typeof error.statusCode === 'number'
        ? error.statusCode
        : 400;

    console.error('Import commit failed:', error);

    sendError(
      res,
      statusCode,
      error instanceof Error
        ? error.message
        : 'Import could not be committed.',
    );
  }
}

export function downloadImportTemplate(
  req: SessionAuthenticatedRequest,
  res: Response,
): void {
  const type = String(req.params.type).toUpperCase();

  const templates: Record<string, string> = {
    PRODUCTS:
      '\uFEFFsku,name,category,unit_of_measure,reorder_level,description,status\r\nSKU-001,Example Product,Hardware,each,10,Example description,active\r\n',
    OPENING_BALANCES:
      '\uFEFFsku,location_code,quantity\r\nSKU-001,MAIN,25\r\n',
  };

  const csv = templates[type];

  if (!csv) {
    sendError(
      res,
      400,
      'Template type must be PRODUCTS or OPENING_BALANCES.',
    );
    return;
  }

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${type.toLowerCase()}-template.csv"`,
  );

  res.send(csv);
}
