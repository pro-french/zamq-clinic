ALTER TABLE patients
    ADD COLUMN IF NOT EXISTS date_of_birth DATE;

CREATE TABLE patient_identity_keys (
    identity_hash VARCHAR(64) PRIMARY KEY,
    identity_type VARCHAR(24) NOT NULL CHECK (identity_type IN ('NRC', 'PHONE_DOB')),
    patient_id UUID NOT NULL REFERENCES patients(patient_id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_patient_identity_keys_patient
    ON patient_identity_keys(patient_id);

CREATE TABLE patient_checkin_claims (
    identity_hash VARCHAR(64) PRIMARY KEY
        REFERENCES patient_identity_keys(identity_hash) ON DELETE CASCADE,
    patient_id UUID NOT NULL REFERENCES patients(patient_id) ON DELETE CASCADE,
    payment_id UUID NOT NULL REFERENCES payments(payment_id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_patient_checkin_claims_payment
    ON patient_checkin_claims(payment_id);

CREATE OR REPLACE FUNCTION release_patient_checkin_claims_on_payment_end()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.status IN ('FAILED', 'EXPIRED') AND OLD.status IS DISTINCT FROM NEW.status THEN
        DELETE FROM patient_checkin_claims
        WHERE payment_id = NEW.payment_id;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS payments_release_checkin_claims ON payments;
CREATE TRIGGER payments_release_checkin_claims
    AFTER UPDATE OF status ON payments
    FOR EACH ROW
    EXECUTE FUNCTION release_patient_checkin_claims_on_payment_end();
