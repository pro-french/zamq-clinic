import { ServiceType, Ticket, TicketStatus } from "../types/queue";

export type MobileMoneyProvider = "MTN_MOMO" | "AIRTEL_MONEY" | "ZAMTEL_KWACHA";
export type PaymentStatus = "PENDING" | "SUCCESSFUL" | "FAILED" | "EXPIRED";

export interface PatientRecord {
  patient_id: string;
  full_name: string;
  phone_number: string;
}

export interface PatientTicketDetails {
  id: string;
  ticket_number: string;
  service_id: string;
  service_name: string;
  status: Ticket["status"];
  created_at: string;
  patient_lookup_code: string;
}

export interface StaffProfile {
  id: string;
  full_name: string;
  role: "RECEPTIONIST" | "NURSE" | "DOCTOR" | "ADMIN";
}

export interface StaffAccount {
  id: string;
  staff_id: string;
  full_name: string;
  phone_number: string;
  role: StaffProfile["role"];
  is_active: boolean;
  created_at: string;
}

export interface CurrentAttendance {
  id: string;
  shift_date: string;
  started_at: string;
  ended_at: string | null;
  requires_review: boolean;
  break_started_at: string | null;
}

export interface StaffAttendanceRecord {
  id: string;
  staff_account_id: string | null;
  staff_id: string;
  full_name: string;
  role: StaffProfile["role"];
  shift_date: string;
  started_at: string;
  ended_at: string | null;
  requires_review: boolean;
  reviewed_at: string | null;
  review_note: string | null;
  breaks: Array<{ started_at: string; ended_at: string | null }>;
  elapsed_seconds: number;
  break_seconds: number;
  worked_seconds: number;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: Record<string, unknown>
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface PaymentInitiation {
  paymentId: string;
  providerRef: string | null;
  status: PaymentStatus;
  reused: boolean;
  ticket?: { ticketId: string };
}

export interface PaymentVerification {
  paymentStatus: PaymentStatus;
  alreadyProcessed?: boolean;
  ticket?: { ticketId: string };
}

export const apiBaseUrl = import.meta.env.VITE_API_URL
  ?? (import.meta.env.DEV ? "http://localhost:4000/api" : "/api");

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    ...init,
    credentials: "include",
    headers: { "Content-Type": "application/json", ...init?.headers }
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as Record<string, unknown>;
    const message = typeof body.error === "string" ? body.error : `Request failed (${response.status})`;
    throw new ApiError(message, response.status, body);
  }
  return response.json() as Promise<T>;
}

export const api = {
  staffLogin: (input: { staffId: string; password: string }) =>
    request<StaffProfile>("/auth/staff/login", {
      method: "POST",
      body: JSON.stringify(input)
    }),
  staffSession: () => request<StaffProfile>("/auth/staff/session"),
  staffLogout: () => request<{ loggedOut: boolean }>("/auth/staff/logout", { method: "POST" }),
  staffAccounts: () => request<StaffAccount[]>("/admin/staff"),
  createStaffAccount: (input: {
    fullName: string;
    phone: string;
    role: StaffProfile["role"];
    password: string;
  }) => request<StaffAccount>("/admin/staff", { method: "POST", body: JSON.stringify(input) }),
  updateStaffAccount: (id: string, input: {
    fullName: string;
    phone: string;
    role: StaffProfile["role"];
  }) => request<StaffAccount>(`/admin/staff/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(input)
  }),
  resetStaffPassword: (id: string, password: string) =>
    request<{ id: string; passwordReset: boolean }>(`/admin/staff/${encodeURIComponent(id)}/password-reset`, {
      method: "POST",
      body: JSON.stringify({ password })
    }),
  deactivateStaffAccount: (id: string) =>
    request<{ id: string; is_active: boolean }>(`/admin/staff/${encodeURIComponent(id)}/deactivate`, {
      method: "POST"
    }),
  reactivateStaffAccount: (id: string) =>
    request<{ id: string; is_active: boolean }>(`/admin/staff/${encodeURIComponent(id)}/reactivate`, {
      method: "POST"
    }),
  permanentlyDeleteStaffAccount: (id: string) =>
    request<{ id: string; deleted: boolean }>(`/admin/staff/${encodeURIComponent(id)}`, {
      method: "DELETE"
    }),
  staffAttendance: (date: string, staffId?: string) => {
    const params = new URLSearchParams({ date });
    if (staffId) params.set("staffId", staffId);
    return request<StaffAttendanceRecord[]>(`/admin/staff/attendance?${params.toString()}`);
  },
  adjustStaffAttendance: (id: string, input: { startedAt: string; endedAt: string | null; reason: string }) =>
    request<{ id: string; started_at: string; ended_at: string | null; requires_review: boolean }>(
      `/admin/staff/attendance/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify(input) }
    ),
  currentAttendance: () => request<CurrentAttendance | null>("/staff/attendance/current"),
  clockIn: () => request<CurrentAttendance>("/staff/attendance/clock-in", { method: "POST" }),
  startBreak: () => request<CurrentAttendance>("/staff/attendance/break/start", { method: "POST" }),
  endBreak: () => request<CurrentAttendance>("/staff/attendance/break/end", { method: "POST" }),
  clockOut: () => request<{ id: string; ended_at: string }>("/staff/attendance/clock-out", { method: "POST" }),
  services: () => request<ServiceType[]>("/services"),
  checkIn: (input: {
    fullName: string;
    phone?: string;
    nrc?: string;
    dateOfBirth?: string;
    yearOfBirth?: number;
    serviceId: string;
  }) => request<Ticket>("/intake", { method: "POST", body: JSON.stringify(input) }),
  staffCheckIn: (input: {
    fullName: string;
    phone?: string;
    nrc?: string;
    dateOfBirth?: string;
    serviceId: string;
  }) => request<Ticket>("/staff/intake", { method: "POST", body: JSON.stringify(input) }),
  createPatient: (input: { fullName: string; phone: string; nrc?: string; dateOfBirth?: string }) =>
    request<PatientRecord>("/patients", { method: "POST", body: JSON.stringify(input) }),
  initiateMobilePayment: (input: {
    patientId: string;
    serviceId: string;
    phoneNumber: string;
    amountZmw: number;
    provider: MobileMoneyProvider;
    idempotencyKey: string;
  }) => request<PaymentInitiation>("/v1/payments/initiate", {
    method: "POST",
    body: JSON.stringify(input)
  }),
  verifyMobilePayment: (input: { provider: MobileMoneyProvider; providerRef: string }) =>
    request<PaymentVerification>("/v1/payments/verify", {
      method: "POST",
      body: JSON.stringify(input)
    }),
  queue: () => request<Ticket[]>("/queue"),
  ticket: (id: string) => request<Ticket>(`/tickets/${encodeURIComponent(id)}`),
  patientTicket: async (id: string): Promise<Ticket> => {
    const ticket = await request<PatientTicketDetails>(
      `/patient/tickets/${encodeURIComponent(id)}`
    );
    return { ...ticket, patient_id: "", patient_name: "" };
  },
  patientTicketByNumber: async (ticketNumber: string, accessCode: string): Promise<Ticket> => {
    const ticket = await request<PatientTicketDetails>("/patient/tickets/lookup", {
      method: "POST",
      body: JSON.stringify({ ticketNumber, accessCode })
    });
    return { ...ticket, patient_id: "", patient_name: "" };
  },
  updateTicketStatus: (id: string, status: TicketStatus) =>
    request<Ticket>(`/queue/${encodeURIComponent(id)}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status })
    })
};
