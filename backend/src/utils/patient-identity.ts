import { createHmac } from "crypto";
import { z } from "zod";
import { env } from "../config/env";
import { normalizeZambiaMsisdn } from "../providers/payment-provider.interface";
import { zambianPhoneSchema } from "./phone";

export const nrcSchema = z.string()
  .trim()
  .regex(/^(?:\d{9}|\d{6}\/\d{2}\/\d)$/, "Enter an NRC in 123456/12/1 format");

export const patientDateOfBirthSchema = z.string().date().refine(
  (value) => value <= new Date().toISOString().slice(0, 10),
  "Date of birth cannot be in the future"
);

export const optionalPatientPhoneSchema = z.union([
  zambianPhoneSchema,
  z.literal("")
]).optional().transform((value) => value || undefined);

export interface PatientIdentityInput {
  fullName: string;
  phone?: string;
  nrc?: string;
  dateOfBirth?: string;
}

export interface PatientIdentityKey {
  hash: string;
  type: "NRC" | "PHONE_DOB";
}

export function createPatientIdentityKeys(input: PatientIdentityInput): PatientIdentityKey[] {
  const keys: PatientIdentityKey[] = [];
  const secret = env.PATIENT_IDENTITY_SECRET ?? env.JWT_SECRET;
  if (input.nrc) {
    const digits = input.nrc.replace(/\D/g, "");
    if (digits.length !== 9) throw new Error("NRC must contain nine digits.");
    keys.push({
      type: "NRC",
      hash: createHmac("sha256", secret).update(`zamq:patient:nrc:${digits}`).digest("hex")
    });
  }
  if (input.phone && input.dateOfBirth) {
    const name = input.fullName.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("en");
    const phone = normalizeZambiaMsisdn(input.phone);
    keys.push({
      type: "PHONE_DOB",
      hash: createHmac("sha256", secret)
        .update(`zamq:patient:phone-dob:${phone}:${name}:${input.dateOfBirth}`)
        .digest("hex")
    });
  }
  if (!keys.length) {
    throw new Error("Provide an NRC or a patient/guardian phone number and date of birth.");
  }
  return keys;
}
