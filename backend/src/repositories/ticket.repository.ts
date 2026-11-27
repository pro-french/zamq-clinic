import { Pool, PoolClient } from "pg";
import { pool } from "../config/db";
import {
  assertNoPendingCheckInClaim,
  createOrUpdatePatient,
  findMatchingPatientAndTicket,
  getPatientIdentityKeys,
  lockPatientIdentityKeys,
  savePatientIdentityKeys
} from "../services/patient-identity.service";
import { PatientIdentityInput } from "../utils/patient-identity";

export type TicketStatus =
  | "waiting"
  | "called"
  | "in_consultation"
  | "skipped"
  | "completed"
  | "transferred"
  | "cancelled";

export interface TicketRow {
  id: string;
  ticket_number: string;
  patient_id: string;
  service_id: string;
  patient_name: string;
  service_name: string;
  status: TicketStatus;
  created_at: Date;
  already_active?: boolean;
}

export interface PatientTicketRow {
  id: string;
  ticket_number: string;
  service_id: string;
  service_name: string;
  status: TicketStatus;
  created_at: Date;
}

export interface CalledTicket {
  ticket_id: string;
  ticket_number: string;
  priority_tier: number;
  patient_id: string;
}

export async function allocateTicketNumber(client: PoolClient): Promise<string> {
  const result = await client.query<{ last_number: string }>(
    `UPDATE queue_ticket_number_counter
     SET last_number = last_number + 1
     WHERE counter_key = TRUE
     RETURNING last_number`
  );
  const lastNumber = result.rows[0]?.last_number;
  if (!lastNumber) throw new Error("Ticket number counter is not initialized");
  return `ZQ-${lastNumber}`;
}

export class TicketRepository {
  constructor(private readonly db: Pool) {}

  async callNextTicket(serviceId: string, doctorId: string): Promise<CalledTicket | null> {
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query<CalledTicket>(
        `WITH next_ticket AS (
           SELECT ticket_id
           FROM queue_tickets
           WHERE service_id = $1 AND status = 'WAITING'
           ORDER BY priority_tier ASC, issued_at ASC
           LIMIT 1
           FOR UPDATE SKIP LOCKED
         )
         UPDATE queue_tickets AS queued
         SET status = 'CALLED', assigned_doctor_id = $2, called_at = NOW()
         FROM next_ticket
         WHERE queued.ticket_id = next_ticket.ticket_id
         RETURNING queued.ticket_id, queued.ticket_number,
                   queued.priority_tier, queued.patient_id`,
        [serviceId, doctorId]
      );
      await client.query("COMMIT");
      return result.rows[0] ?? null;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}

const databaseStatuses: Record<Exclude<TicketStatus, "waiting">, string> = {
  called: "CALLED",
  in_consultation: "IN_CONSULTATION",
  skipped: "SKIPPED",
  completed: "COMPLETED",
  transferred: "TRANSFERRED",
  cancelled: "CANCELLED"
};

async function selectTicket(queryable: Pick<typeof pool, "query">, id: string): Promise<TicketRow | null> {
  const result = await queryable.query<TicketRow>(
    `SELECT t.ticket_id AS id, t.ticket_number, t.patient_id, t.service_id,
            p.full_name AS patient_name, s.name AS service_name,
            LOWER(t.status::text) AS status, t.issued_at AS created_at
     FROM queue_tickets t
     JOIN patients p ON p.patient_id = t.patient_id
     JOIN services s ON s.service_id = t.service_id
     WHERE t.ticket_id = $1`,
    [id]
  );
  return result.rows[0] ?? null;
}

export async function createTicket(input: PatientIdentityInput & {
  yearOfBirth?: number;
  serviceId: string;
}): Promise<TicketRow> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const service = await client.query<{ fee_zmw: number }>(
      `SELECT fee_zmw::float8 AS fee_zmw
       FROM services
       WHERE service_id = $1 AND is_active = TRUE
       FOR SHARE`,
      [input.serviceId]
    );
    if (!service.rows[0]) {
      const error = new Error("Active service not found");
      error.name = "ServiceNotFoundError";
      throw error;
    }
    if (service.rows[0].fee_zmw > 0) {
      const error = new Error("Payment is required before a ticket can be issued");
      error.name = "PaymentRequiredError";
      throw error;
    }

    const identityKeys = getPatientIdentityKeys(input);
    await lockPatientIdentityKeys(client, identityKeys);
    const matched = await findMatchingPatientAndTicket(client, input, identityKeys);
    if (matched.activeTicket) {
      await assertNoPendingCheckInClaim(client, identityKeys);
      if (matched.patientId) await savePatientIdentityKeys(client, matched.patientId, identityKeys);
      await client.query("COMMIT");
      return { ...matched.activeTicket, already_active: true } as TicketRow;
    }
    await assertNoPendingCheckInClaim(client, identityKeys);
    const patientId = await createOrUpdatePatient(client, input, identityKeys, matched.patientId);
    const ticketNumber = await allocateTicketNumber(client);
    const ticket = await client.query<{ ticket_id: string }>(
      `INSERT INTO queue_tickets (ticket_number, patient_id, service_id)
       VALUES ($1, $2, $3) RETURNING ticket_id`,
      [ticketNumber, patientId, input.serviceId]
    );
    const created = await selectTicket(client, ticket.rows[0].ticket_id);
    if (!created) throw new Error("Created ticket could not be read");
    await client.query("COMMIT");
    return created;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function listActiveTickets(): Promise<TicketRow[]> {
  const result = await pool.query<TicketRow>(
    `SELECT t.ticket_id AS id, t.ticket_number, t.patient_id, t.service_id,
            p.full_name AS patient_name, s.name AS service_name,
            LOWER(t.status::text) AS status, t.issued_at AS created_at
     FROM queue_tickets t
     JOIN patients p ON p.patient_id = t.patient_id
     JOIN services s ON s.service_id = t.service_id
     WHERE t.status IN ('WAITING', 'CALLED', 'IN_CONSULTATION', 'SKIPPED')
     ORDER BY t.service_id, t.priority_tier ASC, t.issued_at ASC`
  );
  return result.rows;
}

export async function updateTicketStatus(id: string, status: Exclude<TicketStatus, "waiting">) {
  const result = await pool.query<{ ticket_id: string }>(
    `UPDATE queue_tickets
     SET status = $2::ticket_status,
         called_at = CASE WHEN $2 = 'CALLED' THEN now() ELSE called_at END,
         completed_at = CASE WHEN $2 = 'COMPLETED' THEN now() ELSE completed_at END
     WHERE ticket_id = $1 AND status IN ('WAITING', 'CALLED', 'IN_CONSULTATION', 'SKIPPED')
     RETURNING ticket_id`,
    [id, databaseStatuses[status]]
  );
  if (!result.rows[0]) return null;
  return selectTicket(pool, result.rows[0].ticket_id);
}

export async function getTicketById(id: string): Promise<TicketRow | null> {
  return selectTicket(pool, id);
}

export async function getPatientTicketById(id: string): Promise<PatientTicketRow | null> {
  const result = await pool.query<PatientTicketRow>(
    `SELECT t.ticket_id AS id, t.ticket_number, t.service_id, s.name AS service_name,
            LOWER(t.status::text) AS status, t.issued_at AS created_at
     FROM queue_tickets t
     JOIN services s ON s.service_id = t.service_id
     WHERE t.ticket_id = $1`,
    [id]
  );
  return result.rows[0] ?? null;
}

export async function getPatientTicketByNumber(ticketNumber: string): Promise<PatientTicketRow | null> {
  const result = await pool.query<PatientTicketRow>(
    `SELECT t.ticket_id AS id, t.ticket_number, t.service_id, s.name AS service_name,
            LOWER(t.status::text) AS status, t.issued_at AS created_at
     FROM queue_tickets t
     JOIN services s ON s.service_id = t.service_id
     WHERE UPPER(t.ticket_number) = UPPER($1)`,
    [ticketNumber]
  );
  return result.rows[0] ?? null;
}

export async function getTicketByNumber(ticketNumber: string): Promise<TicketRow | null> {
  const result = await pool.query<{ id: string }>(
    `SELECT ticket_id AS id
     FROM queue_tickets
     WHERE UPPER(ticket_number) = UPPER($1)`,
    [ticketNumber]
  );
  const ticketId = result.rows[0]?.id;
  return ticketId ? selectTicket(pool, ticketId) : null;
}
