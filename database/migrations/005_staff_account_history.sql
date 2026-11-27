ALTER TABLE audit_logs
    ADD COLUMN IF NOT EXISTS actor_snapshot JSONB;

ALTER TABLE queue_tickets
    ADD COLUMN IF NOT EXISTS assigned_doctor_snapshot JSONB;

UPDATE audit_logs AS logs
SET actor_snapshot = jsonb_build_object(
    'staffId', staff.staff_id,
    'fullName', staff.full_name,
    'role', staff.role::TEXT
)
FROM users AS staff
WHERE logs.actor_id = staff.user_id
  AND logs.actor_snapshot IS NULL;

UPDATE queue_tickets AS tickets
SET assigned_doctor_snapshot = jsonb_build_object(
    'staffId', staff.staff_id,
    'fullName', staff.full_name,
    'role', staff.role::TEXT
)
FROM users AS staff
WHERE tickets.assigned_doctor_id = staff.user_id
  AND tickets.assigned_doctor_snapshot IS NULL;

CREATE OR REPLACE FUNCTION capture_audit_actor_snapshot()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.actor_id IS NOT NULL AND NEW.actor_snapshot IS NULL THEN
        SELECT jsonb_build_object(
            'staffId', staff.staff_id,
            'fullName', staff.full_name,
            'role', staff.role::TEXT
        )
        INTO NEW.actor_snapshot
        FROM users AS staff
        WHERE staff.user_id = NEW.actor_id;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS audit_logs_capture_actor_snapshot ON audit_logs;
CREATE TRIGGER audit_logs_capture_actor_snapshot
    BEFORE INSERT OR UPDATE ON audit_logs
    FOR EACH ROW
    EXECUTE FUNCTION capture_audit_actor_snapshot();

CREATE OR REPLACE FUNCTION capture_ticket_doctor_snapshot()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.assigned_doctor_id IS NOT NULL
       AND NEW.assigned_doctor_snapshot IS NULL THEN
        SELECT jsonb_build_object(
            'staffId', staff.staff_id,
            'fullName', staff.full_name,
            'role', staff.role::TEXT
        )
        INTO NEW.assigned_doctor_snapshot
        FROM users AS staff
        WHERE staff.user_id = NEW.assigned_doctor_id;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS queue_tickets_capture_doctor_snapshot ON queue_tickets;
CREATE TRIGGER queue_tickets_capture_doctor_snapshot
    BEFORE INSERT OR UPDATE ON queue_tickets
    FOR EACH ROW
    EXECUTE FUNCTION capture_ticket_doctor_snapshot();
