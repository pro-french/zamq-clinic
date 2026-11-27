import crypto from "crypto";
import { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import { AuthenticatedRequest, authenticate, optionalAuthenticate } from "../middleware/auth";
import { requireRole } from "../middleware/rbac";
import { getQueueSnapshot } from "../services/queue.service";
import { addQueueClient } from "../services/sse.service";

const staffRoles = ["RECEPTIONIST", "NURSE", "DOCTOR", "ADMIN"];

const streamQuerySchema = z.object({
  serviceId: z.string().uuid().optional(),
  ticketId: z.string().uuid().optional(),
  ticketNumber: z.string().trim().min(1).max(24).regex(/^[A-Za-z0-9][A-Za-z0-9-]*$/).optional()
});

export function createSseRouter(): Router {
  const router = Router();

  router.get("/stream", (req: Request, res: Response, next: NextFunction): void => {
    if (
      (req.query.serviceId !== undefined && typeof req.query.serviceId !== "string") ||
      (req.query.ticketId !== undefined && typeof req.query.ticketId !== "string") ||
      (req.query.ticketNumber !== undefined && typeof req.query.ticketNumber !== "string")
    ) {
      res.status(400).json({ error: "Queue stream filters must be single values" });
      return;
    }

    const query = streamQuerySchema.safeParse({
      serviceId: typeof req.query.serviceId === "string" ? req.query.serviceId.trim() || undefined : undefined,
      ticketId: typeof req.query.ticketId === "string" ? req.query.ticketId.trim() || undefined : undefined,
      ticketNumber: typeof req.query.ticketNumber === "string"
        ? req.query.ticketNumber.trim() || undefined
        : undefined
    });
    if (!query.success) {
      res.status(400).json({ error: "Invalid queue stream filters", details: query.error.flatten() });
      return;
    }

    if (query.data.ticketId && query.data.ticketNumber) {
      res.status(400).json({ error: "Use a ticket ID for patient status access." });
      return;
    }

    const openStream = async (publicTicket: boolean): Promise<void> => {
      let tickets;
      try {
        tickets = await getQueueSnapshot(
          query.data.serviceId,
          query.data.ticketNumber?.toUpperCase(),
          query.data.ticketId
        );
      } catch (error) {
        next(error);
        return;
      }

      const snapshot = publicTicket
        ? tickets.map((ticket) => ({
          id: ticket.id,
          ticket_number: ticket.ticket_number,
          service_id: ticket.service_id,
          service_name: ticket.service_name,
          status: ticket.status,
          created_at: ticket.created_at
        }))
        : tickets;

      res.set({
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no"
      });
      res.flushHeaders();
      addQueueClient(res, {
        id: crypto.randomUUID(),
        ticketId: query.data.ticketId,
        serviceId: query.data.serviceId,
        ticketNumber: query.data.ticketNumber?.toUpperCase(),
        publicTicket,
        namedEvents: true
      });
      res.write(`event: queue.snapshot\ndata: ${JSON.stringify({ tickets: snapshot })}\n\n`);
    };

    const authRequest = req as AuthenticatedRequest;
    const openStaffStream = () => requireRole(...staffRoles)(authRequest, res, () => {
      void openStream(false);
    });

    if (query.data.ticketId) {
      optionalAuthenticate(authRequest, res, () => {
        if (authRequest.user) openStaffStream();
        else void openStream(true);
      });
      return;
    }

    authenticate(authRequest, res, openStaffStream);
  });

  return router;
}
