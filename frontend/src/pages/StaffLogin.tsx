import { FormEvent, useState } from "react";
import { api, StaffProfile } from "../services/api";

interface StaffLoginProps {
  online: boolean;
  onAuthenticated: (profile: StaffProfile) => void;
}

export default function StaffLogin({ online, onAuthenticated }: StaffLoginProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try {
      const profile = await api.staffLogin({
        staffId: String(form.get("staffId")),
        password: String(form.get("password"))
      });
      onAuthenticated(profile);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to sign in.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel auth-panel" aria-labelledby="staff-login-title">
      <div className="section-heading">
        <span className="eyebrow">STAFF ACCESS</span>
        <h1 id="staff-login-title">Sign in to your clinic</h1>
        <p>Use your 9-character staff ID and password.</p>
      </div>
      <form className="checkin-form" onSubmit={(event) => void submit(event)}>
        <label className="field">
          Staff ID
          <input
            name="staffId"
            type="text"
            autoComplete="username"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="2026D0001"
            minLength={9}
            maxLength={9}
            required
          />
        </label>
        <label className="field">
          Password
          <input
            name="password"
            type="password"
            autoComplete="current-password"
            minLength={1}
            maxLength={128}
            required
          />
        </label>
        <button className="button button--primary checkin-submit" type="submit" disabled={!online || busy}>
          {busy ? "Signing in..." : "Sign in securely"}
        </button>
      </form>
      {!online && <p className="inline-notice" role="status">Connect to the clinic network to sign in.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="auth-note">
        <strong>Staff IDs are issued by clinic administration.</strong>
        <p>Only active, invited clinic staff can access the queue. Contact your administrator if you need an account or a password reset.</p>
      </div>
    </section>
  );
}
