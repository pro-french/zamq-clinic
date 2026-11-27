import { FormEvent, useState } from "react";
import { api } from "../services/api";
import { Ticket } from "../types/queue";

interface PatientLoginProps {
  online: boolean;
  onTicketFound: (ticket: Ticket) => void;
}

export default function PatientLogin({ online, onTicketFound }: PatientLoginProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const form = new FormData(event.currentTarget);
    const ticketNumber = String(form.get("ticketNumber")).trim();
    const accessCode = String(form.get("accessCode")).trim();
    const isLegacyReference = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      .test(ticketNumber);

    setBusy(true);
    try {
      if (isLegacyReference) {
        onTicketFound(await api.patientTicket(ticketNumber));
        return;
      }
      if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,23}$/.test(ticketNumber) || !/^[A-Fa-f0-9]{20}$/.test(accessCode)) {
        setError("Enter your ticket number and the private code shown on your ticket.");
        return;
      }
      onTicketFound(await api.patientTicketByNumber(ticketNumber, accessCode));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to find that ticket.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel auth-panel" aria-labelledby="patient-login-title">
      <div className="section-heading">
        <span className="eyebrow">PATIENT ACCESS</span>
        <h1 id="patient-login-title">Find your ticket</h1>
        <p>Use your ticket number and private code to check its live status.</p>
      </div>
      <form className="checkin-form" onSubmit={(event) => void submit(event)}>
        <label className="field">
          Ticket number
          <input
            name="ticketNumber"
            type="text"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="ZQ-1"
            aria-describedby="ticket-number-help"
            required
          />
        </label>
        <label className="field">
          Private ticket code
          <input
            name="accessCode"
            type="text"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="20-character code"
            aria-describedby="ticket-code-help"
          />
        </label>
        <p id="ticket-number-help" className="field-help">Enter the number and code shown on your ticket. Older private UUID references can also be used in the number field.</p>
        <p id="ticket-code-help" className="sr-only">The private code is printed on your ticket.</p>
        <button className="button button--primary checkin-submit" type="submit" disabled={!online || busy}>
          {busy ? "Looking up ticket..." : "View my ticket"}
        </button>
      </form>
      {!online && <p className="inline-notice" role="status">Connect to the internet to look up a ticket.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="auth-note">
        <strong>Keep your private ticket code confidential.</strong>
        <p>The ticket number alone is not enough to access a ticket. Your name and phone number are never shown in patient lookup.</p>
      </div>
    </section>
  );
}
