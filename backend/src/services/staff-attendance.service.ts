import { PoolClient } from "pg";
import { pool } from "../config/db";

interface StaffSnapshot {
  staffId: string;
  fullName: string;
  role: string;
}

export interface CurrentAttendance {
  id: string;
  shift_date: string;
  started_at: string;
  ended_at: string | null;
  requires_review: boolean;
  break_started_at: string | null;
}

async function getStaffSnapshot(client: PoolClient, userId: string): Promise<StaffSnapshot> {
  const result = await client.query<{
    staff_id: string;
    full_name: string;
    role: string;
  }>(
    `SELECT staff_id, full_name, role::TEXT AS role
     FROM users
     WHERE user_id = $1 AND is_active = TRUE
       AND role IN ('RECEPTIONIST', 'NURSE', 'DOCTOR', 'ADMIN')`,
    [userId]
  );
  const account = result.rows[0];
  if (!account) throw new Error("Active staff account not found");
  return { staffId: account.staff_id, fullName: account.full_name, role: account.role };
}

export async function insertAttendanceEvent(
  client: PoolClient,
  input: {
    shiftId: string;
    actorId: string;
    actorSnapshot: StaffSnapshot;
    eventType: string;
    details?: Record<string, unknown>;
  }
): Promise<void> {
  await client.query(
    `INSERT INTO staff_attendance_events
       (shift_id, actor_user_id, actor_snapshot, event_type, details)
     VALUES ($1, $2, $3, $4, $5)`,
    [input.shiftId, input.actorId, input.actorSnapshot, input.eventType, input.details ?? {}]
  );
}

export async function startOrResumeAttendanceShift(userId: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [userId]);
    const snapshot = await getStaffSnapshot(client, userId);
    const existing = await client.query<{ shift_id: string }>(
      `SELECT shift_id
       FROM staff_shifts
       WHERE staff_user_id = $1
         AND shift_date = (NOW() AT TIME ZONE 'Africa/Lusaka')::DATE
         AND ended_at IS NULL
       ORDER BY started_at DESC
       LIMIT 1
       FOR UPDATE`,
      [userId]
    );

    if (existing.rows[0]) {
      await insertAttendanceEvent(client, {
        shiftId: existing.rows[0].shift_id,
        actorId: userId,
        actorSnapshot: snapshot,
        eventType: "session_resumed"
      });
    } else {
      const shift = await client.query<{ shift_id: string }>(
        `INSERT INTO staff_shifts (staff_user_id, staff_snapshot, shift_date)
         VALUES ($1, $2, (NOW() AT TIME ZONE 'Africa/Lusaka')::DATE)
         RETURNING shift_id`,
        [userId, snapshot]
      );
      await insertAttendanceEvent(client, {
        shiftId: shift.rows[0].shift_id,
        actorId: userId,
        actorSnapshot: snapshot,
        eventType: "clock_in"
      });
    }

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function getCurrentAttendance(userId: string): Promise<CurrentAttendance | null> {
  const result = await pool.query<CurrentAttendance>(
    `SELECT shift.shift_id AS id, shift.shift_date::TEXT AS shift_date,
            shift.started_at, shift.ended_at, shift.requires_review,
            active_break.started_at AS break_started_at
     FROM staff_shifts AS shift
     LEFT JOIN LATERAL (
       SELECT started_at
       FROM staff_breaks
       WHERE shift_id = shift.shift_id AND ended_at IS NULL
       LIMIT 1
     ) AS active_break ON TRUE
     WHERE shift.staff_user_id = $1
       AND shift.shift_date = (NOW() AT TIME ZONE 'Africa/Lusaka')::DATE
       AND shift.ended_at IS NULL
     ORDER BY shift.started_at DESC
     LIMIT 1`,
    [userId]
  );
  return result.rows[0] ?? null;
}

export async function openShiftForToday(
  client: PoolClient,
  userId: string
): Promise<{ shiftId: string; snapshot: StaffSnapshot } | null> {
  const snapshot = await getStaffSnapshot(client, userId);
  const result = await client.query<{ shift_id: string }>(
    `SELECT shift_id
     FROM staff_shifts
     WHERE staff_user_id = $1
       AND shift_date = (NOW() AT TIME ZONE 'Africa/Lusaka')::DATE
       AND ended_at IS NULL
     ORDER BY started_at DESC
     LIMIT 1
     FOR UPDATE`,
    [userId]
  );
  return result.rows[0] ? { shiftId: result.rows[0].shift_id, snapshot } : null;
}

