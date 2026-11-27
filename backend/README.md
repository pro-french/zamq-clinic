# Backend authentication

## Staff accounts

Staff access is for invited, active clinic staff only; there is no public staff registration. Create an account from the backend folder using an interactive terminal:

```powershell
npm.cmd run staff:create
```

Provide the staff member's name, registered Zambian work phone, role (`RECEPTIONIST`, `NURSE`, `DOCTOR`, or `ADMIN`), and a password of at least 12 characters. The system assigns a nine-character staff ID (`YYYYRNNNN`, e.g. `2026D0001`) and displays it after creation. Staff sign in with that ID and password; the phone remains a unique contact field. Password entry is hidden and stored as a scrypt hash. Do not pass passwords as command-line arguments or commit them to files.

Staff sign in with their assigned staff ID and password on the **Staff sign in** page. The API sets an HTTP-only, same-site session cookie; staff queue, ticket, and payment details require that session and an allowed role. Login attempts are limited through Redis. Production deployments must use HTTPS so browsers send the secure session cookie.

Provision the first administrator interactively with `npm.cmd run staff:create` and select `ADMIN`. Administrators can list staff, create accounts, edit names, work phones and roles, reset passwords, and deactivate, reactivate, or permanently delete accounts from the staff dashboard. Staff IDs are permanent and do not change when a role changes. Password resets are audit-logged and invalidate existing sessions; give the new password to the employee privately. Deactivation/reactivation also invalidate previous sessions. The manager prevents self-deactivation/deletion and protects the last active administrator. Permanent deletion removes the login profile and current station assignment while retaining ticket, attendance, and audit history with staff ID/name/role attribution.

## Staff attendance

Successful staff sign-in starts a shift for the current date in the `Africa/Lusaka` time zone, or resumes that day's open shift. Signing out only ends the app session; it does not clock the employee out. Employees use **Start break**, **End break**, and the separately confirmed **Clock out** actions. Multiple breaks are supported and excluded from worked hours. Clocking out while on a break ends that break at the same time.

Attendance actions require a connection. A power/network outage does not close an open shift or create a second shift when the employee signs in again that day. An open shift from an earlier date is flagged for Admin review; Admins can correct the clock-in/out times with a required reason. Corrections are audit-logged, and the system does not silently guess an outage clock-out time.

Apply `database/migrations/006_staff_attendance.sql` after migrations `001`-`005` to every database before starting the updated backend.

## Preventing duplicate patient check-ins

Patients can have only one active ticket across clinic services. An active ticket is reused for repeat check-ins; a new ticket is allowed after the previous visit is completed or cancelled. Identification uses a provided NRC, or (when NRC is not provided) the patient's/guardian's phone number, full name, and exact date of birth. Paid mobile-money check-ins still require a phone number for the payment request. Reception can also use these details for walk-in registration.

NRC values are not stored directly. Identity matching uses keyed hashes, and pending mobile-money payments reserve the identity until the payment succeeds, fails, or expires. Set a dedicated `PATIENT_IDENTITY_SECRET` of at least 32 characters in each environment and keep it stable; changing it prevents matching previously stored hashes. If unset, the backend falls back to `JWT_SECRET`.

Apply `database/migrations/007_patient_checkin_identity.sql` after migrations `001`-`006` to every database before starting the updated backend. Older patient records are matched only when the phone, normalized full name, and exact date of birth are available; reception may need to capture identity details for older records that lack them.

Existing staff accounts receive IDs during migration `database/migrations/004_staff_login_ids.sql`, using their account-creation year and role at migration time. An assigned ID remains unchanged if the person's role later changes.

## Patient ticket access

Patients can look up a ticket using its sequential ticket number and the private 20-character code shown with the ticket after check-in. Ticket numbers alone are not sufficient for lookup. The code is derived from the ticket UUID and `JWT_SECRET`; changing that secret changes the code, and patients with an older ticket can still use its private UUID reference as a lookup key. Existing issued ticket numbers are not renumbered by the upgrade migration. Patient lookup and its SSE stream omit patient name and phone number. Ticket-number lookup is rate-limited through Redis.

For an existing database, apply `database/migrations/002_sequential_ticket_numbers.sql` once before starting the updated backend.

## Staff-assisted walk-in check-in

Receptionists and nurses can register walk-in patients from the staff dashboard for a free service. A phone number is optional when an NRC is provided; otherwise a phone number and exact date of birth are required to prevent duplicate active tickets. The ticket can be printed with a QR code that opens only its live status; the QR carries the ticket's private UUID reference, not patient details. Treat the printed ticket like a bearer credential. Paid services remain on the existing payment flow.

For an existing database, also apply `database/migrations/003_patient_phone_optional.sql` to allow walk-in patient records without a phone number.

Apply `database/migrations/005_staff_account_history.sql` after migrations `001`-`004` for every database before using permanent staff deletion. It stores attribution snapshots on audit and ticket records when their staff account links are removed.

The QR opens the app at `VITE_PUBLIC_APP_URL` with the ticket UUID in the URL fragment (not sent to the web server). Configure that frontend URL and `VITE_API_URL` to addresses reachable from patient phones; `localhost` only works on the computer running the app. The API's `FRONTEND_ORIGIN` must match the served frontend origin.

## API endpoints

- `POST /api/auth/staff/login` — validate registered staff credentials and establish a session.
- `GET /api/auth/staff/session` — return the current active staff profile.
- `POST /api/auth/staff/logout` — clear the session cookie.
- `POST /api/staff/intake` — authenticated receptionist/nurse/admin walk-in registration for free services; phone is optional.
- `GET /api/admin/staff` — list staff accounts; admin only.
- `POST /api/admin/staff` — create a staff account; admin only.
- `PATCH /api/admin/staff/:id` — edit a staff member's name, work phone, and role; admin only.
- `POST /api/admin/staff/:id/password-reset` — set a staff member's new password; admin only.
- `POST /api/admin/staff/:id/deactivate` — deactivate a staff account; admin only.
- `POST /api/admin/staff/:id/reactivate` — reactivate a staff account; admin only.
- `DELETE /api/admin/staff/:id` — permanently delete a staff account while retaining attributed history; admin only.
- `GET /api/admin/staff/attendance?date=YYYY-MM-DD&staffId=<uuid>` — view employee shifts and worked hours for a date; admin only.
- `PATCH /api/admin/staff/attendance/:shiftId` — correct shift times with an audit-logged reason; admin only.
- `GET /api/staff/attendance/current` — view the signed-in employee's current shift.
- `POST /api/staff/attendance/clock-in` — start or resume today's shift.
- `POST /api/staff/attendance/break/start` and `POST /api/staff/attendance/break/end` — record unpaid breaks.
- `POST /api/staff/attendance/clock-out` — explicitly end the current work shift.
- `POST /api/patient/tickets/lookup` — retrieve the limited patient ticket view using `ticketNumber` and `accessCode`.
- `GET /api/patient/tickets/:id` — retrieve the limited patient ticket view using its UUID reference.

Ticket numbers are assigned globally in issue order (`ZQ-1`, `ZQ-2`, ...). The counter is updated in the same transaction as ticket creation so rolled-back issuance does not consume a number.

The configured frontend origin must match `FRONTEND_ORIGIN` so credentialed requests are accepted.
