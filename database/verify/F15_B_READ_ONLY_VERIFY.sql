
SELECT
    'user_invitations' AS table_name,
    to_regclass('public.user_invitations') IS NOT NULL AS table_exists,
    COALESCE(
        (
            SELECT relrowsecurity
            FROM pg_class
            WHERE oid = to_regclass('public.user_invitations')
        ),
        false
    ) AS rls_enabled

UNION ALL

SELECT
    'user_access_events' AS table_name,
    to_regclass('public.user_access_events') IS NOT NULL AS table_exists,
    COALESCE(
        (
            SELECT relrowsecurity
            FROM pg_class
            WHERE oid = to_regclass('public.user_access_events')
        ),
        false
    ) AS rls_enabled;
