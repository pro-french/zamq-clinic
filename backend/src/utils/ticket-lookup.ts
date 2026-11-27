import { createHmac, timingSafeEqual } from "crypto";
import { env } from "../config/env";

const LOOKUP_CODE_LENGTH = 20;

export function createTicketLookupCode(ticketId: string): string {
  return createHmac("sha256", env.JWT_SECRET)
    .update(`zamq-clinic:ticket-lookup:v1:${ticketId.toLowerCase()}`)
    .digest("hex")
    .slice(0, LOOKUP_CODE_LENGTH)
    .toUpperCase();
}

export function verifyTicketLookupCode(ticketId: string, submittedCode: string): boolean {
  const normalized = submittedCode.trim().toUpperCase();
  if (!/^[A-F0-9]{20}$/.test(normalized)) return false;
  const expected = Buffer.from(createTicketLookupCode(ticketId), "ascii");
  const actual = Buffer.from(normalized, "ascii");
  return timingSafeEqual(expected, actual);
}
