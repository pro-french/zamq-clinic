import { PoolClient } from "pg";
import {
  createPatientIdentityKeys,
  PatientIdentityInput,
  PatientIdentityKey
} from "../utils/patient-identity";

const activeTicketStatuses = ["WAITING", "CALLED", "IN_CONSULTATION", "SKIPPED"];

export class ActivePatientTicketError extends Error {
  constructor(readonly ticket: Record<string, unknown>) {
    super("This patient already has an active clinic ticket.");
    this.name = "ActivePatientTicketError";
  }
}

export class PatientPaymentPendingError extends Error {
  constructor() {
    super("A payment is already pending for this patient. Complete or check that payment before starting another check-in.");
    this.name = "PatientPaymentPendingError";
  }
}

export class PatientIdentityConflictError extends Error {
  constructor() {
    super("These identity details match more than one patient record. Ask reception to review the records before continuing.");
    this.name = "PatientIdentityConflictError";
  }
}

export async function lockPatientIdentityKeys(
  client: PoolClient,
  keys: PatientIdentityKey[]
): Promise<void> {
  for (const key of [...new Set(keys.map((item) => item.hash))].sort()) {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [key]);
  }
}

async function findExistingPatientIds(
  client: PoolClient,
  input: PatientIdentityInput,
  keys: PatientIdentityKey[]
): Promise<{ keyedPatientId: string | null; legacyPatientIds: string[] }> {
  const hashes = keys.map((key) => key.hash);
  const candidates = await client.query<{ patient_id: string }>(
    `SELECT DISTINCT patient_id
     FROM patient_identity_keys
     WHERE identity_hash = ANY($1::VARCHAR[])`,
    [hashes]
  );
  const keyedPatientIds = new Set(candidates.rows.map((row) => row.patient_id));
  if (keyedPatientIds.size > 1) throw new PatientIdentityConflictError();

  const legacyPatientIds = new Set<string>();
  if (input.phone && input.dateOfBirth) {
    const legacy = await client.query<{ patient_id: string }>(
      `SELECT patient_id
       FROM patients
       WHERE phone_number = $1
         AND lower(regexp_replace(trim(full_name), '\\s+', ' ', 'g')) =
             lower(regexp_replace(trim($2), '\\s+', ' ', 'g'))
         AND date_of_birth = $3::DATE
       ORDER BY created_at`,
      [input.phone, input.fullName, input.dateOfBirth]
    );
    legacy.rows.forEach((row) => legacyPatientIds.add(row.patient_id));
  }
  return {
    keyedPatientId: [...keyedPatientIds][0] ?? null,
    legacyPatientIds: [...legacyPatientIds]
  };
}

export async function findActiveTicketForPatient(
  client: PoolClient,
  patientId: string
): Promise<Record<string, unknown> | null> {
  const result = await client.query(
    `SELECT ticket.ticket_id AS id, ticket.ticket_number, ticket.patient_id, ticket.service_id,
            patient.full_name AS patient_name, service.name AS service_name,
            lower(ticket.status::TEXT) AS status, ticket.issued_at AS created_at
     FROM queue_tickets AS ticket
     JOIN patients AS patient ON patient.patient_id = ticket.patient_id
     JOIN services AS service ON service.service_id = ticket.service_id
     WHERE ticket.patient_id = $1 AND ticket.status = ANY($2::ticket_status[])
     ORDER BY ticket.issued_at
     LIMIT 1
     FOR UPDATE OF ticket`,
    [patientId, activeTicketStatuses]
  );
  return result.rows[0] ?? null;
}

export async function assertNoPendingCheckInClaim(
  client: PoolClient,
  keys: PatientIdentityKey[],
  allowedPaymentId?: string
): Promise<void> {
  const result = await client.query<{ payment_id: string }>(
    `SELECT payment_id
     FROM patient_checkin_claims
     WHERE identity_hash = ANY($1::VARCHAR[])
     LIMIT 1
     FOR UPDATE`,
    [keys.map((key) => key.hash)]
  );
  if (result.rows[0] && result.rows[0].payment_id !== allowedPaymentId) {
    throw new PatientPaymentPendingError();
  }
}

export async function savePatientIdentityKeys(
  client: PoolClient,
  patientId: string,
  keys: PatientIdentityKey[]
): Promise<void> {
  for (const key of keys) {
    await client.query(
      `INSERT INTO patient_identity_keys (identity_hash, identity_type, patient_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (identity_hash) DO NOTHING`,
      [key.hash, key.type, patientId]
    );
  }
  const owners = await client.query<{ patient_id: string }>(
    `SELECT DISTINCT patient_id
     FROM patient_identity_keys
     WHERE identity_hash = ANY($1::VARCHAR[])`,
    [keys.map((key) => key.hash)]
  );
  if (owners.rows.some((owner) => owner.patient_id !== patientId)) {
    throw new PatientIdentityConflictError();
  }
}

export async function findPatientIdentityKeys(
  client: PoolClient,
  patientId: string
): Promise<PatientIdentityKey[]> {
  const result = await client.query<{
    hash: string;
    type: "NRC" | "PHONE_DOB";
  }>(
    `SELECT identity_hash AS hash, identity_type AS type
     FROM patient_identity_keys
     WHERE patient_id = $1
     ORDER BY identity_hash`,
    [patientId]
  );
  return result.rows;
}

export async function findMatchingPatientAndTicket(
  client: PoolClient,
  input: PatientIdentityInput,
  keys: PatientIdentityKey[]
): Promise<{
  patientId: string | null;
  activeTicket: Record<string, unknown> | null;
}> {
  const matches = await findExistingPatientIds(client, input, keys);
  const patientIds = matches.keyedPatientId
    ? [matches.keyedPatientId]
    : matches.legacyPatientIds;
  for (const patientId of patientIds) {
    const activeTicket = await findActiveTicketForPatient(client, patientId);
    if (activeTicket) return { patientId, activeTicket };
  }
  return { patientId: patientIds[0] ?? null, activeTicket: null };
}

export async function createOrUpdatePatient(
  client: PoolClient,
  input: PatientIdentityInput,
  keys: PatientIdentityKey[],
  existingPatientId: string | null
): Promise<string> {
  let patientId = existingPatientId;
  if (patientId) {
    await client.query(
      `UPDATE patients
       SET full_name = $2,
           phone_number = COALESCE($3, phone_number),
           date_of_birth = COALESCE($4::DATE, date_of_birth),
           year_of_birth = COALESCE($5::SMALLINT, year_of_birth)
       WHERE patient_id = $1`,
      [
        patientId,
        input.fullName,
        input.phone ?? null,
        input.dateOfBirth ?? null,
        input.dateOfBirth ? Number(input.dateOfBirth.slice(0, 4)) : null
      ]
    );
  } else {
    const result = await client.query<{ patient_id: string }>(
      `INSERT INTO patients (full_name, phone_number, year_of_birth, date_of_birth)
       VALUES ($1, $2, $3, $4)
       RETURNING patient_id`,
      [
        input.fullName,
        input.phone ?? null,
        input.dateOfBirth ? Number(input.dateOfBirth.slice(0, 4)) : null,
        input.dateOfBirth ?? null
      ]
    );
    patientId = result.rows[0].patient_id;
  }
  await savePatientIdentityKeys(client, patientId, keys);
  return patientId;
}

export function getPatientIdentityKeys(input: PatientIdentityInput): PatientIdentityKey[] {
  return createPatientIdentityKeys(input);
}
