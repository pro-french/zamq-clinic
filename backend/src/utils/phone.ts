import { z } from "zod";
import { normalizeZambiaMsisdn } from "../providers/payment-provider.interface";

function isValidZambiaPhone(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  return (
    (digits.startsWith("260") && digits.length === 12) ||
    (digits.startsWith("0") && digits.length === 10) ||
    digits.length === 9
  );
}

export const zambianPhoneSchema = z.string()
  .trim()
  .refine(isValidZambiaPhone, "Enter a valid Zambian phone number")
  .transform(normalizeZambiaMsisdn);
