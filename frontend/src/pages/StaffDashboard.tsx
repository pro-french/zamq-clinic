import { FormEvent, useEffect, useState } from "react";
import { useTicketStream } from "../hooks/useTicketStream";
import { api, CurrentAttendance, StaffProfile } from "../services/api";
import { ServiceType, Ticket, TicketStatus } from "../types/queue";
import PatientTicketView from "./PatientTicketView";
import AdminStaffManagement from "./AdminStaffManagement";
import StaffAttendanceManagement from "./StaffAttendanceManagement";

interface StaffDashboardProps {
  serviceId?: string;
  online: boolean;
  staffProfile: StaffProfile;
  onLogout: () => void;
}

const nextStatus: Partial<Record<TicketStatus, TicketStatus>> = {
  waiting: "called",
  called: "in_consultation",
  in_consultation: "completed"
};

export default function StaffDashboard({ serviceId, online, staffProfile, onLogout }: StaffDashboardProps) {
  const { tickets, error, status } = useTicketStream({ serviceId });
  const [services, setServices] = useState<ServiceType[]>([]);
  const [serviceError, setServiceError] = useState("");
  const [registrationError, setRegistrationError] = useState("");
  const [registering, setRegistering] = useState(false);
  const [issuedTicket, setIssuedTicket] = useState<Ticket | null>(null);
  const [attendance, setAttendance] = useState<CurrentAttendance | null>(null);
  const [attendanceLoading, setAttendanceLoading] = useState(false);
  const [attendanceError, setAttendanceError] = useState("");
  const [attendanceBusy, setAttendanceBusy] = useState(false);
  const activeTickets = tickets.filter((ticket) =>
    ["waiting", "called", "in_consultation", "skipped"].includes(ticket.status)
  );
  const canRegisterPatient = ["RECEPTIONIST", "NURSE", "ADMIN"].includes(staffProfile.role);

  useEffect(() => {
    if (!online) return;
    let active = true;
    setAttendanceLoading(true);
    api.currentAttendance().then((current) => {
      if (active) setAttendance(current);
    }).catch((cause: unknown) => {
      if (active) setAttendanceError(cause instanceof Error ? cause.message : "Unable to load attendance status.");
    }).finally(() => {
      if (active) setAttendanceLoading(false);
    });
    return () => {
      active = false;
    };
  }, [online, staffProfile.id]);

  useEffect(() => {
    if (!canRegisterPatient || !online) return;
    let active = true;
    api.services().then((items) => {
      if (active) setServices(items.filter((service) => service.fee_zmw === 0));
    }).catch((cause: unknown) => {
      if (active) setServiceError(cause instanceof Error ? cause.message : "Unable to load services.");
    });
    return () => {
      active = false;
    };
  }, [canRegisterPatient, online]);

  async function registerPatient(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setRegistrationError("");
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const phone = String(form.get("phone") ?? "").trim();
    const nrc = String(form.get("nrc") ?? "").trim();
    const dateOfBirth = String(form.get("dateOfBirth") ?? "");
    setRegistering(true);
    try {
      const ticket = await api.staffCheckIn({
        fullName: String(form.get("fullName")),
        phone: phone || undefined,
        nrc: nrc || undefined,
        dateOfBirth: dateOfBirth || undefined,
        serviceId: String(form.get("serviceId"))
      });
      setIssuedTicket(ticket);
      formElement.reset();
    } catch (cause) {
      setRegistrationError(cause instanceof Error ? cause.message : "Unable to register patient.");
    } finally {
      setRegistering(false);
    }
  }

  async function advance(id: string, status: TicketStatus) {
    if (!online) {
      window.alert("Reconnect before updating a ticket.");
      return;
    }
    try {
      await api.updateTicketStatus(id, status);
    } catch (cause) {
      window.alert(cause instanceof Error ? cause.message : "Unable to update ticket");
    }
  }

  async function logout() {
    try {
      await api.staffLogout();
      onLogout();
    } catch (cause) {
      window.alert(cause instanceof Error ? cause.message : "Unable to sign out");
    }
  }

  async function updateAttendance(action: "clock-in" | "break-start" | "break-end" | "clock-out") {
    if (action === "clock-out" && !window.confirm("Clock out and end your recorded work shift? Signing out alone does not clock you out.")) return;
    setAttendanceError("");
    setAttendanceBusy(true);
    try {
      if (action === "clock-in") setAttendance(await api.clockIn());
      if (action === "break-start") setAttendance(await api.startBreak());
      if (action === "break-end") setAttendance(await api.endBreak());
      if (action === "clock-out") {
        await api.clockOut();
        setAttendance(null);
      }
    } catch (cause) {
      setAttendanceError(cause instanceof Error ? cause.message : "Unable to update attendance.");
    } finally {
      setAttendanceBusy(false);
    }
  }

  return (
    <section className="panel staff-panel" aria-labelledby="staff-title">
      <div className="section-heading section-heading--row">
        <div>
          <span className="eyebrow">CLINIC OPERATIONS</span>
          <h1 id="staff-title">Staff queue</h1>
          <p>Signed in as {staffProfile.full_name} · {staffProfile.role.replace("_", " ").toLowerCase()}</p>
        </div>
        <div className="staff-actions">
          <span className={online && status === "connected" ? "stream-pill is-live" : "stream-pill"} role="status">
            <span className="stream-pill__dot" aria-hidden="true" />
            {online && status === "connected" ? "Live queue" : online ? "Reconnecting" : "Offline"}
          </span>
          <button className="button button--secondary" type="button" onClick={() => void logout()}>Sign out</button>
        </div>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <section className="attendance-panel" aria-label="Work attendance">
        <div>
          <strong>{attendanceLoading
            ? "Checking attendance..."
            : attendance
              ? attendance.break_started_at ? "On break" : "Clocked in"
              : "Not clocked in"}</strong>
          {attendance && (
            <p>
              {attendance.break_started_at ? "Break started" : "Shift started"}{" "}
              {new Intl.DateTimeFormat("en-ZM", {
                timeZone: "Africa/Lusaka",
                hour: "numeric",
                minute: "2-digit"
              }).format(new Date(attendance.break_started_at ?? attendance.started_at))}
              {" · Breaks are excluded from worked hours"}
            </p>
          )}
          <p>Signing out only ends the app session; use Clock out to end your shift.</p>
        </div>
        <div className="attendance-actions">
          {!attendance ? (
            <button className="button button--primary" type="button" disabled={!online || attendanceBusy || attendanceLoading} onClick={() => void updateAttendance("clock-in")}>
              Clock in
            </button>
          ) : attendance.break_started_at ? (
            <button className="button button--secondary" type="button" disabled={!online || attendanceBusy} onClick={() => void updateAttendance("break-end")}>
              {attendanceBusy ? "Saving..." : "End break"}
            </button>
          ) : (
            <>
              <button className="button button--secondary" type="button" disabled={!online || attendanceBusy} onClick={() => void updateAttendance("break-start")}>
                {attendanceBusy ? "Saving..." : "Start break"}
              </button>
              <button className="button button--secondary" type="button" disabled={!online || attendanceBusy} onClick={() => void updateAttendance("clock-out")}>
                Clock out
              </button>
            </>
          )}
        </div>
      </section>
      {attendanceError && <p className="form-error" role="alert">{attendanceError}</p>}
      {staffProfile.role === "ADMIN" && (
        <>
          <AdminStaffManagement online={online} admin={staffProfile} />
          <StaffAttendanceManagement online={online} />
        </>
      )}
      {canRegisterPatient && (
        <div className="staff-registration">
          <div className="section-heading">
            <span className="eyebrow">ASSISTED CHECK-IN</span>
            <h2>Register a walk-in patient</h2>
            <p>Use an NRC, or a phone number and exact date of birth to prevent duplicate active tickets. Print the ticket for the patient.</p>
          </div>
          <form className="checkin-form staff-registration__form" onSubmit={(event) => void registerPatient(event)}>
            <label className="field">
              Patient full name
              <input name="fullName" autoComplete="name" minLength={2} maxLength={120} required />
            </label>
            <label className="field">
              Phone number <span className="field-optional">(optional)</span>
              <input name="phone" type="tel" autoComplete="tel" inputMode="tel" placeholder="+260 ..." />
            </label>
            <label className="field">
              NRC <span className="field-optional">(optional)</span>
              <input name="nrc" autoComplete="off" placeholder="123456/12/1" maxLength={11} />
            </label>
            <label className="field">
              Date of birth <span className="field-optional">(required without NRC)</span>
              <input name="dateOfBirth" type="date" max={new Date().toISOString().slice(0, 10)} />
            </label>
            <label className="field">
              Free clinic service
              <select name="serviceId" required defaultValue="">
                <option value="" disabled>{services.length ? "Select a service" : "No free services available"}</option>
                {services.map((service) => (
                  <option key={service.id} value={service.id}>{service.name}</option>
                ))}
              </select>
            </label>
            <button className="button button--primary" type="submit" disabled={!online || !services.length || registering}>
              {registering ? "Registering..." : "Register and issue ticket"}
            </button>
          </form>
          {serviceError && <p className="form-error" role="alert">{serviceError}</p>}
          {registrationError && <p className="form-error" role="alert">{registrationError}</p>}
        </div>
      )}
      {issuedTicket && (
        <div className="issued-ticket">
          {issuedTicket.already_active && (
            <p className="inline-notice" role="status">
              This patient already has an active ticket. Reprinting their current ticket instead of creating another.
            </p>
          )}
          <PatientTicketView
            ticket={issuedTicket}
            online={online}
            onFindAnother={() => setIssuedTicket(null)}
          />
        </div>
      )}
      {activeTickets.length === 0 ? (
        <div className="empty-state">
          <span className="empty-state__icon" aria-hidden="true">✓</span>
          <strong>Queue is clear</strong>
          <p>New tickets will appear here automatically.</p>
        </div>
      ) : (
        <div className="table-scroll">
          <table className="queue-table">
            <thead><tr><th>Ticket</th><th>Patient</th><th>Service</th><th>Status</th><th><span className="sr-only">Action</span></th></tr></thead>
            <tbody>{activeTickets.map((ticket) => (
              <tr key={ticket.id}>
                <td data-label="Ticket"><strong className="table-ticket-number">{ticket.ticket_number}</strong></td>
                <td data-label="Patient">{ticket.patient_name}</td>
                <td data-label="Service">{ticket.service_name}</td>
                <td data-label="Status"><span className={`ticket-status ticket-status--${ticket.status}`}>{ticket.status.replace("_", " ")}</span></td>
                <td data-label="Action">
                  {nextStatus[ticket.status] && (
                    <button className="button button--secondary" disabled={!online} onClick={() => void advance(ticket.id, nextStatus[ticket.status]!)}>
                      {nextStatus[ticket.status]?.replace("_", " ")}
                    </button>
                  )}
                </td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}
