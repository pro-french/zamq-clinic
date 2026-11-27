import { NextFunction, Request, Response } from "express";
import jwt, { JwtPayload } from "jsonwebtoken";
import { pool } from "../config/db";
import { env } from "../config/env";

export interface AuthenticatedRequest extends Request {
  user?: { id: string; roles: string[]; sessionVersion: number };
}

export const STAFF_SESSION_COOKIE = "zamq_staff_session";

function getSessionToken(req: Request): string | undefined {
  const header = req.header("authorization");
  if (header?.startsWith("Bearer ")) return header.slice(7);

  const cookies = req.headers.cookie?.split(";") ?? [];
  for (const cookie of cookies) {
    const separator = cookie.indexOf("=");
    if (separator > 0 && cookie.slice(0, separator).trim() === STAFF_SESSION_COOKIE) {
      return cookie.slice(separator + 1).trim();
    }
  }
  return undefined;
}

function attachUser(token: string, req: AuthenticatedRequest): boolean {
  try {
    const payload = jwt.verify(token, env.JWT_SECRET) as JwtPayload;
    const roles = Array.isArray(payload.roles)
      ? payload.roles
      : typeof payload.role === "string" ? [payload.role] : null;
    if (typeof payload.sub !== "string" || !roles || !roles.every((role) => typeof role === "string")) return false;
    const sessionVersion = Number.isSafeInteger(payload.sessionVersion) && Number(payload.sessionVersion) >= 0
      ? Number(payload.sessionVersion)
      : 0;
    req.user = { id: payload.sub, roles, sessionVersion };
    return true;
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError || error instanceof jwt.TokenExpiredError) return false;
    throw error;
  }
}

export function authenticate(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const token = getSessionToken(req);
  if (!token) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  try {
    if (!attachUser(token, req)) {
      res.status(401).json({ error: "Invalid or expired authentication token" });
      return;
    }
    void confirmActiveStaff(req, res, next, false);
  } catch (error) {
    next(error);
  }
}

export function optionalAuthenticate(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const token = getSessionToken(req);
  if (!token) {
    void confirmActiveStaff(req, res, next, true);
    return;
  }
  try {
    if (!attachUser(token, req)) {
      res.status(401).json({ error: "Invalid or expired authentication token" });
      return;
    }
    void confirmActiveStaff(req, res, next, true);
  } catch (error) {
    next(error);
  }
}

function confirmActiveStaff(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
  allowAnonymous: boolean
): void {
  const authenticatedUser = req.user;
  if (!authenticatedUser) {
    if (allowAnonymous) next();
    else res.status(401).json({ error: "Authentication required" });
    return;
  }

  void pool.query<{ role: string; session_version: number }>(
    `SELECT role::text AS role, session_version
     FROM users
     WHERE user_id = $1 AND is_active = TRUE
       AND role IN ('RECEPTIONIST', 'NURSE', 'DOCTOR', 'ADMIN')`,
    [authenticatedUser.id]
  ).then((result) => {
    const account = result.rows[0];
    if (!account || account.session_version !== authenticatedUser.sessionVersion) {
      req.user = undefined;
      if (allowAnonymous) next();
      else res.status(401).json({ error: account ? "Staff session is no longer valid." : "Staff account is not active." });
      return;
    }
    req.user = {
      id: authenticatedUser.id,
      roles: [account.role],
      sessionVersion: authenticatedUser.sessionVersion
    };
    next();
  }).catch(next);
}
