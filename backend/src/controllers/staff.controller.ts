import { NextFunction, Response } from "express";
import { PoolClient } from "pg";
import { z } from "zod";
import { AuthenticatedRequest } from "../middleware/auth";
import { pool } from "../config/db";
import { hashPassword } from "../utils/password";
import { zambianPhoneSchema } from "../utils/phone";
import { allocateStaffId } from "../utils/staff-id";

const staffRoles = ["RECEPTIONIST", "NURSE", "DOCTOR", "ADMIN"] as const;

export const createStaffAccountSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  phone: zambianPhoneSchema,
  role: z.enum(staffRoles),
  password: z.string().min(12).max(128)
});

export const updateStaffAccountSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  phone: zambianPhoneSchema,
  role: z.enum(staffRoles)
});

export const resetStaffPasswordSchema = z.object({
  password: z.string().min(12).max(128)
});

interface StaffAccountRow {
  id: string;
  staff_id: string;
  full_name: string;
  phone_number: string;
  role: typeof staffRoles[number];
  is_active: boolean;
  created_at: Date;
}

export async function listStaffAccounts(
  _req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const result = await pool.query<StaffAccountRow>(
      `SELECT user_id AS id, staff_id, full_name, phone_number, role::text AS role,
              is_active, created_at
       FROM users
       WHERE role IN ('RECEPTIONIST', 'NURSE', 'DOCTOR', 'ADMIN')
       ORDER BY is_active DESC, full_name ASC`
    );
    res.setHeader("Cache-Control", "no-store");
    res.json(result.rows);
  } catch (error) {
    next(error);
  }
}

export async function createStaffAccount(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }

  const { fullName, phone, role, password } = req.body as z.infer<typeof createStaffAccountSchema>;
  let passwordHash: string;
  try {
    passwordHash = await hashPassword(password);
  } catch (error) {
    next(error);
    return;
  }

  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const staffId = await allocateStaffId(client, role);
    const result = await client.query<StaffAccountRow>(
      `INSERT INTO users (staff_id, full_name, phone_number, role, password_hash)
       VALUES ($1, $2, $3, $4::user_role, $5)
       RETURNING user_id AS id, staff_id, full_name, phone_number, role::text AS role,
                 is_active, created_at`,
      [staffId, fullName, phone, role, passwordHash]
    );
    const account = result.rows[0];
    await client.query(
      `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, new_value)
       VALUES ($1, 'staff.account_created', 'user', $2, $3)`,
      [req.user.id, account.id, { staffId, fullName, phone, role }]
    );
    await client.query("COMMIT");
    res.status(201).json(account);
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
      res.status(409).json({ error: "A staff account already uses that phone number." });
      return;
    }
    next(error);
  } finally {
    client?.release();
  }
}

export async function updateStaffAccount(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  const parsedId = z.string().uuid().safeParse(req.params.id);
  if (!parsedId.success) {
    res.status(400).json({ error: "Invalid staff account ID." });
    return;
  }
  const { fullName, phone, role } = req.body as z.infer<typeof updateStaffAccountSchema>;

  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const activeAdmins = await client.query<{ user_id: string }>(
      `SELECT user_id
       FROM users
       WHERE role = 'ADMIN' AND is_active = TRUE
       ORDER BY user_id
       FOR UPDATE`
    );
    const current = await client.query<StaffAccountRow>(
      `SELECT user_id AS id, staff_id, full_name, phone_number, role::TEXT AS role,
              is_active, created_at
       FROM users
       WHERE user_id = $1 AND role IN ('RECEPTIONIST', 'NURSE', 'DOCTOR', 'ADMIN')
       FOR UPDATE`,
      [parsedId.data]
    );
    const existing = current.rows[0];
    if (!existing) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Staff account not found." });
      return;
    }
    if (existing.id === req.user.id && role !== existing.role) {
      await client.query("ROLLBACK");
      res.status(400).json({ error: "You cannot change your own role." });
      return;
    }
    if (existing.is_active && existing.role === "ADMIN" && role !== "ADMIN" && activeAdmins.rows.length <= 1) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "The last active administrator cannot be changed to another role." });
      return;
    }

    const updated = await client.query<StaffAccountRow>(
      `UPDATE users
       SET full_name = $2, phone_number = $3, role = $4::user_role
       WHERE user_id = $1
       RETURNING user_id AS id, staff_id, full_name, phone_number, role::TEXT AS role,
                 is_active, created_at`,
      [parsedId.data, fullName, phone, role]
    );
    await client.query(
      `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, old_value, new_value)
       VALUES ($1, 'staff.account_updated', 'user', $2, $3, $4)`,
      [
        req.user.id,
        existing.id,
        { fullName: existing.full_name, phone: existing.phone_number, role: existing.role },
        { fullName, phone, role, staffId: existing.staff_id }
      ]
    );
    await client.query("COMMIT");
    res.json(updated.rows[0]);
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
      res.status(409).json({ error: "A staff account already uses that phone number." });
      return;
    }
    next(error);
  } finally {
    client?.release();
  }
}

export async function resetStaffPassword(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  const parsedId = z.string().uuid().safeParse(req.params.id);
  if (!parsedId.success) {
    res.status(400).json({ error: "Invalid staff account ID." });
    return;
  }

  const { password } = req.body as z.infer<typeof resetStaffPasswordSchema>;
  let client: PoolClient | undefined;
  try {
    const passwordHash = await hashPassword(password);
    client = await pool.connect();
    await client.query("BEGIN");
    const result = await client.query<{ staff_id: string; full_name: string }>(
      `UPDATE users
       SET password_hash = $2, session_version = session_version + 1
       WHERE user_id = $1 AND role IN ('RECEPTIONIST', 'NURSE', 'DOCTOR', 'ADMIN')
       RETURNING staff_id, full_name`,
      [parsedId.data, passwordHash]
    );
    const account = result.rows[0];
    if (!account) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Staff account not found." });
      return;
    }
    await client.query(
      `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, new_value)
       VALUES ($1, 'staff.password_reset', 'user', $2, $3)`,
      [req.user.id, parsedId.data, { staffId: account.staff_id, fullName: account.full_name }]
    );
    await client.query("COMMIT");
    res.json({ id: parsedId.data, passwordReset: true });
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    next(error);
  } finally {
    client?.release();
  }
}

export async function deactivateStaffAccount(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }

  const parsedId = z.string().uuid().safeParse(req.params.id);
  if (!parsedId.success) {
    res.status(400).json({ error: "Invalid staff account ID." });
    return;
  }
  if (parsedId.data === req.user.id) {
    res.status(400).json({ error: "You cannot deactivate your own account." });
    return;
  }

  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const activeAdmins = await client.query<{ user_id: string }>(
      `SELECT user_id
       FROM users
       WHERE role = 'ADMIN' AND is_active = TRUE
       ORDER BY user_id
       FOR UPDATE`
    );
    const target = await client.query<{
      user_id: string;
      full_name: string;
      role: typeof staffRoles[number];
      is_active: boolean;
    }>(
      `SELECT user_id, full_name, role::text AS role, is_active
       FROM users
       WHERE user_id = $1 AND role IN ('RECEPTIONIST', 'NURSE', 'DOCTOR', 'ADMIN')
       FOR UPDATE`,
      [parsedId.data]
    );
    const account = target.rows[0];
    if (!account || !account.is_active) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Active staff account not found." });
      return;
    }
    if (account.role === "ADMIN" && activeAdmins.rows.length <= 1) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "The last active administrator cannot be deactivated." });
      return;
    }

    await client.query(
      "UPDATE users SET is_active = FALSE, session_version = session_version + 1 WHERE user_id = $1",
      [account.user_id]
    );
    await client.query(
      `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, new_value)
       VALUES ($1, 'staff.account_deactivated', 'user', $2, $3)`,
      [req.user.id, account.user_id, { fullName: account.full_name, role: account.role }]
    );
    await client.query("COMMIT");
    res.json({ id: account.user_id, is_active: false });
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    next(error);
  } finally {
    client?.release();
  }
}

export async function reactivateStaffAccount(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }

  const parsedId = z.string().uuid().safeParse(req.params.id);
  if (!parsedId.success) {
    res.status(400).json({ error: "Invalid staff account ID." });
    return;
  }

  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const target = await client.query<{
      user_id: string;
      full_name: string;
      role: typeof staffRoles[number];
      is_active: boolean;
    }>(
      `SELECT user_id, full_name, role::text AS role, is_active
       FROM users
       WHERE user_id = $1 AND role IN ('RECEPTIONIST', 'NURSE', 'DOCTOR', 'ADMIN')
       FOR UPDATE`,
      [parsedId.data]
    );
    const account = target.rows[0];
    if (!account) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Staff account not found." });
      return;
    }

    if (!account.is_active) {
      await client.query(
        "UPDATE users SET is_active = TRUE, session_version = session_version + 1 WHERE user_id = $1",
        [account.user_id]
      );
      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, new_value)
         VALUES ($1, 'staff.account_reactivated', 'user', $2, $3)`,
        [req.user.id, account.user_id, { fullName: account.full_name, role: account.role }]
      );
    }

    await client.query("COMMIT");
    res.json({ id: account.user_id, is_active: true });
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    next(error);
  } finally {
    client?.release();
  }
}

export async function permanentlyDeleteStaffAccount(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }

  const parsedId = z.string().uuid().safeParse(req.params.id);
  if (!parsedId.success) {
    res.status(400).json({ error: "Invalid staff account ID." });
    return;
  }
  if (parsedId.data === req.user.id) {
    res.status(400).json({ error: "You cannot permanently delete your own account." });
    return;
  }

  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const activeAdmins = await client.query<{ user_id: string }>(
      `SELECT user_id
       FROM users
       WHERE role = 'ADMIN' AND is_active = TRUE
       ORDER BY user_id
       FOR UPDATE`
    );
    const target = await client.query<{
      user_id: string;
      staff_id: string;
      full_name: string;
      role: typeof staffRoles[number];
      is_active: boolean;
    }>(
      `SELECT user_id, staff_id, full_name, role::text AS role, is_active
       FROM users
       WHERE user_id = $1 AND role IN ('RECEPTIONIST', 'NURSE', 'DOCTOR', 'ADMIN')
       FOR UPDATE`,
      [parsedId.data]
    );
    const account = target.rows[0];
    if (!account) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Staff account not found." });
      return;
    }
    if (account.role === "ADMIN" && account.is_active && activeAdmins.rows.length <= 1) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "The last active administrator cannot be permanently deleted." });
      return;
    }

    const staffSnapshot = JSON.stringify({
      staffId: account.staff_id,
      fullName: account.full_name,
      role: account.role
    });
    await client.query(
      `UPDATE queue_tickets
       SET assigned_doctor_snapshot = COALESCE(assigned_doctor_snapshot, $2::jsonb),
           assigned_doctor_id = NULL
       WHERE assigned_doctor_id = $1`,
      [account.user_id, staffSnapshot]
    );
    await client.query(
      `UPDATE audit_logs
       SET actor_snapshot = COALESCE(actor_snapshot, $2::jsonb),
           actor_id = NULL
       WHERE actor_id = $1`,
      [account.user_id, staffSnapshot]
    );
    await client.query(
      `UPDATE staff_shifts
       SET staff_snapshot = COALESCE(staff_snapshot, $2::jsonb)
       WHERE staff_user_id = $1`,
      [account.user_id, staffSnapshot]
    );
    await client.query(
      `UPDATE staff_shifts
       SET reviewed_by_snapshot = COALESCE(reviewed_by_snapshot, $2::jsonb),
           reviewed_by = NULL
       WHERE reviewed_by = $1`,
      [account.user_id, staffSnapshot]
    );
    await client.query(
      `UPDATE staff_attendance_events
       SET actor_snapshot = COALESCE(actor_snapshot, $2::jsonb),
           actor_user_id = NULL
       WHERE actor_user_id = $1`,
      [account.user_id, staffSnapshot]
    );
    await client.query("DELETE FROM doctor_stations WHERE doctor_id = $1", [account.user_id]);
    await client.query(
      `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, new_value)
       VALUES ($1, 'staff.account_permanently_deleted', 'user', $2, $3)`,
      [
        req.user.id,
        account.user_id,
        { staffId: account.staff_id, fullName: account.full_name, role: account.role }
      ]
    );
    await client.query("DELETE FROM users WHERE user_id = $1", [account.user_id]);
    await client.query("COMMIT");
    res.json({ id: account.user_id, deleted: true });
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    next(error);
  } finally {
    client?.release();
  }
}
