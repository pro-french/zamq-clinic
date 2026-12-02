# ZamQ Clinic portfolio demo

ZamQ Clinic is a portfolio demonstration. Its hosted version uses synthetic records, simulated payments, and a shared public demo login. Do not enter real patient or staff information.

## Live demo

[Open ZamQ Clinic](https://zamq-clinic.vercel.app). Demo sign-in details and the free-tier wake-up note are below.

## Deploy the demo

The deployment uses Vercel for the Vite frontend, Render's free web service for the API and its embedded payment-reconciliation worker, Neon for PostgreSQL, and Upstash for Redis.

### 1. Create and initialize the Neon database

Create a Neon project and copy its PostgreSQL connection string, preferably the pooled connection string with `sslmode=require`.

In the Neon SQL Editor, run the files in this order:

1. `database/migrations/001_init_zamq_3nf.sql`
2. `database/migrations/002_sequential_ticket_numbers.sql`
3. `database/migrations/003_patient_phone_optional.sql`
4. `database/migrations/004_staff_login_ids.sql`
5. `database/migrations/005_staff_account_history.sql`
6. `database/migrations/006_staff_attendance.sql`
7. `database/migrations/007_patient_checkin_identity.sql`
8. `database/seed.sql`
9. `database/demo_seed.sql`

The demo seed creates synthetic queue records and a non-admin doctor account. It is intended for a fresh demo database, not an existing clinic database.

### 2. Create Upstash Redis

Create an Upstash Redis database and copy its **Redis TLS connection URL** (`rediss://...`), not its REST URL or REST token. Use this as Render's `REDIS_URL`.

### 3. Create the Vercel frontend

Import this repository into Vercel and set the project's **Root Directory** to `frontend`. The Vite build command and `dist` output directory are configured in `frontend/vercel.json`.

The frontend uses `/api` as its production API base. Vercel rewrites those requests to `https://zamq-clinic-demo-api.onrender.com`, which keeps staff-session cookies same-site while the browser talks to the API. If Render assigns the service a different hostname, update the destination in `frontend/vercel.json` to match.

Set the Vercel production environment variable `VITE_DEMO_MODE` to `true` to display the shared demo credentials on the staff sign-in page. Do not enable this on a non-demo deployment.

### 4. Create the Render API

In Render, create a Blueprint from this repository using `render.yaml`. The single free web service runs both the Express API and its payment-reconciliation worker. The worker starts with the API; no separate worker service is needed.

Provide these values when Render prompts for them:

- `DATABASE_URL`: Neon PostgreSQL connection string
- `REDIS_URL`: Upstash Redis TLS connection URL
- `FRONTEND_ORIGIN`: exact production Vercel origin, such as `https://your-project.vercel.app` (no trailing slash)

Render generates `JWT_SECRET`, `PATIENT_IDENTITY_SECRET`, and `WEBHOOK_SIGNING_SECRET`. Payment mode is fixed to `simulated`; do not add real payment credentials to this demo.

After deployment, confirm the Render hostname matches the Vercel rewrite destination. If it differs, update `frontend/vercel.json` and redeploy Vercel.

### Demo sign-in

Open the **Staff sign in** page:

- Staff ID: `2026D9001`
- Password: `ZamqClinicDemo2026!`

This shared account has the `DOCTOR` role, not administrator access. The seeded patients are clearly synthetic. Visitors can change the demo queue, so the shared data may not remain in its original state.

### Free-tier behavior

Render's free web service can sleep when idle, so the first request may take about 50 seconds to wake it. The API and worker both pause while it sleeps. This is acceptable for a portfolio demo with simulated payments, but not for a clinic or other production use. Neon and Upstash also apply their own free-tier limits; monitor their dashboards.

For local development, configure `backend/.env` and `frontend/.env` using the respective `.env.example` files.
