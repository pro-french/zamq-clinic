import { createHash } from "crypto";
import { createRedisConnection } from "../config/redis";

const WINDOW_SECONDS = 15 * 60;
const STAFF_ID_ATTEMPT_LIMIT = 5;
const IP_ATTEMPT_LIMIT = 30;
const TICKET_LOOKUP_ATTEMPT_LIMIT = 10;
const TICKET_LOOKUP_IP_ATTEMPT_LIMIT = 120;
const redis = createRedisConnection();

redis.on("error", (error) => console.error("Access rate-limit Redis error", error));

function hashedKeyPart(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

const ipRateKey = (ip: string) => `auth:staff-login:ip:${hashedKeyPart(ip)}`;
const staffIdRateKey = (staffId: string) => `auth:staff-login:id:${hashedKeyPart(staffId.toUpperCase())}`;
const ticketLookupIpRateKey = (ip: string) => `auth:ticket-lookup:ip:${hashedKeyPart(ip)}`;
const ticketLookupPairRateKey = (ip: string, ticketNumber: string) =>
  `auth:ticket-lookup:pair:${hashedKeyPart(`${ip}\0${ticketNumber.toUpperCase()}`)}`;

export async function reserveStaffLoginAttempt(ip: string, staffId: string): Promise<number | null> {
  const retryAfter = await redis.eval(
    `local ipCount = redis.call('INCR', KEYS[1])
     if ipCount == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
     local staffCount = redis.call('INCR', KEYS[2])
     if staffCount == 1 then redis.call('EXPIRE', KEYS[2], ARGV[1]) end
     local retry = 0
     if ipCount > tonumber(ARGV[2]) then retry = math.max(retry, redis.call('TTL', KEYS[1])) end
     if staffCount > tonumber(ARGV[3]) then retry = math.max(retry, redis.call('TTL', KEYS[2])) end
     if retry > 0 then return retry end
     return 0`,
    2,
    ipRateKey(ip),
    staffIdRateKey(staffId),
    WINDOW_SECONDS,
    IP_ATTEMPT_LIMIT,
    STAFF_ID_ATTEMPT_LIMIT
  );
  const seconds = Number(retryAfter);
  return seconds > 0 ? seconds : null;
}

export async function clearStaffLoginFailures(staffId: string): Promise<void> {
  await redis.del(staffIdRateKey(staffId));
}

export async function reservePatientTicketLookupAttempt(
  ip: string,
  ticketNumber: string
): Promise<number | null> {
  const retryAfter = await redis.eval(
    `local ipCount = redis.call('INCR', KEYS[1])
     if ipCount == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
     local pairCount = redis.call('INCR', KEYS[2])
     if pairCount == 1 then redis.call('EXPIRE', KEYS[2], ARGV[1]) end
     local retry = 0
     if ipCount > tonumber(ARGV[2]) then retry = math.max(retry, redis.call('TTL', KEYS[1])) end
     if pairCount > tonumber(ARGV[3]) then retry = math.max(retry, redis.call('TTL', KEYS[2])) end
     if retry > 0 then return retry end
     return 0`,
    2,
    ticketLookupIpRateKey(ip),
    ticketLookupPairRateKey(ip, ticketNumber),
    WINDOW_SECONDS,
    TICKET_LOOKUP_IP_ATTEMPT_LIMIT,
    TICKET_LOOKUP_ATTEMPT_LIMIT
  );
  const seconds = Number(retryAfter);
  return seconds > 0 ? seconds : null;
}

export async function closeAuthRateLimitConnection(): Promise<void> {
  if (redis.status !== "end") await redis.quit();
}
