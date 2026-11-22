import { strict as assert } from "node:assert";
import { decryptSecret, encryptSecret, isEncryptedSecret } from "../src/lib/secrets";

process.env.AUTH_SECRET = "test-only-secret-with-at-least-32-characters";

const plaintext = "ghp_test_token_do_not_use";
const encrypted = encryptSecret(plaintext);

assert.notEqual(encrypted, plaintext, "ciphertext must not contain plaintext");
assert.equal(isEncryptedSecret(encrypted), true, "encrypted prefix must be recognized");
assert.equal(decryptSecret(encrypted), plaintext, "round-trip must recover original value");
assert.equal(encryptSecret(encrypted), encrypted, "encrypting ciphertext must be idempotent");
assert.equal(decryptSecret("legacy-plaintext"), "legacy-plaintext", "legacy values must remain readable");

const tampered = encrypted.slice(0, -1) + (encrypted.endsWith("A") ? "B" : "A");
assert.throws(() => decryptSecret(tampered), "tampered ciphertext must fail authentication");

delete process.env.AUTH_SECRET;
assert.throws(
  () => encryptSecret("must-not-be-stored"),
  /AUTH_SECRET must be configured/,
  "encryption must fail closed without a configured key"
);

console.log("SECRET ENCRYPTION TESTS PASSED");
