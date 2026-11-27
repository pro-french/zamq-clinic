import { Queue, Worker } from "bullmq";
import { createRedisConnection } from "../config/redis";
import { env } from "../config/env";
import { findPendingPayments } from "../repositories/payment.repository";
import { reconcilePayment } from "../services/payment.service";

const QUEUE_NAME = "zamq-payment-reconcile";
let connection: ReturnType<typeof createRedisConnection> | undefined;
let queue: Queue | undefined;
let worker: Worker | undefined;

export async function startPaymentReconcileWorker(): Promise<void> {
  if (worker) return;

  connection = createRedisConnection();
  queue = new Queue(QUEUE_NAME, { connection });
  worker = new Worker(
    QUEUE_NAME,
    async () => runReconciliation(),
    { connection, concurrency: 1 }
  );
  worker.on("failed", (job, error) => {
    console.error(`Payment reconciliation job ${job?.id ?? "unknown"} failed`, error);
  });

  await Promise.all([queue.waitUntilReady(), worker.waitUntilReady()]);
  await queue.add(
    "reconcile-pending-payments",
    {},
    {
      jobId: "periodic-payment-reconciliation",
      repeat: { every: env.PAYMENT_RECONCILE_INTERVAL_MS },
      removeOnComplete: true,
      removeOnFail: 100
    }
  );
}

export async function stopPaymentReconcileWorker(): Promise<void> {
  await worker?.close();
  await queue?.close();
  if (connection && connection.status !== "end") await connection.quit();
  worker = undefined;
  queue = undefined;
  connection = undefined;
}

async function runReconciliation(): Promise<void> {
  const pending = await findPendingPayments(new Date(Date.now() - env.PAYMENT_RECONCILE_INTERVAL_MS));
  for (const payment of pending) {
    try {
      await reconcilePayment(payment);
    } catch (error) {
      console.error(`Unable to reconcile payment ${payment.id}`, error);
    }
  }
}
