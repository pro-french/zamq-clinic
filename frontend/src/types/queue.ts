export type TicketStatus =
  | "waiting"
  | "called"
  | "in_consultation"
  | "skipped"
  | "completed"
  | "transferred"
  | "cancelled";

export interface Ticket {
  id: string;
  ticket_number: string;
  patient_id: string;
  service_id: string;
  patient_name: string;
  service_name: string;
  status: TicketStatus;
  created_at: string;
  patient_lookup_code?: string;
  already_active?: boolean;
}

export interface ServiceType {
  id: string;
  code: string;
  name: string;
  fee_zmw: number;
  avg_duration_mins: number;
}
