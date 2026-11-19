/* Generate an ed25519 SSH keypair in OpenSSH format using only node:crypto
   (sandbox has no ssh-keygen). Writes deploy-keys/id_ed25519 and .pub */
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { writeFileSync, mkdirSync, chmodSync } from "node:fs";
import path from "node:path";

const OUT_DIR = path.resolve(process.cwd(), "deploy-keys");
const COMMENT = "nexoraedge-sandbox-deploy";

function sshString(buf) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(buf.length, 0);
  return Buffer.concat([len, buf]);
}
function sshUint32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n, 0);
  return b;
}

const { publicKey, privateKey } = generateKeyPairSync("ed25519");

// Raw 32-byte keys from DER
const pubDer = publicKey.export({ type: "spki", format: "der" });
const pub32 = pubDer.subarray(pubDer.length - 32);
const privDer = privateKey.export({ type: "pkcs8", format: "der" });
const seed32 = privDer.subarray(privDer.length - 32);

// SSH wire format public key blob: string "ssh-ed25519" + string pubkey
const keyType = Buffer.from("ssh-ed25519", "utf8");
const pubBlob = Buffer.concat([sshString(keyType), sshString(pub32)]);

// OpenSSH private key container (cipher none)
const check = randomBytes(4);
const privSection = Buffer.concat([
  check,
  check,
  sshString(keyType),
  sshString(pub32),
  sshString(Buffer.concat([seed32, pub32])), // 64-byte ed25519 private blob
  sshString(Buffer.from(COMMENT, "utf8")),
  Buffer.from([1, 2, 3, 4, 5, 6]), // padding to 8-byte boundary
]);

const container = Buffer.concat([
  Buffer.from("openssh-key-v1\0", "utf8"),
  sshString(Buffer.from("none", "utf8")), // cipher
  sshString(Buffer.from("none", "utf8")), // kdf
  sshString(Buffer.alloc(0)), // kdf options
  sshUint32(1), // number of keys
  sshString(pubBlob),
  sshString(privSection),
]);

const b64 = container.toString("base64");
const lines = b64.match(/.{1,70}/g).join("\n");
const privPem = `-----BEGIN OPENSSH PRIVATE KEY-----\n${lines}\n-----END OPENSSH PRIVATE KEY-----\n`;
const pubLine = `ssh-ed25519 ${pubBlob.toString("base64")} ${COMMENT}\n`;

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(path.join(OUT_DIR, "id_ed25519"), privPem, { mode: 0o600 });
writeFileSync(path.join(OUT_DIR, "id_ed25519.pub"), pubLine, { mode: 0o644 });
chmodSync(path.join(OUT_DIR, "id_ed25519"), 0o600);

console.log("Keypair written to deploy-keys/");
console.log(pubLine.trim());
