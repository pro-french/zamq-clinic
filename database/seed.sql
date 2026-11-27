INSERT INTO services (code, name, fee_zmw, avg_duration_mins) VALUES
    ('BP', 'Blood pressure check', 0.00, 5.00),
    ('GEN', 'General consultation', 0.00, 20.00),
    ('FOLLOW', 'Follow-up', 0.00, 15.00),
    ('PHARM', 'Pharmacy', 0.00, 10.00)
ON CONFLICT (code) DO NOTHING;
