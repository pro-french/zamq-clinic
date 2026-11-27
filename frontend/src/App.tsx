import { useEffect, useState } from "react";
import PatientCheckIn from "./pages/PatientCheckIn";
import PatientLogin from "./pages/PatientLogin";
import PatientTicketView from "./pages/PatientTicketView";
import StaffDashboard from "./pages/StaffDashboard";
import StaffLogin from "./pages/StaffLogin";
import { api, StaffProfile } from "./services/api";
import { Ticket } from "./types/queue";

type View = "checkin" | "patient-ticket" | "staff";
type Theme = "light" | "dark";

const themeStorageKey = "zamq-clinic-theme";

function getInitialTheme(): Theme {
  const savedTheme = window.localStorage.getItem(themeStorageKey);
  if (savedTheme === "light" || savedTheme === "dark") return savedTheme;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export default function App() {
  const demoMode = import.meta.env.VITE_DEMO_MODE === "true";
  const [theme, setTheme] = useState<Theme>(getInitialTheme);
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [view, setView] = useState<View>(() =>
    new URLSearchParams(window.location.hash.slice(1)).has("ticket") ? "patient-ticket" : "checkin"
  );
  const [online, setOnline] = useState(() => navigator.onLine);
  const [staffProfile, setStaffProfile] = useState<StaffProfile | null>(null);
  const [sessionChecked, setSessionChecked] = useState(false);
  const qrTicketId = new URLSearchParams(window.location.hash.slice(1)).get("ticket");
  const [qrTicketLoading, setQrTicketLoading] = useState(() => Boolean(qrTicketId));
  const [qrTicketError, setQrTicketError] = useState("");

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    window.localStorage.setItem(themeStorageKey, theme);
  }, [theme]);

  useEffect(() => {
    const updateOnline = () => setOnline(navigator.onLine);
    window.addEventListener("online", updateOnline);
    window.addEventListener("offline", updateOnline);
    return () => {
      window.removeEventListener("online", updateOnline);
      window.removeEventListener("offline", updateOnline);
    };
  }, []);

  useEffect(() => {
    if (!qrTicketId) return;
    if (!online) {
      setQrTicketLoading(false);
      return;
    }

    let active = true;
    setQrTicketLoading(true);
    setQrTicketError("");
    api.patientTicket(qrTicketId).then((found) => {
      if (active) {
        setTicket(found);
        setView("patient-ticket");
      }
    }).catch((cause: unknown) => {
      if (active) setQrTicketError(cause instanceof Error ? cause.message : "Unable to open this ticket.");
    }).finally(() => {
      if (active) setQrTicketLoading(false);
    });
    return () => {
      active = false;
    };
  }, [online, qrTicketId]);

  useEffect(() => {
    if (!online) {
      setSessionChecked(true);
      return;
    }

    let active = true;
    setSessionChecked(false);
    api.staffSession().then((profile) => {
      if (active) setStaffProfile(profile);
    }).catch(() => {
      if (active) setStaffProfile(null);
    }).finally(() => {
      if (active) setSessionChecked(true);
    });
    return () => {
      active = false;
    };
  }, [online]);

  function showPatientTicket(found: Ticket) {
    setTicket(found);
    setView("patient-ticket");
  }

  return (
    <main className="app-shell">
      <header className="site-header">
        <div className="site-header__inner">
          <a className="brand" href="/" aria-label="ZamQ Clinic home" onClick={(event) => {
            event.preventDefault();
            setView("checkin");
          }}>
            <span className="brand__mark" aria-hidden="true">Z</span>
            <span className="brand__name">ZamQ <span>Clinic</span></span>
          </a>
          <nav className="main-nav" aria-label="Main navigation">
            <button
              className={view === "checkin" ? "main-nav__button is-active" : "main-nav__button"}
              aria-pressed={view === "checkin"}
              onClick={() => setView("checkin")}
            >
              Check in
            </button>
            <button
              className={view === "patient-ticket" ? "main-nav__button is-active" : "main-nav__button"}
              aria-pressed={view === "patient-ticket"}
              onClick={() => setView("patient-ticket")}
            >
              Patient ticket
            </button>
            <button
              className={view === "staff" ? "main-nav__button is-active" : "main-nav__button"}
              aria-pressed={view === "staff"}
              onClick={() => setView("staff")}
            >
              {staffProfile ? "Staff dashboard" : "Staff sign in"}
            </button>
          </nav>
          <span className={online ? "network-status is-online" : "network-status is-offline"} role="status">
            <span className="network-status__dot" aria-hidden="true" />
            {online ? "Online" : "Offline"}
          </span>
          <button
            className="theme-toggle"
            type="button"
            aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            aria-pressed={theme === "dark"}
            title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            onClick={() => setTheme((current) => current === "dark" ? "light" : "dark")}
          >
            <span aria-hidden="true">{theme === "dark" ? "☀" : "☾"}</span>
          </button>
        </div>
        {!online && (
          <div className="offline-banner" role="status">
            You're offline. The app shell is available, but sign-in, check-in, and live queue updates need a connection.
          </div>
        )}
        {demoMode && (
          <div className="demo-banner" role="note">
            Portfolio demo only. Use synthetic information; do not enter real patient or staff data.
          </div>
        )}
      </header>
      <div className="app-content">
        {view === "checkin" && (
          <div className="patient-layout">
            <PatientCheckIn onTicketCreated={setTicket} online={online} />
            {ticket && <PatientTicketView ticket={ticket} online={online} />}
          </div>
        )}
        {view === "patient-ticket" && (
          <div className="auth-layout">
            {qrTicketLoading || (qrTicketId && !online) ? (
              <section className="panel auth-panel" role="status">
                {online ? "Opening your ticket..." : "Reconnect to load your ticket status."}
              </section>
            ) : qrTicketError ? (
              <section className="panel auth-panel" aria-labelledby="qr-ticket-error-title">
                <h1 id="qr-ticket-error-title">Ticket unavailable</h1>
                <p className="form-error" role="alert">{qrTicketError}</p>
              </section>
            ) : ticket
              ? <PatientTicketView
                ticket={ticket}
                online={online}
                onFindAnother={() => setTicket(null)}
              />
              : <PatientLogin online={online} onTicketFound={showPatientTicket} />}
          </div>
        )}
        {view === "staff" && (
          <div className="auth-layout">
            {!sessionChecked ? (
              <section className="panel auth-panel" role="status">Checking staff session...</section>
            ) : staffProfile ? (
              <StaffDashboard
                online={online}
                staffProfile={staffProfile}
                onLogout={() => {
                  setStaffProfile(null);
                  setView("staff");
                }}
              />
            ) : (
              <StaffLogin online={online} onAuthenticated={(profile) => setStaffProfile(profile)} />
            )}
          </div>
        )}
      </div>
      <footer className="site-footer">ZamQ Clinic <span>·</span> Queue updates use a lightweight live connection</footer>
    </main>
  );
}
