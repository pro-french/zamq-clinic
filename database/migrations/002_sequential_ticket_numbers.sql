BEGIN;

CREATE TABLE IF NOT EXISTS queue_ticket_number_counter (
    counter_key BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (counter_key),
    last_number BIGINT NOT NULL DEFAULT 0 CHECK (last_number >= 0)
);

INSERT INTO queue_ticket_number_counter (counter_key, last_number)
VALUES (TRUE, 0)
ON CONFLICT (counter_key) DO NOTHING;

ALTER TABLE queue_tickets
    ALTER COLUMN ticket_number DROP DEFAULT;

DO $$
DECLARE
    current_max BIGINT := 0;
    legacy_sequence_last BIGINT := 0;
    legacy_sequence_called BOOLEAN := FALSE;
BEGIN
    SELECT COALESCE(MAX(SUBSTRING(ticket_number FROM 4)::BIGINT), 0)
    INTO current_max
    FROM queue_tickets
    WHERE ticket_number ~ '^ZQ-[0-9]+$';

    IF to_regclass('public.queue_ticket_number_seq') IS NOT NULL THEN
        EXECUTE 'SELECT last_value, is_called FROM public.queue_ticket_number_seq'
        INTO legacy_sequence_last, legacy_sequence_called;

        IF NOT legacy_sequence_called THEN
            legacy_sequence_last := legacy_sequence_last - 1;
        END IF;
    END IF;

    UPDATE queue_ticket_number_counter
    SET last_number = GREATEST(last_number, current_max, legacy_sequence_last, 0)
    WHERE counter_key = TRUE;
END
$$;

COMMIT;
