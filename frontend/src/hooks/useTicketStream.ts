import { useEffect, useState } from "react";
import { api, apiBaseUrl as defaultApiBaseUrl } from "../services/api";
import { Ticket, TicketStatus } from "../types/queue";

type ConnectionStatus = "connecting" | "connected" | "reconnecting" | "disabled";

interface UseTicketStreamOptions {
  apiBaseUrl?: string;
  serviceId?: string;
  ticketId?: string;
  patientSafe?: boolean;
  enabled?: boolean;
}

function streamEndpoint(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  const apiBase = base.endsWith("/api") ? base : `${base}/api`;
  return `${apiBase}/v1/queue/stream`;
}

function readObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? value as Record<string, unknown>
    : null;
}

function normalizeStatus(value: unknown): TicketStatus | null {
  if (typeof value !== "string") return null;
  switch (value.toLowerCase()) {
    case "waiting":
      return "waiting";
    case "called":
      return "called";
    case "in_consultation":
    case "in_progress":
      return "in_consultation";
    case "skipped":
      return "skipped";
    case "completed":
      return "completed";
    case "transferred":
      return "transferred";
    case "cancelled":
      return "cancelled";
    default:
      return null;
  }
}

function normalizeTicket(value: unknown): Ticket | null {
  const payload = readObject(value);
  if (!payload) return null;

  const id = typeof payload.id === "string" ? payload.id : payload.ticketId;
  const ticketNumber = typeof payload.ticket_number === "string"
    ? payload.ticket_number
    : payload.ticketNumber;
  const serviceId = typeof payload.service_id === "string" ? payload.service_id : payload.serviceId;
  const status = normalizeStatus(payload.status);
  if (
    typeof id !== "string" ||
    typeof ticketNumber !== "string" ||
    typeof serviceId !== "string" ||
    !status
  ) {
    return null;
  }

  return {
    id,
    ticket_number: ticketNumber,
    service_id: serviceId,
    patient_id: typeof payload.patient_id === "string" ? payload.patient_id : "",
    patient_name: typeof payload.patient_name === "string"
      ? payload.patient_name
      : typeof payload.patientName === "string" ? payload.patientName : "",
    service_name: typeof payload.service_name === "string"
      ? payload.service_name
      : typeof payload.serviceName === "string" ? payload.serviceName : "",
    status,
    created_at: typeof payload.created_at === "string"
      ? payload.created_at
      : typeof payload.updatedAt === "string" ? payload.updatedAt : "",
    patient_lookup_code: typeof payload.patient_lookup_code === "string"
      ? payload.patient_lookup_code
      : undefined
  };
}

function getTicketId(value: unknown): string | null {
  const payload = readObject(value);
  if (!payload) return null;
  if (typeof payload.id === "string") return payload.id;
  return typeof payload.ticketId === "string" ? payload.ticketId : null;
}

export function useTicketStream({
  apiBaseUrl = defaultApiBaseUrl,
  serviceId,
  ticketId,
  patientSafe = false,
  enabled = true
}: UseTicketStreamOptions = {}) {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [status, setStatus] = useState<ConnectionStatus>(enabled ? "connecting" : "disabled");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) {
      setStatus("disabled");
      return;
    }

    let active = true;
    const ticketRevisions = new Map<string, number>();
    const params = new URLSearchParams();
    if (serviceId) params.set("serviceId", serviceId);
    if (ticketId) params.set("ticketId", ticketId);
    const query = params.toString();
    const source = new EventSource(
      `${streamEndpoint(apiBaseUrl)}${query ? `?${query}` : ""}`,
      { withCredentials: true }
    );

    setStatus("connecting");

    const upsertTicket = (incoming: Ticket) => {
      setTickets((current) => {
        const existing = current.find((ticket) => ticket.id === incoming.id);
        const updated = {
          ...existing,
          ...incoming,
          patient_lookup_code: incoming.patient_lookup_code ?? existing?.patient_lookup_code
        };
        const remaining = current.filter((ticket) => ticket.id !== incoming.id);
        return [...remaining, updated].sort((a, b) =>
          a.ticket_number.localeCompare(b.ticket_number, undefined, { numeric: true })
        );
      });
    };
    const bumpTicketRevision = (id: string): number => {
      const revision = (ticketRevisions.get(id) ?? 0) + 1;
      ticketRevisions.set(id, revision);
      return revision;
    };

    const handleOpen = () => {
      setStatus("connected");
      setError(null);
    };
    const handleError = () => setStatus("reconnecting");

    const handleSnapshot = (event: Event) => {
      try {
        const parsed = JSON.parse((event as MessageEvent<string>).data) as unknown;
        const snapshot = readObject(parsed);
        const rows = Array.isArray(parsed)
          ? parsed
          : snapshot && Array.isArray(snapshot.tickets) ? snapshot.tickets : null;
        if (!rows) throw new Error("Queue snapshot has an invalid shape");
        const normalized = rows.map(normalizeTicket).filter((ticket): ticket is Ticket => ticket !== null);
        for (const ticket of tickets) bumpTicketRevision(ticket.id);
        for (const ticket of normalized) bumpTicketRevision(ticket.id);
        setTickets((current) => normalized.map((ticket) => {
          const existing = current.find((currentTicket) => currentTicket.id === ticket.id);
          return {
            ...ticket,
            patient_lookup_code: ticket.patient_lookup_code ?? existing?.patient_lookup_code
          };
        }));
        setStatus("connected");
        setError(null);
      } catch {
        setError("Received an invalid queue snapshot");
      }
    };

    const handleTicketEvent = (event: Event) => {
      let payload: unknown;
      try {
        payload = JSON.parse((event as MessageEvent<string>).data) as unknown;
      } catch {
        setError("Received an invalid ticket update");
        return;
      }

      const id = getTicketId(payload);
      if (!id) {
        setError("Received a ticket update without a ticket ID");
        return;
      }
      const revision = bumpTicketRevision(id);
      const ticket = normalizeTicket(payload);
      if (ticket) {
        upsertTicket(ticket);
        if (ticket.patient_name && ticket.service_name) return;
      }
      const ticketRequest = patientSafe ? api.patientTicket(id) : api.ticket(id);
      void ticketRequest.then((fullTicket) => {
        if (active && ticketRevisions.get(id) === revision) upsertTicket(fullTicket);
      }).catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : "Unable to load ticket update");
      });
    };

    source.addEventListener("open", handleOpen);
    source.addEventListener("error", handleError);
    source.addEventListener("queue.snapshot", handleSnapshot);
    source.addEventListener("ticket.issued", handleTicketEvent);
    source.addEventListener("ticket.called", handleTicketEvent);
    source.addEventListener("ticket.completed", handleTicketEvent);
    source.addEventListener("ticket.updated", handleTicketEvent);

    return () => {
      active = false;
      source.removeEventListener("open", handleOpen);
      source.removeEventListener("error", handleError);
      source.removeEventListener("queue.snapshot", handleSnapshot);
      source.removeEventListener("ticket.issued", handleTicketEvent);
      source.removeEventListener("ticket.called", handleTicketEvent);
      source.removeEventListener("ticket.completed", handleTicketEvent);
      source.removeEventListener("ticket.updated", handleTicketEvent);
      source.close();
    };
  }, [apiBaseUrl, serviceId, ticketId, patientSafe, enabled]);

  return { tickets, status, error };
}
