import { pool } from "../config/db";

export type PaymentProviderName =
  | "MTN_MOMO"
  | "AIRTEL_MONEY"
  | "ZAMTEL_KWACHA"
  | "CASH"
  | "INSURANCE";
export type PaymentStatus = "PENDING" | "SUCCESSFUL" | "FAILED" | "EXPIRED";

export interface PaymentRow {
  id: string;
  ticket_id: string | null;
  provider: PaymentProviderName;
  provider_reference: string | null;
  amount_zmw: number;
  status: PaymentStatus;
  created_at: Date;
}

const paymentFields = `
  p.payment_id AS id, q.ticket_id, p.provider,
  p.external_ref AS provider_reference, p.amount_zmw::float8 AS amount_zmw,
  p.status, p.created_at`;

export async function createPayment(
  ticketId: string,
  provider: PaymentProviderName,
  amountZmw: number,
  idempotencyKey: string
): Promise<{ payment: PaymentRow; created: boolean }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const inserted = await client.query<{
      id: string;
      provider: PaymentProviderName;
      provider_reference: string | null;
      amount_zmw: number;
      status: PaymentStatus;
      created_at: Date;
    }>(
      `INSERT INTO payments (idempotency_key, provider, amount_zmw)
       VALUES ($1, $2, $3)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING payment_id AS id, provider, external_ref AS provider_reference,
         amount_zmw::float8 AS amount_zmw, status, created_at`,
      [idempotencyKey, provider, amountZmw]
    );

    if (inserted.rows[0]) {
      const linked = await client.query<{ ticket_id: string }>(
        `UPDATE queue_tickets SET payment_id = $1
         WHERE ticket_id = $2 AND payment_id IS NULL
         RETURNING ticket_id`,
        [inserted.rows[0].id, ticketId]
      );
      if (!linked.rows[0]) {
        throw new Error("Ticket not found or already has a payment");
      }
      await client.query("COMMIT");
      return {
        payment: { ...inserted.rows[0], ticket_id: linked.rows[0].ticket_id },
        created: true
      };
    }

    const existing = await client.query<PaymentRow>(
      `SELECT ${paymentFields}
       FROM payments p
       JOIN queue_tickets q ON q.payment_id = p.payment_id
       WHERE p.idempotency_key = $1`,
      [idempotencyKey]
    );
    const payment = existing.rows[0];
    if (!payment) throw new Error("Unable to resolve payment idempotency key");
    if (
      payment.ticket_id !== ticketId ||
      payment.provider !== provider ||
      Number(payment.amount_zmw) !== amountZmw
    ) {
      const error = new Error("Idempotency key was already used with different payment details");
      error.name = "IdempotencyConflictError";
      throw error;
    }
    await client.query("COMMIT");
    return { payment, created: false };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function findPayment(id: string): Promise<PaymentRow | null> {
  const result = await pool.query<PaymentRow>(
    `SELECT ${paymentFields}
     FROM payments p
     JOIN queue_tickets q ON q.payment_id = p.payment_id
     WHERE p.payment_id = $1`,
    [id]
  );
  return result.rows[0] ?? null;
}

export async function findPaymentByProviderReference(reference: string): Promise<PaymentRow | null> {
  const result = await pool.query<PaymentRow>(
    `SELECT ${paymentFields}
     FROM payments p
     JOIN queue_tickets q ON q.payment_id = p.payment_id
     WHERE p.external_ref = $1`,
    [reference]
  );
  return result.rows[0] ?? null;
}

export async function findPendingPayments(olderThan: Date): Promise<PaymentRow[]> {
  const result = await pool.query<PaymentRow>(
    `SELECT p.payment_id AS id, q.ticket_id, p.provider,
            p.external_ref AS provider_reference, p.amount_zmw::float8 AS amount_zmw,
            p.status, p.created_at
     FROM payments p
     LEFT JOIN queue_tickets q ON q.payment_id = p.payment_id
     WHERE (
         (p.status = 'PENDING' AND p.external_ref IS NOT NULL AND p.created_at < $1)
         OR (p.status = 'SUCCESSFUL' AND q.ticket_id IS NULL)
       )
       AND p.provider IN ('MTN_MOMO', 'AIRTEL_MONEY', 'ZAMTEL_KWACHA')
     `,
    [olderThan]
  );
  return result.rows;
}

export async function updatePaymentStatus(
  id: string,
  status: PaymentStatus,
  providerReference?: string
): Promise<PaymentRow | null> {
  const result = await pool.query<PaymentRow>(
    `UPDATE payments p
     SET status = $2::payment_status,
         external_ref = COALESCE($3, p.external_ref),
         verified_at = CASE WHEN $2 IN ('SUCCESSFUL', 'FAILED', 'EXPIRED')
                            THEN COALESCE(p.verified_at, now()) ELSE p.verified_at END
     FROM queue_tickets q
     WHERE p.payment_id = $1 AND q.payment_id = p.payment_id
       AND (p.status = 'PENDING' OR p.status = $2::payment_status)
     RETURNING p.payment_id AS id, q.ticket_id, p.provider,
       p.external_ref AS provider_reference, p.amount_zmw::float8 AS amount_zmw,
       p.status, p.created_at`,
    [id, status, providerReference ?? null]
  );
  return result.rows[0] ?? null;
}
