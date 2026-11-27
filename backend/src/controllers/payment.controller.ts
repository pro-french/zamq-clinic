import { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import { AuthenticatedRequest } from "../middleware/auth";
import { authenticate } from "../middleware/auth";
import { requireRole } from "../middleware/rbac";
import {
  getPayment,
  handlePaymentWebhook,
  initiatePayment,
  PaymentWebhookError,
  simulatePaymentWebhook,
  PaymentService,
  paymentService,
  verifyWebhookHmac
} from "../services/payment.service";
import { zambianPhoneSchema } from "../utils/phone";
import { env } from "../config/env";
import { ActivePatientTicketError, PatientPaymentPendingError } from "../services/patient-identity.service";
import { createTicketLookupCode } from "../utils/ticket-lookup";

export const paymentSchema = z.object({
  ticketId: z.string().uuid(),
  provider: z.enum(["MTN_MOMO", "AIRTEL_MONEY", "ZAMTEL_KWACHA"]),
  amountZmw: z.number().positive().refine((value) => Number.isInteger(value * 100), "Amount must have at most two decimal places"),
  phone: zambianPhoneSchema
});

const providerSchema = z.enum(["MTN_MOMO", "AIRTEL_MONEY", "ZAMTEL_KWACHA"]);
const initiateMobilePaymentSchema = z.object({
  patientId: z.string().uuid(),
  serviceId: z.string().uuid(),
  phoneNumber: zambianPhoneSchema,
  amountZmw: z.number().positive().refine(
    (value) => Number.isInteger(value * 100),
    "Amount must have at most two decimal places"
  ),
  provider: providerSchema,
  idempotencyKey: z.string().min(8).max(120)
});
const pollPaymentSchema = z.object({
  provider: providerSchema,
  providerRef: z.string().min(3).max(150)
});
const paymentCallbackSchema = z.object({
  providerRef: z.string().min(3).max(150),
  status: z.enum(["SUCCESSFUL", "FAILED"])
});

export function createPaymentRouter(paymentService: PaymentService): Router {
  const router = Router();

  router.post("/initiate", async (req: Request, res: Response, next: NextFunction) => {
    const parsed = initiateMobilePaymentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid payment initiation payload",
        details: parsed.error.flatten()
      });
      return;
    }

    try {
      const result = await paymentService.initiateMobileMoneyPayment(parsed.data);
      res.status(result.reused ? 200 : 202).json(result);
    } catch (error) {
      if (error instanceof ActivePatientTicketError) {
        res.status(409).json({
          error: error.message,
          existingTicket: {
            ...error.ticket,
            patient_lookup_code: createTicketLookupCode(String(error.ticket.id))
          }
        });
        return;
      }
      if (error instanceof PatientPaymentPendingError) {
        res.status(409).json({ error: error.message });
        return;
      }
      if (error instanceof Error && error.name === "IdempotencyConflictError") {
        res.status(409).json({ error: error.message });
        return;
      }
      if (error instanceof Error && error.name === "PatientPhoneRequiredError") {
        res.status(400).json({ error: error.message });
        return;
      }
      next(error);
    }
  });

  router.post("/verify", async (req: Request, res: Response, next: NextFunction) => {
    const parsed = pollPaymentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid verification request",
        details: parsed.error.flatten()
      });
      return;
    }
    try {
      res.json(await paymentService.pollAndVerifyTransaction(parsed.data));
    } catch (error) {
      next(error);
    }
  });

  router.post(
    "/simulate/:paymentId",
    authenticate,
    requireRole("RECEPTIONIST", "ADMIN"),
    async (req: Request, res: Response, next: NextFunction) => {
      const paymentId = Array.isArray(req.params.paymentId)
        ? req.params.paymentId[0]
        : req.params.paymentId;
      if (!z.string().uuid().safeParse(paymentId).success) {
        res.status(400).json({ error: "Invalid payment ID" });
        return;
      }
      try {
        res.json(await paymentService.simulatePaymentCallback(paymentId));
      } catch (error) {
        if (error instanceof PaymentWebhookError) {
          res.status(error.statusCode).json({ error: error.message });
          return;
        }
        next(error);
      }
    }
  );

  return router;
}

export async function paymentWebhookV1(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const providerName = Array.isArray(req.params.provider) ? req.params.provider[0] : req.params.provider;
  const provider = providerSchema.safeParse(providerName.toUpperCase());
  if (!provider.success) {
    res.status(400).json({ error: "Unsupported payment provider" });
    return;
  }
  if (!Buffer.isBuffer(req.body)) {
    res.status(400).json({ error: "Webhook requires an application/json body" });
    return;
  }
  const signature = req.header("x-webhook-signature") ?? req.header("x-payment-signature");
  if (!verifyWebhookHmac(req.body, signature, env.WEBHOOK_SIGNING_SECRET)) {
    res.status(401).json({ error: "Invalid webhook HMAC signature" });
    return;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(req.body.toString("utf8"));
  } catch {
    res.status(400).json({ error: "Webhook body must contain valid JSON" });
    return;
  }
  const parsed = paymentCallbackSchema.safeParse(payload);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid webhook payload",
      details: parsed.error.flatten()
    });
    return;
  }

  try {
    const outcome = await paymentService.confirmPaymentAndIssueTicket({
      provider: provider.data,
      ...parsed.data
    });
    res.status(200).json(outcome);
  } catch (error) {
    next(error);
  }
}

export async function createPayment(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const idempotencyKey = req.header("Idempotency-Key");
    if (!idempotencyKey || idempotencyKey.length < 8 || idempotencyKey.length > 120) {
      res.status(400).json({ error: "Idempotency-Key header is required (8-120 characters)" });
      return;
    }
    const payment = await initiatePayment({ ...req.body, idempotencyKey, actorUserId: req.user?.id });
    res.status(202).json(payment);
  } catch (error) {
    if (error instanceof Error && error.name === "IdempotencyConflictError") {
      res.status(409).json({ error: error.message });
      return;
    }
    next(error);
  }
}

export async function getPaymentStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const paymentId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const payment = await getPayment(paymentId);
    if (!payment) {
      res.status(404).json({ error: "Payment not found" });
      return;
    }
    res.json(payment);
  } catch (error) {
    next(error);
  }
}

export async function paymentWebhook(req: Request, res: Response, next: NextFunction): Promise<void> {
  const parsedProvider = providerSchema.safeParse(req.params.provider);
  if (!parsedProvider.success) {
    res.status(404).json({ error: "Unknown payment provider" });
    return;
  }
  if (!Buffer.isBuffer(req.body)) {
    res.status(400).json({ error: "Webhook requires an application/json body" });
    return;
  }
  try {
    const payment = await handlePaymentWebhook(
      parsedProvider.data,
      req.body,
      req.header("x-payment-signature") ?? ""
    );
    res.json({ received: true, payment });
  } catch (error) {
    if (error instanceof PaymentWebhookError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    next(error);
  }
}

export async function simulatedWebhook(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const paymentId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    res.json(await simulatePaymentWebhook(paymentId));
  } catch (error) {
    if (error instanceof PaymentWebhookError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    next(error);
  }
}
