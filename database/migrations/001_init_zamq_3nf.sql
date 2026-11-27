CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TYPE user_role AS ENUM ('PATIENT', 'RECEPTIONIST', 'NURSE', 'DOCTOR', 'ADMIN');
CREATE TYPE station_status AS ENUM ('AVAILABLE', 'BUSY', 'ON_BREAK', 'OFFLINE');
CREATE TYPE payment_provider AS ENUM ('MTN_MOMO', 'AIRTEL_MONEY', 'ZAMTEL_KWACHA', 'CASH', 'INSURANCE');
CREATE TYPE payment_status AS ENUM ('PENDING', 'SUCCESSFUL', 'FAILED', 'EXPIRED');
CREATE TYPE ticket_status AS ENUM ('WAITING', 'CALLED', 'IN_CONSULTATION', 'SKIPPED', 'COMPLETED', 'TRANSFERRED', 'CANCELLED');

CREATE TABLE users (
    user_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    staff_id VARCHAR(9),
    full_name VARCHAR(120) NOT NULL,
    phone_number VARCHAR(20) NOT NULL UNIQUE,
    role user_role NOT NULL,
    password_hash TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX idx_users_staff_id ON users(staff_id) WHERE staff_id IS NOT NULL;
ALTER TABLE users ADD CONSTRAINT users_staff_id_format_check
    CHECK (staff_id IS NULL OR staff_id ~ '^[0-9]{4}[RNDA][0-9]{4}$');
ALTER TABLE users ADD CONSTRAINT users_staff_id_role_check
    CHECK ((role = 'PATIENT' AND staff_id IS NULL) OR (role <> 'PATIENT' AND staff_id IS NOT NULL));

CREATE TABLE staff_id_counters (
    staff_year SMALLINT NOT NULL CHECK (staff_year BETWEEN 2000 AND 9999),
    role user_role NOT NULL CHECK (role <> 'PATIENT'),
    last_number INTEGER NOT NULL CHECK (last_number BETWEEN 1 AND 9999),
    PRIMARY KEY (staff_year, role)
);

CREATE TABLE patients (
    patient_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    full_name VARCHAR(120) NOT NULL,
    phone_number VARCHAR(20),
    year_of_birth SMALLINT,
    gender VARCHAR(16),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_patients_phone ON patients(phone_number);

CREATE TABLE services (
    service_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code VARCHAR(10) NOT NULL UNIQUE,
    name VARCHAR(80) NOT NULL,
    fee_zmw NUMERIC(10, 2) NOT NULL CHECK (fee_zmw >= 0),
    avg_duration_mins NUMERIC(6, 2) NOT NULL DEFAULT 10.00,
    is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE doctor_stations (
    station_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    doctor_id UUID NOT NULL REFERENCES users(user_id),
    service_id UUID NOT NULL REFERENCES services(service_id),
    room_label VARCHAR(40) NOT NULL,
    status station_status NOT NULL DEFAULT 'AVAILABLE',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE payments (
    payment_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    idempotency_key VARCHAR(120) NOT NULL UNIQUE,
    provider payment_provider NOT NULL,
    external_ref VARCHAR(150) UNIQUE,
    amount_zmw NUMERIC(10, 2) NOT NULL CHECK (amount_zmw >= 0),
    status payment_status NOT NULL DEFAULT 'PENDING',
    verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE payment_intents (
    payment_id UUID PRIMARY KEY REFERENCES payments(payment_id) ON DELETE CASCADE,
    patient_id UUID NOT NULL REFERENCES patients(patient_id) ON DELETE RESTRICT,
    service_id UUID NOT NULL REFERENCES services(service_id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE queue_ticket_counters (
    service_id UUID NOT NULL REFERENCES services(service_id) ON DELETE CASCADE,
    service_date DATE NOT NULL,
    last_number INTEGER NOT NULL CHECK (last_number > 0),
    PRIMARY KEY (service_id, service_date)
);

CREATE TABLE queue_ticket_number_counter (
    counter_key BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (counter_key),
    last_number BIGINT NOT NULL DEFAULT 0 CHECK (last_number >= 0)
);
INSERT INTO queue_ticket_number_counter (counter_key, last_number) VALUES (TRUE, 0);

CREATE TABLE queue_tickets (
    ticket_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_number VARCHAR(24) NOT NULL UNIQUE,
    patient_id UUID NOT NULL REFERENCES patients(patient_id),
    service_id UUID NOT NULL REFERENCES services(service_id),
    payment_id UUID UNIQUE REFERENCES payments(payment_id),
    priority_tier SMALLINT NOT NULL DEFAULT 3 CHECK (priority_tier IN (1, 2, 3)),
    status ticket_status NOT NULL DEFAULT 'WAITING',
    assigned_doctor_id UUID REFERENCES users(user_id),
    triage_note TEXT,
    issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    called_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ
);

CREATE INDEX idx_queue_active_order
    ON queue_tickets (service_id, status, priority_tier ASC, issued_at ASC);

CREATE TABLE audit_logs (
    audit_id BIGSERIAL PRIMARY KEY,
    entity_type VARCHAR(40) NOT NULL,
    entity_id UUID NOT NULL,
    actor_id UUID REFERENCES users(user_id),
    action VARCHAR(60) NOT NULL,
    old_value JSONB,
    new_value JSONB,
    reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
