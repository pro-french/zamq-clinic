import { useState } from "react";
import { useEffect } from "react";
import QRCode from "qrcode";
import { useTicketStream } from "../hooks/useTicketStream";
import { Ticket } from "../types/queue";

export default function PatientTicketView({
  ticket,
  online,
  onFindAnother
}: {
  ticket: Ticket;
  online: boolean;
  onFindAnother?: () => void;
}) {
  const [copiedCode, setCopiedCode] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const [qrCode, setQrCode] = useState("");
  const [qrError, setQrError] = useState("");
  const { tickets, status } = useTicketStream({
    serviceId: ticket.service_id,
    ticketId: ticket.id,
    patientSafe: true
  });
  const streamedTicket = tickets.find((current) => current.id === ticket.id);
  const liveTicket = streamedTicket
    ? {
      ...ticket,
      ...streamedTicket,
      patient_lookup_code: streamedTicket.patient_lookup_code ?? ticket.patient_lookup_code
    }
    : ticket;
  const statusLabel = liveTicket.status.replace("_", " ");
  const ticketCode = liveTicket.patient_lookup_code ?? liveTicket.id;

  useEffect(() => {
    let active = true;
    const defaultAppUrl = `${window.location.origin}${window.location.pathname}`;
    const ticketUrl = new URL(import.meta.env.VITE_PUBLIC_APP_URL ?? defaultAppUrl);
    ticketUrl.search = "";
    ticketUrl.hash = `ticket=${encodeURIComponent(ticket.id)}`;
    setQrCode("");
    setQrError("");
    QRCode.toDataURL(ticketUrl.toString(), { errorCorrectionLevel: "M", margin: 1, width: 192 })
      .then((dataUrl) => {
        if (active) setQrCode(dataUrl);
      })
      .catch(() => {
        if (active) setQrError("QR code could not be generated. The ticket number is still valid.");
      });
    return () => {
      active = false;
    };
  }, [ticket.id]);

  return (
    <section className="panel ticket-panel" aria-labelledby="ticket-title">
      <div className="ticket-panel__topline">
        <span className="eyebrow">YOUR VISIT</span>
        <span className={online && status === "connected" ? "stream-pill is-live" : "stream-pill"}>
          <span className="stream-pill__dot" aria-hidden="true" />
          {online && status === "connected" ? "Live" : online ? "Reconnecting" : "Offline"}
        </span>
      </div>
      <p className="ticket-service">{liveTicket.service_name}</p>
      <h2 id="ticket-title" className="ticket-number">{liveTicket.ticket_number}</h2>
      {qrCode && (
        <div className="ticket-qr">
          <img src={qrCode} alt={`Scan to check status for ${liveTicket.ticket_number}`} />
          <p>Scan to check your queue status</p>
        </div>
      )}
      {qrError && <p className="field-help" role="status">{qrError}</p>}
      <button
        className="button button--primary ticket-print-button"
        type="button"
        disabled={!qrCode}
        onClick={() => window.print()}
      >
        {qrCode ? "Print ticket" : "Preparing QR code..."}
      </button>
      <div className="ticket-reference">
        <div>
          <span>{liveTicket.patient_lookup_code ? "Private ticket code" : "Private reference (older ticket)"}</span>
          <code>{ticketCode}</code>
        </div>
        <button
          className="button button--secondary"
          type="button"
          onClick={async () => {
            if (!navigator.clipboard) {
              setCopiedCode(false);
              setCopyError(true);
              return;
            }
            try {
              await navigator.clipboard.writeText(ticketCode);
              setCopiedCode(true);
              setCopyError(false);
            } catch {
              setCopiedCode(false);
              setCopyError(true);
            }
          }}
        >
          {copiedCode ? "Copied" : "Copy"}
        </button>
      </div>
      {copyError && <p className="field-help">Copy is unavailable here. You can select the reference above.</p>}
      <div className={`ticket-status ticket-status--${liveTicket.status}`}>
        {statusLabel}
      </div>
      {liveTicket.status === "called" && (
        <div className="ticket-callout" role="status">
          <span className="ticket-callout__icon" aria-hidden="true">!</span>
          <p>Your turn is ready. Please listen for your ticket to be called.</p>
        </div>
      )}
      <p className="ticket-caption">
        {online
          ? status === "connected" ? "We’ll keep this ticket updated automatically." : "Showing your last known ticket status while reconnecting."
          : "Showing your last known ticket status. Reconnect for live updates."}
        {" "}Keep the ticket private; its QR code opens this ticket’s status only.
      </p>
      {onFindAnother && (
        <button className="button button--secondary ticket-another" type="button" onClick={onFindAnother}>
          Look up another ticket
        </button>
      )}
    </section>
  );
}
