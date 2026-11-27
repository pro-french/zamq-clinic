import { publishQueueUpdate } from "./sse.service";

export type QueueEventName =
  | "ticket.issued"
  | "ticket.called"
  | "ticket.completed"
  | "ticket.updated"
  | "queue.snapshot";

export interface QueueStreamEvent {
  event: QueueEventName;
  ticketId?: string;
  serviceId?: string;
  ticketNumber?: string;
  payload: unknown;
}

export function publishQueueEvent(
  event: QueueStreamEvent,
  legacyPayload: unknown = event.payload
): void {
  publishQueueUpdate({
    queueStreamEvent: event,
    legacyPayload
  });
}
