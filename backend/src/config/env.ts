import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const optionalUrl = z.preprocess(
  (value) => value === "" ? undefined : value,
  z.string().url().optional()
);

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters"),
  PATIENT_IDENTITY_SECRET: z.string().min(32).optional(),
  JWT_EXPIRES_IN: z.string().default("8h"),
  REDIS_URL: z.string().url(),
  FRONTEND_ORIGIN: z.string().url().default("http://localhost:5173"),
  QUEUE_STREAM_HEARTBEAT_MS: z.coerce.number().int().positive().default(25000),
  PAYMENT_RECONCILE_INTERVAL_MS: z.coerce.number().int().positive().default(60000),
  PAYMENT_MODE: z.enum(["simulated", "sandbox", "production", "live"]).default("simulated"),
  PAYMENT_WEBHOOK_URL: z.string().url().default("http://localhost:4000/api/v1/payments/webhook"),
  WEBHOOK_SIGNING_SECRET: z.string().min(32),
  MTN_MOMO_BASE_URL: optionalUrl,
  MTN_MOMO_COLLECTION_SUB_KEY: z.string().optional(),
  MTN_MOMO_TARGET_ENV: z.string().default("sandbox"),
  AIRTEL_MONEY_BASE_URL: optionalUrl,
  AIRTEL_MONEY_CLIENT_ID: z.string().optional(),
  AIRTEL_MONEY_CLIENT_SECRET: z.string().optional(),
  AIRTEL_MONEY_COUNTRY: z.string().default("ZM"),
  ZAMTEL_KWACHA_BASE_URL: optionalUrl,
  ZAMTEL_KWACHA_MERCHANT_ID: z.string().optional(),
  ZAMTEL_KWACHA_API_KEY: z.string().optional()
});

export const env = envSchema.parse(process.env);
