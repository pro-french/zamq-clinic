ALTER TABLE users
    ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 0
    CHECK (session_version >= 0);

CREATE TABLE staff_shifts (
    shift_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    staff_user_id UUID REFERENCES users(user_id) ON DELETE SET NULL,
    staff_snapshot JSONB NOT NULL,
    shift_date DATE NOT NULL,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ended_at TIMESTAMPTZ,
    requires_review BOOLEAN NOT NULL DEFAULT FALSE,
    reviewed_by UUID REFERENCES users(user_id) ON DELETE SET NULL,
    reviewed_by_snapshot JSONB,
    reviewed_at TIMESTAMPTZ,
    review_note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (ended_at IS NULL OR ended_at >= started_at)
);

CREATE INDEX idx_staff_shifts_date ON staff_shifts(shift_date, started_at DESC);
CREATE INDEX idx_staff_shifts_open ON staff_shifts(staff_user_id, started_at DESC)
    WHERE ended_at IS NULL;

CREATE TABLE staff_breaks (
    break_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shift_id UUID NOT NULL REFERENCES staff_shifts(shift_id) ON DELETE CASCADE,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ended_at TIMESTAMPTZ,
    CHECK (ended_at IS NULL OR ended_at >= started_at)
);

CREATE INDEX idx_staff_breaks_shift ON staff_breaks(shift_id, started_at);
CREATE UNIQUE INDEX idx_staff_breaks_open ON staff_breaks(shift_id)
    WHERE ended_at IS NULL;

CREATE TABLE staff_attendance_events (
    event_id BIGSERIAL PRIMARY KEY,
    shift_id UUID NOT NULL REFERENCES staff_shifts(shift_id) ON DELETE CASCADE,
    actor_user_id UUID REFERENCES users(user_id) ON DELETE SET NULL,
    actor_snapshot JSONB NOT NULL,
    event_type VARCHAR(40) NOT NULL CHECK (event_type IN (
        'clock_in',
        'session_resumed',
        'break_started',
        'break_ended',
        'clock_out',
        'admin_adjusted'
    )),
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    details JSONB NOT NULL DEFAULT '{}'::JSONB
);

CREATE INDEX idx_staff_attendance_events_shift
    ON staff_attendance_events(shift_id, occurred_at);
