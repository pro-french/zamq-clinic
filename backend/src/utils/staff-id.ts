import { PoolClient } from "pg";

export type StaffRole = "RECEPTIONIST" | "NURSE" | "DOCTOR" | "ADMIN";

export async function allocateStaffId(client: PoolClient, role: StaffRole): Promise<string> {
  const result = await client.query<{ staff_year: number; last_number: number }>(
    `INSERT INTO staff_id_counters (staff_year, role, last_number)
     VALUES (EXTRACT(YEAR FROM CURRENT_DATE)::SMALLINT, $1::user_role, 1)
     ON CONFLICT (staff_year, role)
     DO UPDATE SET last_number = staff_id_counters.last_number + 1
       WHERE staff_id_counters.last_number < 9999
     RETURNING staff_year, last_number`,
    [role]
  );
  const counter = result.rows[0];
  if (!counter) {
    throw new Error(`The ${role} staff ID sequence is exhausted for this year`);
  }
  return `${counter.staff_year}${role[0]}${String(counter.last_number).padStart(4, "0")}`;
}
