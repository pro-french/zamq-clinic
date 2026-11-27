BEGIN;

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS staff_id VARCHAR(9);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_staff_id
    ON users(staff_id)
    WHERE staff_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS staff_id_counters (
    staff_year SMALLINT NOT NULL CHECK (staff_year BETWEEN 2000 AND 9999),
    role user_role NOT NULL CHECK (role <> 'PATIENT'),
    last_number INTEGER NOT NULL CHECK (last_number BETWEEN 1 AND 9999),
    PRIMARY KEY (staff_year, role)
);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'users_staff_id_format_check'
    ) THEN
        ALTER TABLE users ADD CONSTRAINT users_staff_id_format_check
            CHECK (staff_id IS NULL OR staff_id ~ '^[0-9]{4}[RNDA][0-9]{4}$');
    END IF;
END
$$;

WITH ranked_staff AS (
    SELECT
        user_id,
        EXTRACT(YEAR FROM created_at)::INTEGER AS staff_year,
        CASE role
            WHEN 'RECEPTIONIST' THEN 'R'
            WHEN 'NURSE' THEN 'N'
            WHEN 'DOCTOR' THEN 'D'
            WHEN 'ADMIN' THEN 'A'
        END AS role_initial,
        ROW_NUMBER() OVER (
            PARTITION BY EXTRACT(YEAR FROM created_at), role
            ORDER BY created_at, user_id
        ) AS sequence_number
    FROM users
    WHERE role IN ('RECEPTIONIST', 'NURSE', 'DOCTOR', 'ADMIN')
      AND staff_id IS NULL
)
UPDATE users AS target
SET staff_id = ranked.staff_year::TEXT
    || ranked.role_initial
    || LPAD(ranked.sequence_number::TEXT, 4, '0')
FROM ranked_staff AS ranked
WHERE target.user_id = ranked.user_id;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'users_staff_id_role_check'
    ) THEN
        ALTER TABLE users ADD CONSTRAINT users_staff_id_role_check
            CHECK (
                (role = 'PATIENT' AND staff_id IS NULL)
                OR (role <> 'PATIENT' AND staff_id IS NOT NULL)
            );
    END IF;
END
$$;

INSERT INTO staff_id_counters (staff_year, role, last_number)
SELECT LEFT(staff_id, 4)::SMALLINT, role, MAX(RIGHT(staff_id, 4)::INTEGER)
FROM users
WHERE staff_id IS NOT NULL
  AND role IN ('RECEPTIONIST', 'NURSE', 'DOCTOR', 'ADMIN')
GROUP BY LEFT(staff_id, 4), role
ON CONFLICT (staff_year, role)
DO UPDATE SET last_number = GREATEST(
    staff_id_counters.last_number,
    EXCLUDED.last_number
);

COMMIT;
