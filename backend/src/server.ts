import cors from "cors";
import express, { NextFunction, Request, Response } from "express";
import helmet from "helmet";
import { z } from "zod";
import { env } from "./config/env";
import { pool } from "./config/db";
import { authenticate } from "./middleware/auth";
import { requireRole } from "./middleware/rbac";
import { validateBody } from "./middleware/validate";
import {
  getStaffSession,
  staffLogin,
  staffLoginSchema,
  staffLogout
} from "./controllers/auth.controller";
import { closeAuthRateLimitConnection } from "./services/auth-rate-limit.service";
import {
  createIntake,
  createStaffIntake,
  createPatient,
  intakeSchema,
  listServices,
  patientSchema,
  staffIntakeSchema
} from "./controllers/intake.controller";
import {
  createPaymentRouter,
  createPayment,
  getPaymentStatus,
  paymentSchema,
  paymentWebhook,
  paymentWebhookV1,
  simulatedWebhook
} from "./controllers/payment.controller";
import {
  callNext,
  callNextSchema,
  getTicketDetails,
  getPatientTicketDetails,
  lookupPatientTicketByNumber,
  patientTicketLookupSchema,
  listQueue,
  streamQueue,
  statusSchema,
  updateStatus
} from "./controllers/queue.controller";
import { createSseRouter } from "./controllers/sse.controller";
import {
  createStaffAccount,
  createStaffAccountSchema,
  deactivateStaffAccount,
  listStaffAccounts,
  permanentlyDeleteStaffAccount,
  reactivateStaffAccount,
  resetStaffPassword,
  resetStaffPasswordSchema,
  updateStaffAccount,
  updateStaffAccountSchema
} from "./controllers/staff.controller";
import {
  adjustStaffAttendance,
  attendanceAdjustmentSchema,
  clockIn,
  clockOut,
  endBreak,
  getMyAttendance,
  listStaffAttendance,
  startBreak
} from "./controllers/attendance.controller";
import { startPaymentReconcileWorker, stopPaymentReconcileWorker } from "./workers/payment-reconcile.worker";
import { closeQueueClients, closeQueueStream, connectQueueStream } from "./services/sse.service";
import { paymentService } from "./services/payment.service";

const app = express();
app.use(helmet());
app.use(cors({ origin: env.FRONTEND_ORIGIN, credentials: true }));
app.post("/api/payments/webhooks/:provider", express.raw({ type: "application/json", limit: "16kb" }), paymentWebhook);
app.post(
  "/api/v1/payments/webhook/:provider",
  express.raw({ type: "application/json", limit: "16kb" }),
  paymentWebhookV1
);
app.use(express.json({ limit: "16kb" }));
app.use("/api", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

app.get("/health", async (_req, res, next) => {
  try {
    await pool.query("SELECT 1");
    res.json({
      status: "ok",
      service: "zamq-clinic-api",
      mode: env.PAYMENT_MODE,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/auth/staff/login", validateBody(staffLoginSchema), staffLogin);
app.get(
  "/api/auth/staff/session",
  authenticate,
  requireRole("RECEPTIONIST", "NURSE", "DOCTOR", "ADMIN"),
  getStaffSession
);
app.post("/api/auth/staff/logout", staffLogout);
app.get("/api/services", listServices);
app.post(
  "/api/patient/tickets/lookup",
  validateBody(patientTicketLookupSchema),
  lookupPatientTicketByNumber
);
app.get("/api/patient/tickets/:id", getPatientTicketDetails);
app.post("/api/patients", validateBody(patientSchema), createPatient);
app.post("/api/intake", validateBody(intakeSchema), createIntake);
app.post(
  "/api/staff/intake",
  authenticate,
  requireRole("RECEPTIONIST", "NURSE", "ADMIN"),
  validateBody(staffIntakeSchema),
  createStaffIntake
);
app.get(
  "/api/admin/staff",
  authenticate,
  requireRole("ADMIN"),
  listStaffAccounts
);
app.post(
  "/api/admin/staff",
  authenticate,
  requireRole("ADMIN"),
  validateBody(createStaffAccountSchema),
  createStaffAccount
);
app.patch(
  "/api/admin/staff/:id",
  authenticate,
  requireRole("ADMIN"),
  validateBody(updateStaffAccountSchema),
  updateStaffAccount
);
app.post(
  "/api/admin/staff/:id/password-reset",
  authenticate,
  requireRole("ADMIN"),
  validateBody(resetStaffPasswordSchema),
  resetStaffPassword
);
app.get(
  "/api/admin/staff/attendance",
  authenticate,
  requireRole("ADMIN"),
  listStaffAttendance
);
app.patch(
  "/api/admin/staff/attendance/:shiftId",
  authenticate,
  requireRole("ADMIN"),
  validateBody(attendanceAdjustmentSchema),
  adjustStaffAttendance
);
app.post(
  "/api/admin/staff/:id/deactivate",
  authenticate,
  requireRole("ADMIN"),
  deactivateStaffAccount
);
app.post(
  "/api/admin/staff/:id/reactivate",
  authenticate,
  requireRole("ADMIN"),
  reactivateStaffAccount
);
app.delete(
  "/api/admin/staff/:id",
  authenticate,
  requireRole("ADMIN"),
  permanentlyDeleteStaffAccount
);
app.get(
  "/api/staff/attendance/current",
  authenticate,
  requireRole("RECEPTIONIST", "NURSE", "DOCTOR", "ADMIN"),
  getMyAttendance
);
app.post(
  "/api/staff/attendance/clock-in",
  authenticate,
  requireRole("RECEPTIONIST", "NURSE", "DOCTOR", "ADMIN"),
  clockIn
);
app.post(
  "/api/staff/attendance/break/start",
  authenticate,
  requireRole("RECEPTIONIST", "NURSE", "DOCTOR", "ADMIN"),
  startBreak
);
app.post(
  "/api/staff/attendance/break/end",
  authenticate,
  requireRole("RECEPTIONIST", "NURSE", "DOCTOR", "ADMIN"),
  endBreak
);
app.post(
  "/api/staff/attendance/clock-out",
  authenticate,
  requireRole("RECEPTIONIST", "NURSE", "DOCTOR", "ADMIN"),
  clockOut
);
app.use("/api/v1/payments", createPaymentRouter(paymentService));
app.use("/api/v1/queue", createSseRouter());
app.get(
  "/api/queue",
  authenticate,
  requireRole("RECEPTIONIST", "NURSE", "DOCTOR", "ADMIN"),
  listQueue
);
app.get(
  "/api/queue/stream",
  authenticate,
  requireRole("RECEPTIONIST", "NURSE", "DOCTOR", "ADMIN"),
  streamQueue
);
app.get(
  "/api/tickets/:id",
  authenticate,
  requireRole("RECEPTIONIST", "NURSE", "DOCTOR", "ADMIN"),
  getTicketDetails
);
app.get(
  "/api/payments/:id",
  authenticate,
  requireRole("RECEPTIONIST", "NURSE", "DOCTOR", "ADMIN"),
  getPaymentStatus
);

app.patch(
  "/api/queue/:id/status",
  authenticate,
  requireRole("RECEPTIONIST", "NURSE", "DOCTOR", "ADMIN"),
  validateBody(statusSchema),
  updateStatus
);
app.post(
  "/api/queue/call-next",
  authenticate,
  requireRole("DOCTOR", "ADMIN"),
  validateBody(callNextSchema),
  callNext
);
app.post(
  "/api/payments",
  authenticate,
  requireRole("RECEPTIONIST", "ADMIN"),
  validateBody(paymentSchema),
  createPayment
);
app.post(
  "/api/payments/:id/simulated-webhook",
  authenticate,
  requireRole("RECEPTIONIST", "ADMIN"),
  simulatedWebhook
);

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (error instanceof z.ZodError) {
    res.status(400).json({ error: "Invalid request", details: error.flatten() });
    return;
  }
  console.error("Request failed", error);
  res.status(500).json({ error: "Internal server error" });
});

let server: ReturnType<typeof app.listen> | undefined;

async function start(): Promise<void> {
  await connectQueueStream();
  await startPaymentReconcileWorker();
  server = app.listen(env.PORT, () => {
    console.log(`ZamQ Clinic API listening on port ${env.PORT} (${env.PAYMENT_MODE} payment mode)`);
  });
}

async function shutdown(): Promise<void> {
  closeQueueClients();
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server?.close((error) => error ? reject(error) : resolve());
    });
  }
  await Promise.all([stopPaymentReconcileWorker(), closeQueueStream(), closeAuthRateLimitConnection()]);
  await pool.end();
}

void start().catch(async (error: unknown) => {
  console.error("Server startup failed", error);
  try {
    await shutdown();
  } catch (shutdownError) {
    console.error("Server cleanup failed", shutdownError);
  }
  process.exitCode = 1;
});

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    void shutdown().then(
      () => process.exit(0),
      (error: unknown) => {
        console.error("Server shutdown failed", error);
        process.exitCode = 1;
      }
    );
  });
}
