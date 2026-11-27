import * as tickets from "../repositories/ticket.repository";
import { TicketRepository, TicketStatus } from "../repositories/ticket.repository";
import { pool } from "../config/db";
import { publishQueueEvent } from "./queue-events.service";
import { createTicketLookupCode } from "../utils/ticket-lookup";

const ticketRepository = new TicketRepository(pool);

export async function checkIn(input: Parameters<typeof tickets.createTicket>[0]) {
  const ticket = await tickets.createTicket(input);
  if (ticket.already_active) {
    return { ...ticket, patient_lookup_code: createTicketLookupCode(ticket.id) };
  }
  publishQueueEvent({
    event: "ticket.issued",
    ticketId: ticket.id,
    serviceId: ticket.service_id,
    ticketNumber: ticket.ticket_number,
    payload: ticket
  }, { type: "ticket.created", ticket });
  return { ...ticket, patient_lookup_code: createTicketLookupCode(ticket.id) };
}

export async function getQueue() {
  return tickets.listActiveTickets();
}

export async function getQueueSnapshot(serviceId?: string, ticketNumber?: string, ticketId?: string) {
  if (ticketId) {
    const ticket = await tickets.getTicketById(ticketId);
    return ticket && (!serviceId || ticket.service_id === serviceId) ? [ticket] : [];
  }
  if (ticketNumber) {
    const ticket = await tickets.getTicketByNumber(ticketNumber);
    return ticket && (!serviceId || ticket.service_id === serviceId) ? [ticket] : [];
  }
  const queue = await getQueue();
  return serviceId ? queue.filter((ticket) => ticket.service_id === serviceId) : queue;
}

export async function changeTicketStatus(
  id: string,
  status: Exclude<TicketStatus, "waiting">
) {
  const ticket = await tickets.updateTicketStatus(id, status);
  if (ticket) {
    const event = status === "called"
      ? "ticket.called"
      : status === "completed"
        ? "ticket.completed"
        : "ticket.updated";
    publishQueueEvent({
      event,
      ticketId: ticket.id,
      serviceId: ticket.service_id,
      ticketNumber: ticket.ticket_number,
      payload: ticket
    }, { type: "ticket.updated", ticket });
  }
  return ticket;
}

export async function getTicket(id: string) {
  return tickets.getTicketById(id);
}

export async function callNextTicket(serviceId: string, doctorId: string) {
  const called = await ticketRepository.callNextTicket(serviceId, doctorId);
  if (!called) return null;
  const ticket = await tickets.getTicketById(called.ticket_id);
  if (ticket) {
    publishQueueEvent({
      event: "ticket.called",
      ticketId: ticket.id,
      serviceId: ticket.service_id,
      ticketNumber: ticket.ticket_number,
      payload: ticket
    }, { type: "ticket.updated", ticket });
  }
  return ticket;
}
