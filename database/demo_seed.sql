BEGIN;

INSERT INTO services (code, name, fee_zmw, avg_duration_mins)
VALUES
    ('BP', 'Blood pressure check', 0.00, 5.00),
    ('GEN', 'General consultation', 0.00, 20.00),
    ('FOLLOW', 'Follow-up', 0.00, 15.00),
    ('PHARM', 'Pharmacy', 0.00, 10.00)
ON CONFLICT (code) DO NOTHING;

INSERT INTO users (
    user_id,
    staff_id,
    full_name,
    phone_number,
    role,
    password_hash
)
VALUES (
    '00000000-0000-4000-8000-000000000001',
    '2026D9001',
    'Portfolio Demo Doctor',
    '+260000000001',
    'DOCTOR',
    'scrypt$16384$emFtcS1kZW1vLXNhbHQxMg$0hyvMhRy-q9Iejq06IwGMrz3D41z-_nXdtA339YkL1yRR-1n_XlAIRhAXwaGi5byJugmsQf-owlh0tkdjItcaA'
)
ON CONFLICT DO NOTHING;

INSERT INTO staff_id_counters (staff_year, role, last_number)
VALUES (2026, 'DOCTOR', 9001)
ON CONFLICT (staff_year, role)
DO UPDATE SET last_number = GREATEST(staff_id_counters.last_number, EXCLUDED.last_number);

INSERT INTO patients (
    patient_id,
    full_name,
    phone_number,
    year_of_birth,
    gender,
    date_of_birth
)
VALUES
    (
        '00000000-0000-4000-8000-000000000002',
        'Portfolio Demo Patient Alpha',
        NULL,
        1990,
        'OTHER',
        DATE '1990-01-01'
    ),
    (
        '00000000-0000-4000-8000-000000000003',
        'Portfolio Demo Patient Beta',
        NULL,
        1985,
        'OTHER',
        DATE '1985-01-01'
    )
ON CONFLICT (patient_id) DO NOTHING;

INSERT INTO queue_tickets (
    ticket_id,
    ticket_number,
    patient_id,
    service_id,
    status,
    assigned_doctor_id,
    issued_at,
    called_at
)
VALUES
    (
        '00000000-0000-4000-8000-000000000011',
        'ZQ-9001',
        '00000000-0000-4000-8000-000000000002',
        (SELECT service_id FROM services WHERE code = 'GEN'),
        'WAITING',
        NULL,
        NOW() - INTERVAL '18 minutes',
        NULL
    ),
    (
        '00000000-0000-4000-8000-000000000012',
        'ZQ-9002',
        '00000000-0000-4000-8000-000000000003',
        (SELECT service_id FROM services WHERE code = 'BP'),
        'IN_CONSULTATION',
        '00000000-0000-4000-8000-000000000001',
        NOW() - INTERVAL '24 minutes',
        NOW() - INTERVAL '12 minutes'
    )
ON CONFLICT DO NOTHING;

UPDATE queue_ticket_number_counter
SET last_number = GREATEST(last_number, 9002)
WHERE counter_key = TRUE;

COMMIT;
