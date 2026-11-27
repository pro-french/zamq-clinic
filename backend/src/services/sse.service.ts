import { Response } from "express";
import { createRedisConnection } from "../config/redis";
import { env } from "../config/env";
import type { QueueStreamEvent } from "./queue-events.service";

const QUEUE_UPDATE_CHANNEL = "zamq:queue:updates";
interface QueueClient {
  response: Response;
  id?: string;
  ticketId?: string;
  serviceId?: string;
  ticketNumber?: string;
  publicTicket?: boolean;
  namedEvents: boolean;
}

export interface QueueClientOptions {
  id?: string;
  ticketId?: string;
  serviceId?: string;
  ticketNumber?: string;
  publicTicket?: boolean;
  namedEvents?: boolean;
}

interface QueueStreamMessage {
  queueStreamEvent?: QueueStreamEvent;
  legacyPayload?: unknown;
}

const clients = new Set<QueueClient>();
let publisher: ReturnType<typeof createRedisConnection> | undefined;
let subscriber: ReturnType<typeof createRedisConnection> | undefined;
let heartbeat: NodeJS.Timeout | undefined;

function publicTicketPayload(event: QueueStreamEvent): Record<string, unknown> {
  const payload = typeof event.payload === "object" && event.payload !== null
    ? event.payload as Record<string, unknown>
    : {};
  return {
    id: typeof payload.id === "string" ? payload.id : event.ticketId,
    ticket_number: typeof payload.ticket_number === "string"
      ? payload.ticket_number
      : typeof payload.ticketNumber === "string" ? payload.ticketNumber : event.ticketNumber,
    service_id: typeof payload.service_id === "string"
      ? payload.service_id
      : typeof payload.serviceId === "string" ? payload.serviceId : event.serviceId,
    service_name: typeof payload.service_name === "string"
      ? payload.service_name
      : typeof payload.serviceName === "string" ? payload.serviceName : undefined,
    status: payload.status,
    created_at: typeof payload.created_at === "string"
      ? payload.created_at
      : typeof payload.updatedAt === "string" ? payload.updatedAt : undefined
  };
}

export async function connectQueueStream(): Promise<void> {
  if (!publisher) {
    publisher = createRedisConnection();
    publisher.on("error", (error) => console.error("Queue event publisher Redis error", error));
  }
  if (!subscriber) {
    subscriber = createRedisConnection();
    subscriber.on("error", (error) => console.error("Queue event subscriber Redis error", error));
    subscriber.on("message", (channel, message) => {
      if (channel !== QUEUE_UPDATE_CHANNEL) return;
      let data: unknown;
      try {
        data = JSON.parse(message) as unknown;
      } catch (error) {
        console.error("Unable to parse queue event from Redis", error);
        return;
      }
      if (typeof data !== "object" || data === null) {
        console.error("Queue event from Redis must be a JSON object");
        return;
      }

      const envelope = data as QueueStreamMessage;
      const event = envelope.queueStreamEvent;
      for (const client of clients) {
        if (event) {
          if (client.ticketId && event.ticketId !== client.ticketId) continue;
          if (client.serviceId && event.serviceId !== client.serviceId) continue;
          if (client.ticketNumber && event.ticketNumber?.toUpperCase() !== client.ticketNumber) continue;
          const serialized = JSON.stringify(client.publicTicket ? publicTicketPayload(event) : event.payload);
          writeToClient(client, client.namedEvents
            ? `event: ${event.event}\ndata: ${serialized}\n\n`
            : `data: ${JSON.stringify(envelope.legacyPayload)}\n\n`);
        } else if (client.namedEvents) {
          continue;
        } else {
          writeToClient(client, `data: ${message}\n\n`);
        }
      }
    });
  }
  await subscriber.subscribe(QUEUE_UPDATE_CHANNEL);
}

export async function closeQueueStream(): Promise<void> {
  closeQueueClients();
  const connections = [publisher, subscriber].filter(
    (connection): connection is NonNullable<typeof connection> => Boolean(connection && connection.status !== "end")
  );
  await Promise.all(connections.map((connection) => connection.quit()));
  publisher = undefined;
  subscriber = undefined;
}

function startHeartbeat(): void {
  if (!heartbeat) {
    heartbeat = setInterval(() => {
      for (const client of clients) writeToClient(client, ": keep-alive\n\n");
    }, env.QUEUE_STREAM_HEARTBEAT_MS);
  }
}

export function addQueueClient(response: Response, options: QueueClientOptions = {}): void {
  const client: QueueClient = { response, ...options, namedEvents: options.namedEvents ?? false };
  clients.add(client);
  startHeartbeat();
  response.on("close", () => {
    removeQueueClient(client);
  });
  response.on("error", (error) => {
    console.error("Queue stream response error", error);
    removeQueueClient(client);
  });
  const connected = JSON.stringify({
    clientId: options.id,
    connectedAt: new Date().toISOString()
  });
  writeToClient(client, options.namedEvents
    ? `event: connected\ndata: ${connected}\n\n`
    : "event: connected\ndata: {}\n\n");
}

function removeQueueClient(client: QueueClient): void {
  clients.delete(client);
  if (clients.size === 0 && heartbeat) {
    clearInterval(heartbeat);
    heartbeat = undefined;
  }
}

function writeToClient(client: QueueClient, data: string): void {
  if (client.response.destroyed || client.response.writableEnded) {
    removeQueueClient(client);
    return;
  }
  try {
    client.response.write(data);
  } catch (error) {
    console.error("Unable to write queue stream event", error);
    removeQueueClient(client);
    client.response.destroy();
  }
}

export function closeQueueClients(): void {
  if (heartbeat) clearInterval(heartbeat);
  heartbeat = undefined;
  for (const client of clients) client.response.end();
  clients.clear();
}

export function publishQueueUpdate(data: unknown): void {
  if (!publisher) {
    console.error("Queue update requested before Redis stream was connected");
    return;
  }
  void publisher.publish(QUEUE_UPDATE_CHANNEL, JSON.stringify(data)).catch((error: unknown) => {
    console.error("Unable to publish queue update", error);
  });
}
