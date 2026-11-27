import { createInterface } from "readline";
import { StringDecoder } from "string_decoder";
import { stdin, stdout } from "process";
import { pool } from "../config/db";
import { zambianPhoneSchema } from "../utils/phone";
import { hashPassword } from "../utils/password";
import { allocateStaffId } from "../utils/staff-id";

const staffRoles = ["RECEPTIONIST", "NURSE", "DOCTOR", "ADMIN"] as const;

function ask(question: string): Promise<string> {
  const prompt = createInterface({ input: stdin, output: stdout });
  return new Promise((resolve) => {
    prompt.question(question, (answer) => {
      prompt.close();
      resolve(answer.trim());
    });
  });
}

function askSecret(question: string): Promise<string> {
  if (!stdin.isTTY || typeof stdin.setRawMode !== "function") {
    return Promise.reject(new Error("Run this command in an interactive terminal to enter the password safely."));
  }
  stdout.write(question);
  stdin.setRawMode(true);
  stdin.resume();
  const decoder = new StringDecoder("utf8");
  let value = "";

  return new Promise((resolve, reject) => {
    const cleanup = () => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write("\n");
    };
    const onData = (chunk: Buffer) => {
      for (const character of decoder.write(chunk)) {
        if (character === "\u0003") {
          cleanup();
          reject(new Error("Staff account creation cancelled."));
          return;
        }
        if (character === "\r" || character === "\n") {
          cleanup();
          resolve(value);
          return;
        }
        if (character === "\u007f" || character === "\b") {
          value = [...value].slice(0, -1).join("");
        } else if (character >= " ") {
          value += character;
        }
      }
    };
    stdin.on("data", onData);
  });
}

async function createStaffAccount(): Promise<void> {
  if (!stdin.isTTY || typeof stdin.setRawMode !== "function") {
    throw new Error("Run this command in an interactive terminal to create a staff account.");
  }

  const fullName = await ask("Staff full name: ");
  if (fullName.length < 2 || fullName.length > 120) {
    throw new Error("Enter a name between 2 and 120 characters.");
  }

  const phoneResult = zambianPhoneSchema.safeParse(await ask("Registered work phone: "));
  if (!phoneResult.success) throw new Error(phoneResult.error.issues[0]?.message ?? "Enter a valid phone number.");

  const roleInput = await ask(`Role (${staffRoles.join(", ")}): `);
  const role = staffRoles.find((availableRole) => availableRole === roleInput);
  if (!role) {
    throw new Error(`Choose one of: ${staffRoles.join(", ")}.`);
  }

  const password = await askSecret("Password (12+ characters): ");
  const confirmation = await askSecret("Confirm password: ");
  if (password !== confirmation) throw new Error("Passwords do not match.");
  const passwordHash = await hashPassword(password);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const staffId = await allocateStaffId(client, role);
    const inserted = await client.query<{ user_id: string }>(
      `INSERT INTO users (staff_id, full_name, phone_number, role, password_hash)
       VALUES ($1, $2, $3, $4::user_role, $5)
       RETURNING user_id`,
      [staffId, fullName, phoneResult.data, role, passwordHash]
    );
    await client.query(
      `INSERT INTO audit_logs (action, entity_type, entity_id, new_value)
       VALUES ('staff.account_created', 'user', $1, $2)`,
      [inserted.rows[0].user_id, { staffId, fullName, role }]
    );
    await client.query("COMMIT");
    console.log(`Staff account created. Staff ID: ${staffId}. Keep the ID and password private.`);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

void createStaffAccount()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Staff account creation failed.");
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
