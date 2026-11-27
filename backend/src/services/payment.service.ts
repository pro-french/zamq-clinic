import { createHmac, timingSafeEqual } from "crypto";
import { Pool } from "pg";
import * as payments from "../repositories/payment.repository";
import { recordAudit } from "../repositories/audit.repository";
import {
  MobileMoneyProviderCode,
  PaymentProvider,
  PaymentWebhookProvider
} from "../providers/payment-provider.interface";
import { makeSimulatedWebhook } from "../providers/simulated.adapter";
import { createPaymentProviders } from "../providers/provider.factory";
import { env } from "../config/env";
import { pool } from "../config/db";
import { normalizeZambiaMsisdn } from "../providers/payment-provider.interface";
import { publishQueueEvent } from "./queue-events.service";
import { allocateTicketNumber } from "../repositories/ticket.repository";
import {
  ActivePatientTicketError,
  PatientPaymentPendingError,
  assertNoPendingCheckInClaim,
  findActiveTicketForPatient,
  findPatientIdentityKeys,
  lockPatientIdentityKeys,
  savePatientIdentityKeys
} from "./patient-identity.service";
import { getPatientIdentityKeys } from "../services/patient-identity.service";

type MobileProvider = Exclude<payments.PaymentProviderName, "CASH" | "INSURANCE">;

const providers: Record<MobileMoneyProviderCode, PaymentWebhookProvider> = createPaymentProviders(
  env.PAYMENT_MODE === "simulated" ? "simulated" : "live"
);

function getProvider(provider: payments.PaymentProviderName): PaymentWebhookProvider {
  if (provider === "CASH" || provider === "INSURANCE") {
    throw new PaymentWebhookError("Unsupported payment provider", 400);
  }
  return providers[provider];
}

export class PaymentWebhookError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = "PaymentWebhookError";
  }
}

export async function initiatePayment(input: {
  ticketId: string;
  provider: MobileProvider;
  amountZmw: number;
  phone: string;
  idempotencyKey: string;
  actorUserId?: string;
}) {
  const { payment, created } = await payments.createPayment(
    input.ticketId,
    input.provider,
    input.amountZmw,
    input.idempotencyKey
  );
  if (!created && (payment.provider_reference || payment.status !== "PENDING")) return payment;

  const initiated = await getProvider(input.provider).initiateCollection({
    idempotencyKey: input.idempotencyKey,
    phoneNumber: input.phone,
    amountZmw: input.amountZmw,
    currency: "ZMW",
    reference: payment.id,
    callbackUrl: `${env.PAYMENT_WEBHOOK_URL.replace(/\/$/, "")}/${input.provider}`
  });

  if (initiated.provider !== input.provider) {
    throw new Error("Payment provider response did not match the requested provider");
  }
  const updated = await payments.updatePaymentStatus(payment.id, initiated.status, initiated.providerRef);
  await recordAudit({
    actorUserId: input.actorUserId,
    action: "payment.initiated",
    entityType: "payment",
    entityId: payment.id,
    details: { provider: input.provider }
  });
  return updated;
}

export async function getPayment(id: string) {
  return payments.findPayment(id);
}

export async function reconcilePayment(payment: payments.PaymentRow): Promise<void> {
  if (!payment.provider_reference || payment.provider === "CASH" || payment.provider === "INSURANCE") return;
  if (!payment.ticket_id) {
    if (payment.status === "SUCCESSFUL") {
      await paymentService.confirmPaymentAndIssueTicket({
        provider: payment.provider,
        providerRef: payment.provider_reference,
        status: "SUCCESSFUL"
      });
      return;
    }
    if (payment.status !== "PENDING") return;
    await paymentService.pollAndVerifyTransaction({
      provider: payment.provider,
      providerRef: payment.provider_reference
    });
    return;
  }
  if (payment.status !== "PENDING") return;
  const status = await getProvider(payment.provider).verifyTransaction(payment.provider_reference);
  if (status !== "PENDING") {
    await payments.updatePaymentStatus(payment.id, status);
  }
}

export async function handlePaymentWebhook(
  provider: MobileProvider,
  rawBody: Buffer,
  signature: string
) {
  const adapter = getProvider(provider);
  if (!adapter.verifyWebhook(rawBody, signature)) {
    throw new PaymentWebhookError("Invalid webhook signature", 401);
  }

  let event;
  try {
    event = adapter.parseWebhook(rawBody);
  } catch (error) {
    throw new PaymentWebhookError(error instanceof Error ? error.message : "Invalid webhook payload", 400);
  }

  const payment = await payments.findPaymentByProviderReference(event.providerRef);
  if (!payment) throw new PaymentWebhookError("Payment reference not found", 404);
  if (payment.provider !== provider) throw new PaymentWebhookError("Provider does not match payment", 400);
  if (payment.status !== "PENDING") return payment;

  const updated = await payments.updatePaymentStatus(payment.id, event.status);
  return updated ?? payments.findPayment(payment.id);
}

export async function simulatePaymentWebhook(id: string) {
  if (env.PAYMENT_MODE !== "simulated") {
    throw new PaymentWebhookError("Simulated callbacks are only available in simulated mode", 404);
  }
  const payment = await payments.findPayment(id);
  if (!payment?.provider_reference) throw new PaymentWebhookError("Pending payment not found", 404);
  if (payment.provider === "CASH" || payment.provider === "INSURANCE") {
    throw new PaymentWebhookError("This payment does not use a mobile provider", 400);
  }
  const status = await getProvider(payment.provider).verifyTransaction(payment.provider_reference);
  const webhook = makeSimulatedWebhook(payment.provider_reference, status);
  return handlePaymentWebhook(payment.provider, webhook.rawBody, webhook.signature);
}

export interface InitiateCheckInPaymentInput {
  patientId: string;
  serviceId: string;
  phoneNumber: string;
  amountZmw: number;
  provider: MobileMoneyProviderCode;
  idempotencyKey: string;
}

export interface IssuedTicketSummary {
  ticketId: string;
  ticketNumber: string;
  serviceId: string;
  priorityTier: number;
  status: string;
}

export class PaymentService {
  constructor(
    private readonly db: Pool,
    private readonly mobileProviders: Record<MobileMoneyProviderCode, PaymentProvider>,
    private readonly onTicketActivated?: (ticket: IssuedTicketSummary) => void
  ) {}

  async initiateMobileMoneyPayment(input: InitiateCheckInPaymentInput) {
    const adapter = this.mobileProviders[input.provider];
    if (!adapter) throw new Error(`Unsupported mobile money provider: ${input.provider}`);

    const client = await this.db.connect();
    let paymentId = "";
    let isNewPayment = false;
    let initiated: Awaited<ReturnType<PaymentProvider["initiateCollection"]>> | undefined;
    try {
      await client.query("BEGIN");

      const context = await client.query<{
        phone_number: string | null;
        full_name: string;
        date_of_birth: string | null;
        fee_zmw: number;
        code: string;
      }>(
        `SELECT p.phone_number, p.full_name, p.date_of_birth,
                s.fee_zmw::float8 AS fee_zmw, s.code
         FROM patients p
         CROSS JOIN services s
         WHERE p.patient_id = $1 AND s.service_id = $2 AND s.is_active = TRUE
         FOR SHARE OF s`,
        [input.patientId, input.serviceId]
      );
      const patientService = context.rows[0];
      if (!patientService) throw new Error("Patient or active service not found");
      if (!patientService.phone_number) {
        const error = new Error("A registered phone number is required for mobile money payment");
        error.name = "PatientPhoneRequiredError";
        throw error;
      }
      if (normalizeZambiaMsisdn(patientService.phone_number) !== normalizeZambiaMsisdn(input.phoneNumber)) {
        throw new Error("Payment phone number must match the patient's registered phone");
      }
      if (Math.round(patientService.fee_zmw * 100) !== Math.round(input.amountZmw * 100)) {
        throw new Error("Payment amount does not match the service fee");
      }
      let identityKeys = await findPatientIdentityKeys(client, input.patientId);
      if (!identityKeys.length) {
        if (!patientService.date_of_birth) {
          throw new Error("Patient identity details need to be updated at reception before payment.");
        }
        identityKeys = getPatientIdentityKeys({
          fullName: patientService.full_name,
          phone: patientService.phone_number,
          dateOfBirth: patientService.date_of_birth.slice(0, 10)
        });
      }
      await lockPatientIdentityKeys(client, identityKeys);
      await savePatientIdentityKeys(client, input.patientId, identityKeys);
      const activeTicket = await findActiveTicketForPatient(client, input.patientId);
      if (activeTicket) throw new ActivePatientTicketError(activeTicket);

      const inserted = await client.query<{ payment_id: string }>(
        `INSERT INTO payments (idempotency_key, provider, amount_zmw, status)
         VALUES ($1, $2, $3, 'PENDING')
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING payment_id`,
        [input.idempotencyKey, input.provider, patientService.fee_zmw]
      );

      isNewPayment = inserted.rows.length > 0;
      if (isNewPayment) {
        paymentId = inserted.rows[0].payment_id;
        await client.query(
          `INSERT INTO payment_intents (payment_id, patient_id, service_id)
           VALUES ($1, $2, $3)`,
          [paymentId, input.patientId, input.serviceId]
        );
      } else {
        const existing = await client.query<{
          payment_id: string;
          provider: MobileMoneyProviderCode;
          status: payments.PaymentStatus;
          external_ref: string | null;
          amount_zmw: number;
          patient_id: string | null;
          service_id: string | null;
        }>(
          `SELECT p.payment_id, p.provider, p.status, p.external_ref,
                  p.amount_zmw::float8 AS amount_zmw, i.patient_id, i.service_id
           FROM payments p
           LEFT JOIN payment_intents i ON i.payment_id = p.payment_id
           WHERE p.idempotency_key = $1
           FOR UPDATE OF p`,
          [input.idempotencyKey]
        );
        const payment = existing.rows[0];
        if (!payment) throw new Error("Unable to resolve payment idempotency key");
        if (
          payment.provider !== input.provider ||
          payment.patient_id !== input.patientId ||
          payment.service_id !== input.serviceId ||
          Math.round(payment.amount_zmw * 100) !== Math.round(patientService.fee_zmw * 100)
        ) {
          const error = new Error("Idempotency key was already used with different payment details");
          error.name = "IdempotencyConflictError";
          throw error;
        }
        paymentId = payment.payment_id;
        if (payment.external_ref || payment.status !== "PENDING") {
          await client.query("COMMIT");
          return {
            paymentId,
            providerRef: payment.external_ref,
            status: payment.status,
            reused: true
          };
        }
        isNewPayment = false;
      }

      await assertNoPendingCheckInClaim(client, identityKeys, paymentId);
      for (const identityKey of identityKeys) {
        await client.query(
          `INSERT INTO patient_checkin_claims (identity_hash, patient_id, payment_id)
           VALUES ($1, $2, $3)
           ON CONFLICT (identity_hash) DO NOTHING`,
          [identityKey.hash, input.patientId, paymentId]
        );
      }
      const claims = await client.query<{ payment_id: string }>(
        `SELECT payment_id FROM patient_checkin_claims
         WHERE identity_hash = ANY($1::VARCHAR[])`,
        [identityKeys.map((key) => key.hash)]
      );
      if (claims.rows.some((claim) => claim.payment_id !== paymentId) ||
          claims.rows.length !== identityKeys.length) {
        throw new PatientPaymentPendingError();
      }

      initiated = await adapter.initiateCollection({
        idempotencyKey: input.idempotencyKey,
        phoneNumber: normalizeZambiaMsisdn(patientService.phone_number),
        amountZmw: patientService.fee_zmw,
        currency: "ZMW",
        reference: `ZAMQ-${paymentId.slice(0, 8).toUpperCase()}`,
        callbackUrl: `${env.PAYMENT_WEBHOOK_URL.replace(/\/$/, "")}/${input.provider}`
      });
      if (initiated.provider !== input.provider) {
        throw new Error("Payment provider response did not match the requested provider");
      }

      await client.query(
        `UPDATE payments
         SET external_ref = $1, status = $2::payment_status,
             verified_at = CASE WHEN $2 IN ('SUCCESSFUL', 'FAILED') THEN NOW() ELSE verified_at END
         WHERE payment_id = $3`,
        [initiated.providerRef, initiated.status, paymentId]
      );
      await client.query(
        `INSERT INTO audit_logs (entity_type, entity_id, action, new_value)
         VALUES ('payment', $1, 'payment.initiated', $2)`,
        [paymentId, { provider: input.provider, serviceId: input.serviceId }]
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    if (!initiated) throw new Error("Payment provider did not return an initiation result");
    const result = {
      paymentId,
      providerRef: initiated.providerRef,
      status: initiated.status,
      reused: !isNewPayment
    };
    if (initiated.status === "SUCCESSFUL") {
      const settlement = await this.confirmPaymentAndIssueTicket({
        provider: input.provider,
        providerRef: initiated.providerRef,
        status: "SUCCESSFUL"
      });
      return { ...result, ticket: settlement.ticket };
    }
    return result;
  }

  async confirmPaymentAndIssueTicket(params: {
    provider: MobileMoneyProviderCode;
    providerRef: string;
    status: "SUCCESSFUL" | "FAILED";
  }): Promise<{ alreadyProcessed: boolean; paymentStatus: string; ticket?: IssuedTicketSummary }> {
    const client = await this.db.connect();
    let activatedTicket: IssuedTicketSummary | undefined;

    try {
      await client.query("BEGIN");
      const paymentResult = await client.query<{
        payment_id: string;
        status: payments.PaymentStatus;
        patient_id: string;
        service_id: string;
      }>(
        `SELECT p.payment_id, p.status, i.patient_id, i.service_id
         FROM payments p
         JOIN payment_intents i ON i.payment_id = p.payment_id
         WHERE p.external_ref = $1 AND p.provider = $2
         FOR UPDATE OF p`,
        [params.providerRef, params.provider]
      );
      const payment = paymentResult.rows[0];
      if (!payment) throw new Error(`Payment not found for providerRef=${params.providerRef}`);

      const existingTicket = await client.query<{
        ticket_id: string;
        ticket_number: string;
        service_id: string;
        priority_tier: number;
        status: string;
      }>(
        `SELECT ticket_id, ticket_number, service_id, priority_tier, status
         FROM queue_tickets WHERE payment_id = $1`,
        [payment.payment_id]
      );
      if (existingTicket.rows[0]) {
        const row = existingTicket.rows[0];
        await client.query("DELETE FROM patient_checkin_claims WHERE payment_id = $1", [payment.payment_id]);
        await client.query("COMMIT");
        return {
          alreadyProcessed: true,
          paymentStatus: payment.status,
          ticket: {
            ticketId: row.ticket_id,
            ticketNumber: row.ticket_number,
            serviceId: row.service_id,
            priorityTier: row.priority_tier,
            status: row.status
          }
        };
      }

      if (params.status === "FAILED" && payment.status !== "SUCCESSFUL") {
        await client.query(
          `UPDATE payments SET status = 'FAILED', verified_at = NOW()
           WHERE payment_id = $1`,
          [payment.payment_id]
        );
        await client.query("COMMIT");
        return {
          alreadyProcessed: payment.status === "FAILED",
          paymentStatus: "FAILED"
        };
      }

      const identityKeys = await findPatientIdentityKeys(client, payment.patient_id);
      if (identityKeys.length) {
        await lockPatientIdentityKeys(client, identityKeys);
        const activeTicket = await findActiveTicketForPatient(client, payment.patient_id);
        if (activeTicket) throw new ActivePatientTicketError(activeTicket);
        await assertNoPendingCheckInClaim(client, identityKeys, payment.payment_id);
      }
      await client.query(
        `UPDATE payments SET status = 'SUCCESSFUL', verified_at = COALESCE(verified_at, NOW())
         WHERE payment_id = $1`,
        [payment.payment_id]
      );
      const ticketNumber = await allocateTicketNumber(client);
      const ticketResult = await client.query<{
        ticket_id: string;
        ticket_number: string;
        service_id: string;
        priority_tier: number;
        status: string;
      }>(
        `INSERT INTO queue_tickets (ticket_number, patient_id, service_id, payment_id, priority_tier, status)
         VALUES ($1, $2, $3, $4, 3, 'WAITING')
         RETURNING ticket_id, ticket_number, service_id, priority_tier, status`,
        [ticketNumber, payment.patient_id, payment.service_id, payment.payment_id]
      );
      const row = ticketResult.rows[0];
      await client.query("DELETE FROM patient_checkin_claims WHERE payment_id = $1", [payment.payment_id]);
      activatedTicket = {
        ticketId: row.ticket_id,
        ticketNumber: row.ticket_number,
        serviceId: row.service_id,
        priorityTier: row.priority_tier,
        status: row.status
      };
      await client.query(
        `INSERT INTO audit_logs (entity_type, entity_id, action, new_value)
         VALUES ('payment', $1, 'payment.ticket_issued', $2)`,
        [payment.payment_id, { ticketId: row.ticket_id, ticketNumber: row.ticket_number }]
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    if (activatedTicket) this.onTicketActivated?.(activatedTicket);
    return {
      alreadyProcessed: false,
      paymentStatus: "SUCCESSFUL",
      ticket: activatedTicket
    };
  }

  async pollAndVerifyTransaction(params: {
    provider: MobileMoneyProviderCode;
    providerRef: string;
  }) {
    const adapter = this.mobileProviders[params.provider];
    if (!adapter) throw new Error(`Unsupported mobile money provider: ${params.provider}`);
    const status = await adapter.verifyTransaction(params.providerRef);
    if (status === "PENDING") return { paymentStatus: "PENDING" as const };
    return this.confirmPaymentAndIssueTicket({ ...params, status });
  }

  async simulatePaymentCallback(paymentId: string) {
    if (env.PAYMENT_MODE !== "simulated") {
      throw new PaymentWebhookError("Simulated callbacks are only available in simulated mode", 404);
    }
    const result = await this.db.query<{
      provider: MobileMoneyProviderCode;
      external_ref: string | null;
    }>(
      `SELECT provider, external_ref FROM payments
       WHERE payment_id = $1 AND provider IN ('MTN_MOMO', 'AIRTEL_MONEY', 'ZAMTEL_KWACHA')`,
      [paymentId]
    );
    const payment = result.rows[0];
    if (!payment?.external_ref) {
      throw new PaymentWebhookError("Payment reference not found", 404);
    }
    const adapter = this.mobileProviders[payment.provider];
    const status = await adapter.verifyTransaction(payment.external_ref);
    if (status === "PENDING") return { paymentStatus: "PENDING" as const };

    const webhook = makeSimulatedWebhook(payment.external_ref, status);
    if (!verifyWebhookHmac(webhook.rawBody, webhook.signature, env.WEBHOOK_SIGNING_SECRET)) {
      throw new PaymentWebhookError("Simulated webhook signature validation failed", 500);
    }
    return this.confirmPaymentAndIssueTicket({
      provider: payment.provider,
      providerRef: payment.external_ref,
      status
    });
  }
}

export function verifyWebhookHmac(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  secret: string
): boolean {
  if (!signatureHeader || !secret) return false;
  const signature = signatureHeader.startsWith("sha256=") ? signatureHeader.slice(7) : signatureHeader;
  if (!/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  const actual = Buffer.from(signature, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export const paymentService = new PaymentService(
  pool,
  providers,
  (ticket) => publishQueueEvent({
    event: "ticket.issued",
    ticketId: ticket.ticketId,
    serviceId: ticket.serviceId,
    ticketNumber: ticket.ticketNumber,
    payload: ticket
  }, { type: "ticket.created", ticketId: ticket.ticketId })
);
