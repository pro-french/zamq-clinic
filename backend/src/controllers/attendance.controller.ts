import { NextFunction, Response } from "express";
import { PoolClient } from "pg";
import { z } from "zod";
import { AuthenticatedRequest } from "../middleware/auth";
import { pool } from "../config/db";
import {
  getCurrentAttendance,
  insertAttendanceEvent,
  openShiftForToday,
  startOrResumeAttendanceShift
} from "../services/staff-attendance.service";

export const attendanceAdjustmentSchema = z.object({
  startedAt: z.string().datetime({ offset: true }),
  endedAt: z.string().datetime({ offset: true }).nullable(),
  reason: z.string().trim().min(5).max(500)
});

function requireUser(req: AuthenticatedRequest, res: Response): string | null {
  if (!req.user) {
    res.status(401).json({ error: "Authentication required" });
    return null;
  }
  return req.user.id;
}

async function getAccountSnapshot(client: PoolClient, userId: string) {
  const result = await client.query<{
    staff_id: string;
    full_name: string;
    role: string;
  }>(
    `SELECT staff_id, full_name, role::TEXT AS role
     FROM users WHERE user_id = $1 AND is_active = TRUE`,
    [userId]
  );
  const account = result.rows[0];
  if (!account) throw new Error("Active staff account not found");
  return { staffId: account.staff_id, fullName: account.full_name, role: account.role };
}

export async function getMyAttendance(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const userId = requireUser(req, res);
  if (!userId) return;
  try {
    res.setHeader("Cache-Control", "no-store");
    res.json(await getCurrentAttendance(userId));
  } catch (error) {
    next(error);
  }
}

export async function clockIn(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const userId = requireUser(req, res);
  if (!userId) return;
  try {
    await startOrResumeAttendanceShift(userId);
    res.status(200).json(await getCurrentAttendance(userId));
  } catch (error) {
    next(error);
  }
}

export async function startBreak(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const userId = requireUser(req, res);
  if (!userId) return;
  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const active = await openShiftForToday(client, userId);
    if (!active) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "Clock in before starting a break." });
      return;
    }

    const openBreak = await client.query<{ break_id: string }>(
      `SELECT break_id FROM staff_breaks
       WHERE shift_id = $1 AND ended_at IS NULL
       FOR UPDATE`,
      [active.shiftId]
    );
    if (openBreak.rows[0]) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "A break is already in progress." });
      return;
    }

    await client.query("INSERT INTO staff_breaks (shift_id) VALUES ($1)", [active.shiftId]);
    await insertAttendanceEvent(client, {
      shiftId: active.shiftId,
      actorId: userId,
      actorSnapshot: active.snapshot,
      eventType: "break_started"
    });
    await client.query("COMMIT");
    res.json(await getCurrentAttendance(userId));
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    next(error);
  } finally {
    client?.release();
  }
}

export async function endBreak(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const userId = requireUser(req, res);
  if (!userId) return;
  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const active = await openShiftForToday(client, userId);
    if (!active) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "No active shift found." });
      return;
    }
    const openBreak = await client.query<{ break_id: string }>(
      `SELECT break_id FROM staff_breaks
       WHERE shift_id = $1 AND ended_at IS NULL
       FOR UPDATE`,
      [active.shiftId]
    );
    if (!openBreak.rows[0]) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "There is no break in progress." });
      return;
    }

    await client.query("UPDATE staff_breaks SET ended_at = NOW() WHERE break_id = $1", [openBreak.rows[0].break_id]);
    await insertAttendanceEvent(client, {
      shiftId: active.shiftId,
      actorId: userId,
      actorSnapshot: active.snapshot,
      eventType: "break_ended"
    });
    await client.query("COMMIT");
    res.json(await getCurrentAttendance(userId));
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    next(error);
  } finally {
    client?.release();
  }
}

export async function clockOut(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const userId = requireUser(req, res);
  if (!userId) return;
  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const active = await openShiftForToday(client, userId);
    if (!active) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "No active shift found." });
      return;
    }

    const openBreak = await client.query<{ break_id: string }>(
      `SELECT break_id FROM staff_breaks
       WHERE shift_id = $1 AND ended_at IS NULL
       FOR UPDATE`,
      [active.shiftId]
    );
    if (openBreak.rows[0]) {
      await client.query("UPDATE staff_breaks SET ended_at = NOW() WHERE break_id = $1", [openBreak.rows[0].break_id]);
      await insertAttendanceEvent(client, {
        shiftId: active.shiftId,
        actorId: userId,
        actorSnapshot: active.snapshot,
        eventType: "break_ended",
        details: { endedWithClockOut: true }
      });
    }
    const updatedShift = await client.query<{ ended_at: Date }>(
      "UPDATE staff_shifts SET ended_at = NOW() WHERE shift_id = $1 RETURNING ended_at",
      [active.shiftId]
    );
    await insertAttendanceEvent(client, {
      shiftId: active.shiftId,
      actorId: userId,
      actorSnapshot: active.snapshot,
      eventType: "clock_out"
    });
    await client.query("COMMIT");
    res.json({ id: active.shiftId, ended_at: updatedShift.rows[0].ended_at });
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    next(error);
  } finally {
    client?.release();
  }
}

export async function listStaffAttendance(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const date = z.string().date().safeParse(req.query.date);
  if (!date.success) {
    res.status(400).json({ error: "Enter a valid attendance date (YYYY-MM-DD)." });
    return;
  }
  const staffId = req.query.staffId === undefined
    ? undefined
    : z.string().uuid().safeParse(req.query.staffId);
  if (staffId && !staffId.success) {
    res.status(400).json({ error: "Invalid staff account ID." });
    return;
  }

  try {
    const result = await pool.query(
      `WITH break_totals AS (
         SELECT shift_id,
                SUM(EXTRACT(EPOCH FROM (COALESCE(ended_at, NOW()) - started_at))) AS break_seconds,
                jsonb_agg(jsonb_build_object(
                  'started_at', started_at,
                  'ended_at', ended_at
                ) ORDER BY started_at) AS breaks
         FROM staff_breaks
         GROUP BY shift_id
       )
       SELECT shift.shift_id AS id,
              shift.staff_user_id AS staff_account_id,
              COALESCE(shift.staff_snapshot->>'staffId', account.staff_id) AS staff_id,
              COALESCE(shift.staff_snapshot->>'fullName', account.full_name) AS full_name,
              COALESCE(shift.staff_snapshot->>'role', account.role::TEXT) AS role,
              shift.shift_date::TEXT AS shift_date,
              shift.started_at,
              shift.ended_at,
              shift.requires_review
                OR (shift.ended_at IS NULL AND shift.shift_date < (NOW() AT TIME ZONE 'Africa/Lusaka')::DATE)
                AS requires_review,
              shift.reviewed_at,
              shift.review_note,
              COALESCE(break_totals.breaks, '[]'::JSONB) AS breaks,
              EXTRACT(EPOCH FROM (COALESCE(shift.ended_at, NOW()) - shift.started_at))::FLOAT8
                AS elapsed_seconds,
              COALESCE(break_totals.break_seconds, 0)::FLOAT8 AS break_seconds,
              GREATEST(
                0,
                EXTRACT(EPOCH FROM (COALESCE(shift.ended_at, NOW()) - shift.started_at))
                  - COALESCE(break_totals.break_seconds, 0)
              )::FLOAT8 AS worked_seconds
       FROM staff_shifts AS shift
       LEFT JOIN users AS account ON account.user_id = shift.staff_user_id
       LEFT JOIN break_totals ON break_totals.shift_id = shift.shift_id
       WHERE shift.shift_date = $1::DATE
         AND ($2::UUID IS NULL OR shift.staff_user_id = $2)
       ORDER BY full_name, shift.started_at`,
      [date.data, staffId?.success ? staffId.data : null]
    );
    res.setHeader("Cache-Control", "no-store");
    res.json(result.rows);
  } catch (error) {
    next(error);
  }
}

export async function adjustStaffAttendance(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const adminId = requireUser(req, res);
  if (!adminId) return;
  const parsedId = z.string().uuid().safeParse(req.params.shiftId);
  const adjustment = attendanceAdjustmentSchema.safeParse(req.body);
  if (!parsedId.success || !adjustment.success) {
    res.status(400).json({ error: "Invalid attendance correction." });
    return;
  }
  const startedAt = new Date(adjustment.data.startedAt);
  const endedAt = adjustment.data.endedAt ? new Date(adjustment.data.endedAt) : null;
  if (endedAt && endedAt < startedAt) {
    res.status(400).json({ error: "Clock-out time must be after clock-in time." });
    return;
  }
  if (startedAt > new Date() || (endedAt && endedAt > new Date())) {
    res.status(400).json({ error: "Attendance times cannot be in the future." });
    return;
  }

  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const current = await client.query<{
      staff_user_id: string | null;
      staff_snapshot: Record<string, unknown>;
      shift_date: string;
      started_at: Date;
      ended_at: Date | null;
    }>(
      `SELECT staff_user_id, staff_snapshot, shift_date::TEXT AS shift_date, started_at, ended_at
       FROM staff_shifts
       WHERE shift_id = $1
       FOR UPDATE`,
      [parsedId.data]
    );
    const shift = current.rows[0];
    if (!shift) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Attendance record not found." });
      return;
    }
    const breakBounds = await client.query<{
      first_break: Date | null;
      last_break: Date | null;
      open_break_start: Date | null;
    }>(
      `SELECT MIN(started_at) AS first_break,
              MAX(ended_at) AS last_break,
              MAX(started_at) FILTER (WHERE ended_at IS NULL) AS open_break_start
       FROM staff_breaks
       WHERE shift_id = $1`,
      [parsedId.data]
    );
    const {
      first_break: firstBreak,
      last_break: lastBreak,
      open_break_start: openBreakStart
    } = breakBounds.rows[0];
    if (firstBreak && startedAt > firstBreak) {
      await client.query("ROLLBACK");
      res.status(400).json({ error: "Clock-in time cannot be later than a recorded break." });
      return;
    }
    if (endedAt && lastBreak && endedAt < lastBreak) {
      await client.query("ROLLBACK");
      res.status(400).json({ error: "Clock-out time cannot be earlier than a recorded break." });
      return;
    }
    if (endedAt && openBreakStart && endedAt < openBreakStart) {
      await client.query("ROLLBACK");
      res.status(400).json({ error: "Clock-out time cannot be earlier than an open break." });
      return;
    }
    const adminSnapshot = await getAccountSnapshot(client, adminId);
    const correctedShiftDate = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Africa/Lusaka",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(startedAt);
    const oldValue = {
      shiftDate: shift.shift_date,
      startedAt: shift.started_at,
      endedAt: shift.ended_at
    };
    const newValue = {
      shiftDate: correctedShiftDate,
      startedAt: startedAt.toISOString(),
      endedAt: endedAt?.toISOString() ?? null,
      reason: adjustment.data.reason
    };
    if (endedAt) {
      await client.query(
        `UPDATE staff_breaks
         SET ended_at = $2
         WHERE shift_id = $1 AND ended_at IS NULL`,
        [parsedId.data, endedAt]
      );
    }
    await client.query(
      `UPDATE staff_shifts
       SET shift_date = ($2::TIMESTAMPTZ AT TIME ZONE 'Africa/Lusaka')::DATE,
           started_at = $2,
           ended_at = $3,
           requires_review = ($3::TIMESTAMPTZ IS NULL),
           reviewed_by = $4,
           reviewed_by_snapshot = $5,
           reviewed_at = NOW(),
           review_note = $6
       WHERE shift_id = $1`,
      [parsedId.data, startedAt, endedAt, adminId, adminSnapshot, adjustment.data.reason]
    );
    await insertAttendanceEvent(client, {
      shiftId: parsedId.data,
      actorId: adminId,
      actorSnapshot: adminSnapshot,
      eventType: "admin_adjusted",
      details: { oldValue, ...newValue }
    });
    await client.query(
      `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, old_value, new_value, reason)
       VALUES ($1, 'staff.attendance_adjusted', 'staff_shift', $2, $3, $4, $5)`,
      [adminId, parsedId.data, oldValue, newValue, adjustment.data.reason]
    );
    await client.query("COMMIT");
    res.json({ id: parsedId.data, started_at: startedAt, ended_at: endedAt, requires_review: !endedAt });
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    next(error);
  } finally {
    client?.release();
  }
}
