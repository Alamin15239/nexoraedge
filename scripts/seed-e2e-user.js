/* Seed the local E2E user (usr-e2e-local / e2e@nexoraedge.digital / TestPass123!) */
import { scryptSync, randomBytes } from "node:crypto";

const salt = randomBytes(16).toString("hex");
const hash = scryptSync("TestPass123!", salt, 64).toString("hex");
const stored = `${salt}:${hash}`;
const sql = `INSERT OR REPLACE INTO User (id, email, name, password, role, emailVerifiedAt, sessionVersion, createdAt, updatedAt) VALUES ('usr-e2e-local', 'e2e@nexoraedge.digital', 'E2E Tester', '${stored}', 'CUSTOMER', '2026-11-01 00:00:00', 0, '2026-11-01 00:00:00', '2026-11-01 00:00:00');`;
console.log(sql);
