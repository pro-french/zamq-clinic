import { NextFunction, Request, Response } from "express";
import { AuthenticatedRequest } from "./auth";

export function requireRole(...allowedRoles: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const user = (req as AuthenticatedRequest).user;
    if (!user || !user.roles.some((role) => allowedRoles.includes(role))) {
      res.status(403).json({ error: "Insufficient permissions" });
      return;
    }
    next();
  };
}
