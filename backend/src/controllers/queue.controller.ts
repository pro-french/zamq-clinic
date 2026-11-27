import { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { AuthenticatedRequest } from "../middleware/auth";
import { getPatientTicketById, getPatientTicketByNumber } from "../repositories/ticket.repository";
import { publishQueueEvent } from "../services/queue-events.service";
import { addQueueClient } from "../services/sse.service";
import { callNextTicket, changeTicketStatus, getQueue, getTicket } from "../services/queue.service";
import { reservePatientTicketLookupAttempt } from "../services/auth-rate-limit.service";
import { createTicketLookupCode, verifyTicketLookupCode } from "../utils/ticket-lookup";

export const callNextSchema = z.object({
  serviceId: z.string().uuid()
});
export const statusSchema = z.object({
  status: z.enum(["called", "in_consultation", "skipped", "completed", "transferred", "cancelled"])
});
export const patientTicketLookupSchema = z.object({
  ticketNumber: z.string().trim().min(1).max(24)
    .regex(/^[A-Za-z0-9][A-Za-z0-9-]*$/)
    .transform((value) => value.toUpperCase()),
  accessCode: z.string().trim().regex(/^[A-Fa-f0-9]{20}$/)
    .transform((value) => value.toUpperCase())
});

export async function callNext(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.user) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    const ticket = await callNextTicket(req.body.serviceId, req.user.id);
    if (!ticket) {
      res.status(404).json({ error: "No waiting tickets for this service" });
      return;
    }
    res.json(ticket);
  } catch (error) {
    next(error);
  }
}

export async function listQueue(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    res.json(await getQueue());
  } catch (error) {
    next(error);
  }
}

export async function getTicketDetails(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const ticketId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const ticket = await getTicket(ticketId);
    if (!ticket) {
      res.status(404).json({ error: "Ticket not found" });
      return;
    }
    res.json(ticket);
  } catch (error) {
    next(error);
  }
}

export async function getPatientTicketDetails(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const parsedId = z.string().uuid().safeParse(req.params.id);
  if (!parsedId.success) {
    res.status(400).json({ error: "Enter a valid ticket reference." });
    return;
  }
  try {
    const ticket = await getPatientTicketById(parsedId.data);
    if (!ticket) {
      res.status(404).json({ error: "Ticket not found." });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({ ...ticket, patient_lookup_code: createTicketLookupCode(ticket.id) });
  } catch (error) {
    next(error);
  }
}

export async function lookupPatientTicketByNumber(
  req: Request<{}, unknown, z.infer<typeof patientTicketLookupSchema>>,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { ticketNumber, accessCode } = req.body;
    const requesterIp = req.ip || req.socket.remoteAddress;
    if (!requesterIp) {
      next(new Error("Client IP is unavailable for ticket lookup rate limiting"));
      return;
    }
    const retryAfter = await reservePatientTicketLookupAttempt(requesterIp, ticketNumber);
    if (retryAfter !== null) {
      res.setHeader("Retry-After", String(retryAfter));
      res.status(429).json({ error: "Too many lookup attempts. Please try again later." });
      return;
    }

    const ticket = await getPatientTicketByNumber(ticketNumber);
    if (!ticket || !verifyTicketLookupCode(ticket.id, accessCode)) {
      res.status(404).json({ error: "Ticket not found or verification failed." });
      return;
    }

    res.setHeader("Cache-Control", "no-store");
    res.json({ ...ticket, patient_lookup_code: createTicketLookupCode(ticket.id) });
  } catch (error) {
    next(error);
  }
}

export async function updateStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const ticketId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const ticket = await changeTicketStatus(ticketId, req.body.status);
    if (!ticket) {
      res.status(404).json({ error: "Active ticket not found" });
      return;
    }
    res.json(ticket);
  } catch (error) {
    next(error);
  }
}

export function streamQueue(_req: Request, res: Response): void {
  res.set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no"
  });
  res.flushHeaders();
  addQueueClient(res);
}
