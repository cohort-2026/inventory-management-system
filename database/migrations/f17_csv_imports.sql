
-- F17: CSV products and opening balances import
-- Additive migration. Does not delete or overwrite existing data.
-- Run only after a verified database backup and approved deployment window.

BEGIN;

-- 1. Import jobs
CREATE TABLE IF NOT EXISTS public.import_jobs (
    job_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    import_type VARCHAR(30) NOT NULL
        CHECK (import_type IN ('PRODUCTS', 'OPENING_BALANCES')),

    status VARCHAR(20) NOT NULL DEFAULT 'VALIDATED'
        CHECK (status IN ('VALIDATED', 'COMMITTED', 'FAILED')),

    original_filename VARCHAR(255) NOT NULL,

    created_by UUID NOT NULL,

    total_rows INTEGER NOT NULL DEFAULT 0
        CHECK (total_rows >= 0),

    valid_rows INTEGER NOT NULL DEFAULT 0
        CHECK (valid_rows >= 0),

    invalid_rows INTEGER NOT NULL DEFAULT 0
        CHECK (invalid_rows >= 0),

    warning_count INTEGER NOT NULL DEFAULT 0
        CHECK (warning_count >= 0),

    committed_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Individual imported CSV rows
CREATE TABLE IF NOT EXISTS public.import_rows (
    import_row_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    job_id UUID NOT NULL
        REFERENCES public.import_jobs(job_id)
        ON DELETE CASCADE,

    row_number INTEGER NOT NULL
        CHECK (row_number > 0),

    row_data JSONB NOT NULL,

    is_valid BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT import_rows_job_row_unique
        UNIQUE (job_id, row_number)
);

-- 3. Validation errors and warnings
CREATE TABLE IF NOT EXISTS public.import_errors (
    import_error_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    job_id UUID NOT NULL
        REFERENCES public.import_jobs(job_id)
        ON DELETE CASCADE,

    row_number INTEGER NOT NULL
        CHECK (row_number > 0),

    severity VARCHAR(10) NOT NULL
        CHECK (severity IN ('ERROR', 'WARNING')),

    column_name VARCHAR(100),

    message TEXT NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Indexes
CREATE INDEX IF NOT EXISTS idx_import_jobs_created_by
    ON public.import_jobs(created_by, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_import_rows_job
    ON public.import_rows(job_id, row_number);

CREATE INDEX IF NOT EXISTS idx_import_errors_job
    ON public.import_errors(job_id, row_number);

-- 5. Dedicated reason code for opening-balance imports.
-- Do not overwrite an existing reason-code configuration.
INSERT INTO public.reason_codes (
    movement_type,
    code,
    label,
    requires_note
)
VALUES (
    'RECEIPT',
    'OPENING_BALANCE_IMPORT',
    'Opening balance import',
    FALSE
)
ON CONFLICT (movement_type, code) DO NOTHING;

COMMIT;
