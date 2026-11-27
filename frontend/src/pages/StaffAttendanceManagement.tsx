import { FormEvent, useEffect, useMemo, useState } from "react";
import { api, StaffAttendanceRecord } from "../services/api";

const lusakaDate = () => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Africa/Lusaka",
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
}).format(new Date());

const lusakaDateTimeInput = (value: string | null) => {
  if (!value) return "";
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Africa/Lusaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).format(new Date(value)).replace(" ", "T");
};

const localInputToIso = (value: string) => new Date(`${value}:00+02:00`).toISOString();

const formatTime = (value: string | null) => value
  ? new Intl.DateTimeFormat("en-ZM", {
      timeZone: "Africa/Lusaka",
      hour: "numeric",
      minute: "2-digit"
    }).format(new Date(value))
  : "Still open";

const formatDuration = (seconds: number) => {
  const totalMinutes = Math.floor(seconds / 60);
  return `${Math.floor(totalMinutes / 60)}h ${totalMinutes % 60}m`;
};

export default function StaffAttendanceManagement({ online }: { online: boolean }) {
  const [date, setDate] = useState(lusakaDate);
  const [records, setRecords] = useState<StaffAttendanceRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [staffFilter, setStaffFilter] = useState("");
  const [editing, setEditing] = useState<StaffAttendanceRecord | null>(null);
  const [saving, setSaving] = useState(false);

  const staffOptions = useMemo(() => {
    const unique = new Map<string, StaffAttendanceRecord>();
    records.forEach((record) => unique.set(record.staff_id, record));
    return [...unique.values()].sort((a, b) => a.full_name.localeCompare(b.full_name));
  }, [records]);

  useEffect(() => {
    if (!online) return;
    let active = true;
    setLoading(true);
    setError("");
    api.staffAttendance(date, staffFilter || undefined).then((items) => {
      if (active) setRecords(items);
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : "Unable to load attendance records.");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [date, online, staffFilter]);

  async function saveCorrection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    const form = new FormData(event.currentTarget);
    const startedAt = String(form.get("startedAt"));
    const endedAt = String(form.get("endedAt"));
    const reason = String(form.get("reason")).trim();
    if (!startedAt) {
      setError("Enter a clock-in time.");
      return;
    }

    setSaving(true);
    setError("");
    setNotice("");
    try {
      await api.adjustStaffAttendance(editing.id, {
        startedAt: localInputToIso(startedAt),
        endedAt: endedAt ? localInputToIso(endedAt) : null,
        reason
      });
      setEditing(null);
      setNotice(`Attendance corrected for ${editing.full_name}; the change was audit-logged.`);
      setRecords(await api.staffAttendance(date, staffFilter || undefined));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to correct attendance.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="admin-management" aria-labelledby="staff-attendance-title">
      <div className="section-heading">
        <span className="eyebrow">TIME & ATTENDANCE</span>
        <h2 id="staff-attendance-title">Employee working hours</h2>
        <p>Breaks are unpaid and excluded from worked hours. Open shifts from earlier days need review.</p>
      </div>

      <div className="attendance-filters">
        <label className="field">
          Work date
          <input type="date" value={date} onChange={(event) => setDate(event.target.value)} disabled={!online} />
        </label>
        <label className="field">
          Employee
          <select value={staffFilter} onChange={(event) => setStaffFilter(event.target.value)} disabled={!online}>
            <option value="">All employees</option>
            {staffOptions.map((staff) => (
              <option key={staff.staff_id} value={staff.staff_account_id ?? ""}>
                {staff.full_name} · {staff.staff_id}
              </option>
            ))}
          </select>
        </label>
      </div>

      {!online && <p className="inline-notice" role="status">Reconnect to view attendance.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="admin-notice" role="status">{notice}</p>}

      {editing && (
        <form className="checkin-form attendance-correction" onSubmit={(event) => void saveCorrection(event)}>
          <h3>Review attendance · {editing.full_name} ({editing.staff_id})</h3>
          <label className="field">
            Clock-in time
            <input name="startedAt" type="datetime-local" defaultValue={lusakaDateTimeInput(editing.started_at)} required disabled={saving} />
          </label>
          <label className="field">
            Clock-out time
            <input name="endedAt" type="datetime-local" defaultValue={lusakaDateTimeInput(editing.ended_at)} disabled={saving} />
          </label>
          <label className="field attendance-correction__reason">
            Reason for correction
            <input name="reason" minLength={5} maxLength={500} required disabled={saving} placeholder="e.g. power outage; verified with supervisor" />
          </label>
          <p className="field-help">Leave clock-out blank only if the shift is still open. Corrections are recorded in the audit log.</p>
          <div className="attendance-actions">
            <button className="button button--primary" type="submit" disabled={!online || saving}>
              {saving ? "Saving..." : "Save correction"}
            </button>
            <button className="button button--secondary" type="button" disabled={saving} onClick={() => setEditing(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      <div className="table-scroll admin-staff-list">
        <table className="queue-table">
          <thead>
            <tr><th>Employee</th><th>Clock in</th><th>Clock out</th><th>Breaks</th><th>Worked</th><th>Status</th><th>Action</th></tr>
          </thead>
          <tbody>
            {records.map((record) => (
              <tr key={record.id}>
                <td data-label="Employee">{record.full_name}<br /><strong className="table-ticket-number">{record.staff_id}</strong></td>
                <td data-label="Clock in">{formatTime(record.started_at)}</td>
                <td data-label="Clock out">{formatTime(record.ended_at)}</td>
                <td data-label="Breaks">
                  {formatDuration(record.break_seconds)} ({record.breaks.length})
                  {record.breaks.map((breakPeriod, index) => (
                    <small key={`${breakPeriod.started_at}-${index}`} className="attendance-break-detail">
                      Break {index + 1}: {formatTime(breakPeriod.started_at)}–{formatTime(breakPeriod.ended_at)}
                    </small>
                  ))}
                </td>
                <td data-label="Worked"><strong>{formatDuration(record.worked_seconds)}</strong></td>
                <td data-label="Status">{record.requires_review ? "Needs review" : record.ended_at ? "Complete" : "In progress"}</td>
                <td data-label="Action">
                  <button
                    className="button button--secondary"
                    type="button"
                    disabled={!online || saving}
                    onClick={() => {
                      setError("");
                      setNotice("");
                      setEditing(record);
                    }}
                  >
                    {record.requires_review ? "Review / correct" : "Edit times"}
                  </button>
                </td>
              </tr>
            ))}
            {!loading && records.length === 0 && (
              <tr><td colSpan={7}>{online ? "No attendance records for this date." : "Attendance unavailable offline."}</td></tr>
            )}
            {loading && <tr><td colSpan={7}>Loading attendance...</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}
