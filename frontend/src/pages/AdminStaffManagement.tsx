import { FormEvent, useEffect, useState } from "react";
import { api, StaffAccount, StaffProfile } from "../services/api";

const staffRoles: StaffProfile["role"][] = ["RECEPTIONIST", "NURSE", "DOCTOR", "ADMIN"];

export default function AdminStaffManagement({
  online,
  admin
}: {
  online: boolean;
  admin: StaffProfile;
}) {
  const [accounts, setAccounts] = useState<StaffAccount[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyAccountId, setBusyAccountId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editingAccount, setEditingAccount] = useState<StaffAccount | null>(null);
  const [resettingPasswordFor, setResettingPasswordFor] = useState<StaffAccount | null>(null);

  useEffect(() => {
    if (!online) return;
    let active = true;
    setLoading(true);
    api.staffAccounts().then((items) => {
      if (active) setAccounts(items);
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : "Unable to load staff accounts.");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [online]);

  async function createAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setNotice("");
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const fullName = String(form.get("fullName")).trim();
    const phone = String(form.get("phone")).trim();
    const role = String(form.get("role")) as StaffProfile["role"];
    const password = String(form.get("password"));
    const confirmation = String(form.get("confirmation"));
    if (password !== confirmation) {
      setError("The passwords do not match.");
      return;
    }
    if (!window.confirm(`Create an active ${role.toLowerCase()} account for ${fullName}?`)) return;

    setSaving(true);
    try {
      const created = await api.createStaffAccount({ fullName, phone, role, password });
      setAccounts((current) => [...current, created].sort((a, b) => a.full_name.localeCompare(b.full_name)));
      formElement.reset();
      setNotice(`Account created for ${created.full_name}. Staff ID: ${created.staff_id}. Share the ID and initial password privately.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to create staff account.");
    } finally {
      setSaving(false);
    }
  }

  async function deactivateAccount(account: StaffAccount) {
    if (account.id === admin.id) {
      setError("You cannot deactivate your own account.");
      return;
    }
    if (!window.confirm(`Deactivate ${account.full_name}'s ${account.role.toLowerCase()} account? They will lose access immediately.`)) return;

    setError("");
    setNotice("");
    setBusyAccountId(account.id);
    try {
      await api.deactivateStaffAccount(account.id);
      setAccounts((current) => current.map((item) =>
        item.id === account.id ? { ...item, is_active: false } : item
      ));
      setNotice(`${account.full_name}'s account is now inactive.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to deactivate staff account.");
    } finally {
      setBusyAccountId("");
    }
  }

  async function reactivateAccount(account: StaffAccount) {
    if (!window.confirm(`Reactivate ${account.full_name}'s ${account.role.toLowerCase()} account? They will regain access.`)) return;

    setError("");
    setNotice("");
    setBusyAccountId(account.id);
    try {
      await api.reactivateStaffAccount(account.id);
      setAccounts((current) => current.map((item) =>
        item.id === account.id ? { ...item, is_active: true } : item
      ));
      setNotice(`${account.full_name}'s account is active again.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to reactivate staff account.");
    } finally {
      setBusyAccountId("");
    }
  }

  async function permanentlyDeleteAccount(account: StaffAccount) {
    if (account.id === admin.id) {
      setError("You cannot permanently delete your own account.");
      return;
    }
    const confirmed = window.confirm(
      `Permanently delete ${account.full_name} (${account.staff_id})? This cannot be undone. Ticket and audit history will be kept with staff attribution.`
    );
    if (!confirmed) return;

    setError("");
    setNotice("");
    setBusyAccountId(account.id);
    try {
      await api.permanentlyDeleteStaffAccount(account.id);
      setAccounts((current) => current.filter((item) => item.id !== account.id));
      setNotice(`${account.full_name}'s account was permanently deleted. Related ticket and audit history was retained.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to permanently delete staff account.");
    } finally {
      setBusyAccountId("");
    }
  }

  async function saveAccountChanges(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingAccount) return;
    const form = new FormData(event.currentTarget);
    const fullName = String(form.get("fullName")).trim();
    const phone = String(form.get("phone")).trim();
    const role = String(form.get("role")) as StaffProfile["role"];
    setError("");
    setNotice("");
    setBusyAccountId(editingAccount.id);
    try {
      const updated = await api.updateStaffAccount(editingAccount.id, { fullName, phone, role });
      setAccounts((current) => current.map((item) => item.id === updated.id ? updated : item)
        .sort((a, b) => a.full_name.localeCompare(b.full_name)));
      setEditingAccount(null);
      setNotice(`Account details updated for ${updated.full_name}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to update staff account.");
    } finally {
      setBusyAccountId("");
    }
  }

  async function resetAccountPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!resettingPasswordFor) return;
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password"));
    const confirmation = String(form.get("confirmation"));
    if (password !== confirmation) {
      setError("The passwords do not match.");
      return;
    }
    if (!window.confirm(`Reset the password for ${resettingPasswordFor.full_name}? Give the new password to them privately.`)) return;

    setError("");
    setNotice("");
    setBusyAccountId(resettingPasswordFor.id);
    try {
      await api.resetStaffPassword(resettingPasswordFor.id, password);
      setResettingPasswordFor(null);
      setNotice(`Password reset for ${resettingPasswordFor.full_name}. Share the new password privately.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to reset staff password.");
    } finally {
      setBusyAccountId("");
    }
  }

  return (
    <section className="admin-management" aria-labelledby="admin-staff-title">
      <div className="section-heading">
        <span className="eyebrow">ADMINISTRATION</span>
        <h2 id="admin-staff-title">Staff accounts</h2>
        <p>Create, deactivate, reactivate, or permanently delete staff access. Ticket and audit history is retained when an account is deleted.</p>
      </div>

      <form className="checkin-form admin-create-form" onSubmit={(event) => void createAccount(event)}>
        <label className="field">
          Full name
          <input name="fullName" autoComplete="name" minLength={2} maxLength={120} required disabled={!online || saving} />
        </label>
        <label className="field">
          Registered work phone
          <input name="phone" type="tel" autoComplete="off" inputMode="tel" placeholder="+260 ..." required disabled={!online || saving} />
        </label>
        <label className="field">
          Staff role
          <select name="role" defaultValue="RECEPTIONIST" required disabled={!online || saving}>
            {staffRoles.map((role) => <option key={role} value={role}>{role.replace("_", " ")}</option>)}
          </select>
        </label>
        <label className="field">
          Temporary password
          <input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required disabled={!online || saving} />
        </label>
        <label className="field">
          Confirm temporary password
          <input name="confirmation" type="password" autoComplete="new-password" minLength={12} maxLength={128} required disabled={!online || saving} />
        </label>
        <p className="field-help">Use at least 12 characters. Give the temporary password to the staff member privately.</p>
        <button className="button button--primary" type="submit" disabled={!online || saving}>
          {saving ? "Creating account..." : "Create staff account"}
        </button>
      </form>

      {!online && <p className="inline-notice" role="status">Reconnect to manage staff accounts.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="admin-notice" role="status">{notice}</p>}

      {editingAccount && (
        <form className="checkin-form admin-create-form admin-account-editor" onSubmit={(event) => void saveAccountChanges(event)}>
          <h3>Edit account · {editingAccount.staff_id}</h3>
          <label className="field">
            Full name
            <input name="fullName" defaultValue={editingAccount.full_name} minLength={2} maxLength={120} required disabled={!online || busyAccountId === editingAccount.id} />
          </label>
          <label className="field">
            Registered work phone
            <input name="phone" type="tel" defaultValue={editingAccount.phone_number} required disabled={!online || busyAccountId === editingAccount.id} />
          </label>
          <label className="field">
            Staff role
            <select name="role" defaultValue={editingAccount.role} required disabled={!online || busyAccountId === editingAccount.id || editingAccount.id === admin.id}>
              {staffRoles.map((role) => <option key={role} value={role}>{role.replace("_", " ")}</option>)}
            </select>
          </label>
          <p className="field-help">
            Staff IDs never change when a role changes.
            {editingAccount.id === admin.id ? " Your own role cannot be changed here." : ""}
          </p>
          <div className="attendance-actions">
            <button className="button button--primary" type="submit" disabled={!online || busyAccountId === editingAccount.id}>
              {busyAccountId === editingAccount.id ? "Saving..." : "Save account"}
            </button>
            <button className="button button--secondary" type="button" onClick={() => setEditingAccount(null)} disabled={busyAccountId === editingAccount.id}>Cancel</button>
          </div>
        </form>
      )}

      {resettingPasswordFor && (
        <form className="checkin-form admin-create-form admin-account-editor" onSubmit={(event) => void resetAccountPassword(event)}>
          <h3>Reset password · {resettingPasswordFor.full_name}</h3>
          <label className="field">
            New password
            <input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required disabled={!online || busyAccountId === resettingPasswordFor.id} />
          </label>
          <label className="field">
            Confirm new password
            <input name="confirmation" type="password" autoComplete="new-password" minLength={12} maxLength={128} required disabled={!online || busyAccountId === resettingPasswordFor.id} />
          </label>
          <p className="field-help">Use at least 12 characters. Passwords are never displayed again after saving; share the new password privately.</p>
          <div className="attendance-actions">
            <button className="button button--primary" type="submit" disabled={!online || busyAccountId === resettingPasswordFor.id}>
              {busyAccountId === resettingPasswordFor.id ? "Resetting..." : "Reset password"}
            </button>
            <button className="button button--secondary" type="button" onClick={() => setResettingPasswordFor(null)} disabled={busyAccountId === resettingPasswordFor.id}>Cancel</button>
          </div>
        </form>
      )}

      <div className="table-scroll admin-staff-list">
        <table className="queue-table">
          <thead>
            <tr><th>Staff ID</th><th>Name</th><th>Work phone</th><th>Role</th><th>Account</th><th><span className="sr-only">Action</span></th></tr>
          </thead>
          <tbody>
            {accounts.map((account) => (
              <tr key={account.id}>
                <td data-label="Staff ID"><strong className="table-ticket-number">{account.staff_id}</strong></td>
                <td data-label="Name">{account.full_name}{account.id === admin.id ? " (you)" : ""}</td>
                <td data-label="Work phone">{account.phone_number}</td>
                <td data-label="Role">{account.role.replace("_", " ").toLowerCase()}</td>
                <td data-label="Account">{account.is_active ? "Active" : "Inactive"}</td>
                <td data-label="Action">
                  <div className="admin-staff-actions">
                    <button
                      className="button button--secondary"
                      type="button"
                      disabled={!online || busyAccountId === account.id}
                      onClick={() => {
                        setError("");
                        setNotice("");
                        setResettingPasswordFor(null);
                        setEditingAccount(account);
                      }}
                    >
                      Edit
                    </button>
                    <button
                      className="button button--secondary"
                      type="button"
                      disabled={!online || busyAccountId === account.id}
                      onClick={() => {
                        setError("");
                        setNotice("");
                        setEditingAccount(null);
                        setResettingPasswordFor(account);
                      }}
                    >
                      Reset password
                    </button>
                    {account.is_active ? (
                      <button
                        className="button button--secondary"
                        type="button"
                        disabled={!online || account.id === admin.id || busyAccountId === account.id}
                        onClick={() => void deactivateAccount(account)}
                      >
                        {busyAccountId === account.id ? "Deactivating..." : "Deactivate"}
                      </button>
                    ) : (
                      <button
                        className="button button--secondary"
                        type="button"
                        disabled={!online || busyAccountId === account.id}
                        onClick={() => void reactivateAccount(account)}
                      >
                        {busyAccountId === account.id ? "Reactivating..." : "Reactivate"}
                      </button>
                    )}
                    <button
                      className="button button--secondary admin-delete-button"
                      type="button"
                      disabled={!online || account.id === admin.id || busyAccountId === account.id}
                      onClick={() => void permanentlyDeleteAccount(account)}
                    >
                      {busyAccountId === account.id ? "Please wait..." : "Delete permanently"}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {!loading && accounts.length === 0 && (
              <tr><td colSpan={6}>{online ? "No staff accounts found." : "Staff list unavailable offline."}</td></tr>
            )}
            {loading && <tr><td colSpan={6}>Loading staff accounts...</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}
