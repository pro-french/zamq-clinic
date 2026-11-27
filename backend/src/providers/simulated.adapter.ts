import { createHmac, createHash, timingSafeEqual } from "crypto";
import { env } from "../config/env";
import { CollectionStatus, MobileMoneyProviderCode, PaymentWebhook } from "./payment-provider.interface";

export function simulatedReference(provider: MobileMoneyProviderCode, idempotencyKey: string): string {
  const digest = createHash("sha256").update(idempotencyKey).digest("hex").slice(0, 32);
  return `sim_${provider.toLowerCase()}_${digest}`;
}

export function simulatedStatus(providerReference: string): CollectionStatus {
  const digest = createHash("sha256").update(providerReference).digest();
  return digest[0] % 5 === 0 ? "FAILED" : "SUCCESSFUL";
}

export function signSimulatedWebhook(event: PaymentWebhook): { rawBody: Buffer; signature: string } {
  const rawBody = Buffer.from(JSON.stringify(event));
  const signature = createHmac("sha256", env.WEBHOOK_SIGNING_SECRET).update(rawBody).digest("hex");
  return { rawBody, signature: `sha256=${signature}` };
}

export function verifySimulatedWebhook(rawBody: Buffer, signature: string): boolean {
  const supplied = signature.startsWith("sha256=") ? signature.slice(7) : "";
  if (!/^[a-f0-9]{64}$/i.test(supplied)) return false;
  const expected = createHmac("sha256", env.WEBHOOK_SIGNING_SECRET).update(rawBody).digest();
  const actual = Buffer.from(supplied, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function parseSimulatedWebhook(rawBody: Buffer): PaymentWebhook {
  let value: unknown;
  try {
    value = JSON.parse(rawBody.toString("utf8"));
  } catch {
    throw new Error("Webhook body must contain valid JSON");
  }
  if (
    typeof value !== "object" || value === null ||
    !("providerRef" in value) || typeof value.providerRef !== "string" ||
    !("eventId" in value) || typeof value.eventId !== "string" ||
    !("status" in value) ||
    (value.status !== "PENDING" && value.status !== "SUCCESSFUL" && value.status !== "FAILED")
  ) {
    throw new Error("Webhook payload has an invalid shape");
  }
  return value as PaymentWebhook;
}

export function makeSimulatedWebhook(
  providerReference: string,
  status = simulatedStatus(providerReference)
): { rawBody: Buffer; signature: string } {
  const event: PaymentWebhook = {
    providerRef: providerReference,
    status,
    eventId: createHash("sha256").update(`${providerReference}:result`).digest("hex")
  };
  return signSimulatedWebhook(event);
}
