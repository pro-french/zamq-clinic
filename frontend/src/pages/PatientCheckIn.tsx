import { FormEvent, useEffect, useState } from "react";
import { api, ApiError, MobileMoneyProvider } from "../services/api";
import { ServiceType, Ticket } from "../types/queue";

interface Props {
  onTicketCreated: (ticket: Ticket) => void;
  online: boolean;
}

interface PendingPayment {
  provider: MobileMoneyProvider;
  providerRef: string;
}

const providers: Array<{ value: MobileMoneyProvider; label: string }> = [
  { value: "MTN_MOMO", label: "MTN MoMo" },
  { value: "AIRTEL_MONEY", label: "Airtel Money" },
  { value: "ZAMTEL_KWACHA", label: "Zamtel Kwacha" }
];

function getExistingTicket(error: unknown): Ticket | null {
  if (!(error instanceof ApiError)) return null;
  const ticket = error.body.existingTicket;
  if (!ticket || typeof ticket !== "object") return null;
  const candidate = ticket as Partial<Ticket>;
  return typeof candidate.id === "string" &&
    typeof candidate.ticket_number === "string" &&
    typeof candidate.patient_id === "string" &&
    typeof candidate.service_id === "string" &&
    typeof candidate.patient_name === "string" &&
    typeof candidate.service_name === "string" &&
    typeof candidate.status === "string" &&
    typeof candidate.created_at === "string"
    ? candidate as Ticket
    : null;
}

export default function PatientCheckIn({ onTicketCreated, online }: Props) {
  const [services, setServices] = useState<ServiceType[]>([]);
  const [selectedServiceId, setSelectedServiceId] = useState("");
  const [pendingPayment, setPendingPayment] = useState<PendingPayment | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!online) return;
    let active = true;
    setError("");
    api.services().then((items) => {
      if (active) setServices(items);
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : "Unable to load services");
    });
    return () => {
      active = false;
    };
  }, [online]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (!online) {
      setError("Reconnect to the internet before starting check-in.");
      return;
    }
    const form = new FormData(event.currentTarget);
    const service = services.find((item) => item.id === String(form.get("serviceId")));
    if (!service) {
      setError("Select an available service.");
      return;
    }

    const fullName = String(form.get("fullName")).trim();
    const phone = String(form.get("phone") ?? "").trim();
    const nrc = String(form.get("nrc") ?? "").trim();
    const dateOfBirth = String(form.get("dateOfBirth") ?? "");
    if (!nrc && (!phone || !dateOfBirth)) {
      setError("Enter an NRC, or provide a patient/guardian phone number and date of birth.");
      return;
    }
    try {
      if (service.fee_zmw === 0) {
        onTicketCreated(await api.checkIn({
          fullName,
          phone: phone || undefined,
          nrc: nrc || undefined,
          dateOfBirth: dateOfBirth || undefined,
          serviceId: service.id
        }));
        return;
      }
      if (!phone) {
        setError("A phone number is required to receive the mobile money payment request.");
        return;
      }

      const provider = providers.find((item) => item.value === String(form.get("provider")))?.value;
      if (!provider) {
        setError("Select a mobile money provider.");
        return;
      }
      const patient = await api.createPatient({
        fullName,
        phone,
        nrc: nrc || undefined,
        dateOfBirth: dateOfBirth || undefined
      });
      const payment = await api.initiateMobilePayment({
        patientId: patient.patient_id,
        serviceId: service.id,
        phoneNumber: phone,
        amountZmw: service.fee_zmw,
        provider,
        idempotencyKey: crypto.randomUUID()
      });

      if (payment.status === "SUCCESSFUL" && payment.ticket?.ticketId) {
        onTicketCreated(await api.patientTicket(payment.ticket.ticketId));
        return;
      }
      if (payment.status === "FAILED") {
        setError("Payment was declined. Please check with your provider and try again.");
        return;
      }
      if (!payment.providerRef) {
        setError("Payment was started but no provider reference was returned.");
        return;
      }
      setPendingPayment({ provider, providerRef: payment.providerRef });
    } catch (cause) {
      const existingTicket = getExistingTicket(cause);
      if (existingTicket) {
        onTicketCreated(existingTicket);
      } else {
        setError(cause instanceof Error ? cause.message : "Unable to check in");
      }
    }
  }

  async function verifyPayment() {
    if (!pendingPayment || !online) return;
    setError("");
    try {
      const result = await api.verifyMobilePayment(pendingPayment);
      if (result.paymentStatus === "PENDING") {
        setError("Payment is still pending. Approve the request on your phone, then check again.");
      } else if (result.paymentStatus === "FAILED" || result.paymentStatus === "EXPIRED") {
        setPendingPayment(null);
        setError("Payment was not completed. Please start check-in again.");
      } else if (result.ticket?.ticketId) {
        onTicketCreated(await api.patientTicket(result.ticket.ticketId));
        setPendingPayment(null);
      } else {
        setError("Payment was confirmed; ticket details are not available yet. Check again shortly.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to verify payment");
    }
  }

  const selectedService = services.find((service) => service.id === selectedServiceId);

  return (
    <section className="panel checkin-panel" aria-labelledby="checkin-title">
      <div className="section-heading">
        <span className="eyebrow">WELCOME</span>
        <h1 id="checkin-title">Patient check-in</h1>
        <p>Choose a clinic service and we’ll guide you through the next step.</p>
      </div>
      <form className="checkin-form" onSubmit={submit}>
        <label className="field">Full name
          <input name="fullName" autoComplete="name" minLength={2} maxLength={120} placeholder="e.g. Chipo Banda" required />
        </label>
        <label className="field">Phone number
          <input
            name="phone"
            type="tel"
            autoComplete="tel"
            inputMode="tel"
            minLength={7}
            maxLength={24}
            placeholder="+260 ..."
            required={Boolean(selectedService && selectedService.fee_zmw > 0)}
          />
        </label>
        <label className="field">NRC <span className="field-optional">(optional)</span>
          <input name="nrc" autoComplete="off" placeholder="123456/12/1" maxLength={11} />
        </label>
        <label className="field">Date of birth <span className="field-optional">(required without NRC)</span>
          <input name="dateOfBirth" type="date" max={new Date().toISOString().slice(0, 10)} />
        </label>
        <label className="field">Clinic service
          <select
            name="serviceId"
            required
            value={selectedServiceId}
            onChange={(event) => setSelectedServiceId(event.target.value)}
          >
            <option value="" disabled>{services.length ? "Select a service" : "Loading services..."}</option>
            {services.map((service) => (
              <option key={service.id} value={service.id}>
                {service.name} · {service.fee_zmw === 0 ? "Free" : `ZMW ${service.fee_zmw.toFixed(2)}`}
              </option>
            ))}
          </select>
        </label>
        {selectedService && selectedService.fee_zmw > 0 && (
          <label className="field">Mobile money provider
            <select name="provider" defaultValue="MTN_MOMO">
              {providers.map((provider) => (
                <option key={provider.value} value={provider.value}>{provider.label}</option>
              ))}
            </select>
          </label>
        )}
        <button className="button button--primary checkin-submit" type="submit" disabled={!online || !services.length || Boolean(pendingPayment)}>
          {pendingPayment ? "Payment pending" : "Continue"}
        </button>
      </form>
      {!online && <p className="inline-notice" role="status">Reconnect to load services or continue a payment.</p>}
      {pendingPayment && (
        <div className="payment-pending">
          <span className="payment-pending__icon" aria-hidden="true">…</span>
          <div>
            <strong>Payment request sent</strong>
            <p>Approve it on your phone, then check the status.</p>
          </div>
          <button className="button button--secondary" type="button" onClick={() => void verifyPayment()} disabled={!online}>
            Check status
          </button>
        </div>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      <p className="privacy-note">
        Use an NRC or a patient/guardian phone number with the exact date of birth to prevent duplicate active tickets.
        NRC details are stored as a secure hash, not as the NRC itself.
      </p>
    </section>
  );
}
