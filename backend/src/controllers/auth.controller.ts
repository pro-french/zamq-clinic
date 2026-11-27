import { Request, Response, NextFunction } from "express";
import jwt, { SignOptions } from "jsonwebtoken";
import { z } from "zod";
import { pool } from "../config/db";
import { env } from "../config/env";
import { AuthenticatedRequest, STAFF_SESSION_COOKIE } from "../middleware/auth";
import { verifyPassword, verifyUnknownUserPassword } from "../utils/password";
import {
  clearStaffLoginFailures,
  reserveStaffLoginAttempt
} from "../services/auth-rate-limit.service";
import { getCurrentAttendance, startOrResumeAttendanceShift } from "../services/staff-attendance.service";

const staffRoles = ["RECEPTIONIST", "NURSE", "DOCTOR", "ADMIN"] as const;

export const staffLoginSchema = z.object({
  staffId: z.string().trim().toUpperCase().regex(
    /^[0-9]{4}[RNDA][0-9]{4}$/,
    "Enter your 9-character staff ID"
  ),
  password: z.string().min(1).max(128)
});

const sessionCookieOptions = {
  httpOnly: true,
  secure: env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/"
};

interface StaffAccount {
  user_id: string;
  full_name: string;
  role: typeof staffRoles[number];
  is_active: boolean;
  password_hash: string;
  session_version: number;
}

function staffProfile(user: Pick<StaffAccount, "user_id" | "full_name" | "role">) {
  return { id: user.user_id, full_name: user.full_name, role: user.role };
}

export async function staffLogin(req: Request, res: Response, next: NextFunction): Promise<void> {
  const { staffId, password } = req.body as z.infer<typeof staffLoginSchema>;
  const sourceIp = req.ip || req.socket.remoteAddress || "unknown";
  try {
    res.setHeader("Cache-Control", "no-store");
    const retryAfter = await reserveStaffLoginAttempt(sourceIp, staffId);
    if (retryAfter !== null) {
      res.setHeader("Retry-After", String(retryAfter));
      res.status(429).json({ error: "Too many sign-in attempts. Try again later." });
      return;
    }

    const result = await pool.query<StaffAccount>(
      `SELECT user_id, full_name, role::text AS role, is_active, password_hash, session_version
       FROM users
       WHERE staff_id = $1 AND role IN ('RECEPTIONIST', 'NURSE', 'DOCTOR', 'ADMIN')
       LIMIT 1`,
      [staffId]
    );
    const account = result.rows[0];
    const passwordMatches = account
      ? await verifyPassword(password, account.password_hash)
      : await verifyUnknownUserPassword(password);

    if (!account || !account.is_active || !passwordMatches) {
      res.status(401).json({ error: "Staff ID or password is incorrect." });
      return;
    }

    await startOrResumeAttendanceShift(account.user_id);
    await clearStaffLoginFailures(staffId);
    const token = jwt.sign(
      { roles: [account.role], sessionVersion: account.session_version },
      env.JWT_SECRET,
      {
        subject: account.user_id,
        expiresIn: env.JWT_EXPIRES_IN as SignOptions["expiresIn"]
      }
    );
    res.setHeader("Cache-Control", "no-store");
    res.cookie(STAFF_SESSION_COOKIE, token, sessionCookieOptions);
    res.json(staffProfile(account));
  } catch (error) {
    next(error);
  }
}

export async function getStaffSession(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  res.setHeader("Cache-Control", "no-store");
  if (!req.user) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  try {
    const result = await pool.query<Pick<StaffAccount, "user_id" | "full_name" | "role">>(
      `SELECT user_id, full_name, role::text AS role
       FROM users WHERE user_id = $1 AND is_active = TRUE
         AND role IN ('RECEPTIONIST', 'NURSE', 'DOCTOR', 'ADMIN')`,
      [req.user.id]
    );
    const account = result.rows[0];
    if (!account) {
      res.clearCookie(STAFF_SESSION_COOKIE, sessionCookieOptions);
      res.status(401).json({ error: "Staff account is not active." });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.json(staffProfile(account));
  } catch (error) {
    next(error);
  }
}

export function staffLogout(_req: Request, res: Response): void {
  res.clearCookie(STAFF_SESSION_COOKIE, sessionCookieOptions);
  res.setHeader("Cache-Control", "no-store");
  res.json({ loggedOut: true });
}
