import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { pool } from "../config/db";
import { checkIn } from "../services/queue.service";
import {
  PatientIdentityConflictError,
  PatientPaymentPendingError,
  createOrUpdatePatient,
  findMatchingPatientAndTicket,
  lockPatientIdentityKeys,
  getPatientIdentityKeys,
  savePatientIdentityKeys
} from "../services/patient-identity.service";
import { createTicketLookupCode } from "../utils/ticket-lookup";
import {
  nrcSchema,
  optionalPatientPhoneSchema,
  patientDateOfBirthSchema
} from "../utils/patient-identity";
import { zambianPhoneSchema } from "../utils/phone";

const intakeIdentitySchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  phone: optionalPatientPhoneSchema,
  nrc: nrcSchema.optional(),
  dateOfBirth: patientDateOfBirthSchema.optional(),
  yearOfBirth: z.number().int().min(1900).max(new Date().getFullYear()).optional(),
});

export const intakeSchema = intakeIdentitySchema.extend({
  serviceId: z.string().uuid()
}).refine(
  (value) => Boolean(value.nrc || (value.phone && value.dateOfBirth)),
  { message: "Provide an NRC or a patient/guardian phone number and date of birth.", path: ["nrc"] }
);

export const patientSchema = intakeIdentitySchema.extend({
  phone: zambianPhoneSchema
}).refine(
  (value) => Boolean(value.nrc || value.dateOfBirth),
  { message: "A date of birth is required when no NRC is provided.", path: ["dateOfBirth"] }
);

export const staffIntakeSchema = intakeIdentitySchema.extend({
  serviceId: z.string().uuid()
}).refine(
  (value) => Boolean(value.nrc || (value.phone && value.dateOfBirth)),
  { message: "Provide an NRC or a patient/guardian phone number and date of birth.", path: ["nrc"] }
);

export async function createPatient(req: Request, res: Response, next: NextFunction): Promise<void> {
  const input = req.body as z.infer<typeof patientSchema>;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const keys = getPatientIdentityKeys(input);
    await lockPatientIdentityKeys(client, keys);
    const match = await findMatchingPatientAndTicket(client, input, keys);
    if (match.activeTicket) {
      if (match.patientId) await savePatientIdentityKeys(client, match.patientId, keys);
      await client.query("COMMIT");
      const ticket = match.activeTicket;
      res.status(409).json({
        error: `You already have active ticket ${String(ticket.ticket_number)}.`,
        existingTicket: {
          ...ticket,
          patient_lookup_code: createTicketLookupCode(String(ticket.id))
        }
      });
      return;
    }

    const claimed = await client.query(
      `SELECT 1 FROM patient_checkin_claims
       WHERE identity_hash = ANY($1::VARCHAR[])
       LIMIT 1`,
      [keys.map((key) => key.hash)]
    );
    if (claimed.rows[0]) {
      await client.query("ROLLBACK");
      res.status(409).json({
        error: "A payment is already pending for this patient. Complete or check that payment before starting another check-in."
      });
      return;
    }

    const patientId = await createOrUpdatePatient(client, input, keys, match.patientId);
    const result = await client.query<{ patient_id: string; full_name: string; phone_number: string }>(
      `SELECT patient_id, full_name, phone_number FROM patients WHERE patient_id = $1`,
      [patientId]
    );
    await client.query("COMMIT");
    res.status(200).json(result.rows[0]);
  } catch (error) {
    await client.query("ROLLBACK");
    if (error instanceof PatientIdentityConflictError) {
      res.status(409).json({ error: error.message });
      return;
    }
    if (error instanceof PatientPaymentPendingError) {
      res.status(409).json({ error: error.message });
      return;
    }
    next(error);
  } finally {
    client.release();
  }
}

export async function listServices(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const result = await pool.query(
      `SELECT service_id AS id, code, name, fee_zmw::float8 AS fee_zmw,
              avg_duration_mins::float8 AS avg_duration_mins
       FROM services WHERE is_active = TRUE ORDER BY name`
    );
    res.json(result.rows);
  } catch (error) {
    next(error);
  }
}

export async function createIntake(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const ticket = await checkIn(req.body);
    res.status(ticket.already_active ? 200 : 201).json(ticket);
  } catch (error) {
    if (error instanceof Error && error.name === "PaymentRequiredError") {
      res.status(402).json({ error: error.message });
      return;
    }
    if (error instanceof Error && error.name === "ServiceNotFoundError") {
      res.status(404).json({ error: error.message });
      return;
    }
    if (error instanceof PatientPaymentPendingError || error instanceof PatientIdentityConflictError) {
      res.status(409).json({ error: error.message });
      return;
    }
    next(error);
  }
}

export async function createStaffIntake(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const ticket = await checkIn(req.body);
    res.status(ticket.already_active ? 200 : 201).json(ticket);
  } catch (error) {
    if (error instanceof Error && error.name === "PaymentRequiredError") {
      res.status(402).json({ error: "Staff-assisted registration is currently available for free services only." });
      return;
    }
    if (error instanceof Error && error.name === "ServiceNotFoundError") {
      res.status(404).json({ error: error.message });
      return;
    }
    if (error instanceof PatientPaymentPendingError || error instanceof PatientIdentityConflictError) {
      res.status(409).json({ error: error.message });
      return;
    }
    next(error);
  }
}
