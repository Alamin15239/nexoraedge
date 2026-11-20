/* Rebuild the OpenSSH private-key container with correct 8-byte padding,
   keeping the same seed (same public key — no need to re-add to GitHub). */
import { readFileSync, writeFileSync, chmodSync } from "node:fs";

const FILE = "/home/z/my-project/deploy-keys/id_ed25519";
const raw = readFileSync(FILE, "utf8");
const b64 = raw
  .replace("-----BEGIN OPENSSH PRIVATE KEY-----", "")
  .replace("-----END OPENSSH PRIVATE KEY-----", "")
  .replace(/\s+/g, "");
const buf = Buffer.from(b64, "base64");

let o = 0;
function readU32() {
  const v = buf.readUInt32BE(o);
  o += 4;
  return v;
}
function readStr() {
  const len = readU32();
  const s = buf.subarray(o, o + len);
  o += len;
  return s;
}

if (buf.subarray(0, 15).toString("utf8") !== "openssh-key-v1\0") throw new Error("bad magic");
o = 15;
const cipher = readStr();
const kdf = readStr();
readStr(); // kdf options
const nkeys = readU32();
const pubBlob = readStr();
const privSection = readStr();

// Parse the private section to extract the seed
let p = 0;
const check1 = privSection.readUInt32BE(p);
p += 4;
const check2 = privSection.readUInt32BE(p);
p += 4;
const typeLen = privSection.readUInt32BE(p);
p += 4 + typeLen;
const pubLen = privSection.readUInt32BE(p);
p += 4 + pubLen;
const privLen = privSection.readUInt32BE(p);
p += 4;
const privBlob = privSection.subarray(p, p + privLen); // 64 bytes: seed(32) + pub(32)
const seed32 = privBlob.subarray(0, 32);

// Rebuild with dynamic padding
function sshString(b) {
  const l = Buffer.alloc(4);
  l.writeUInt32BE(b.length, 0);
  return Buffer.concat([l, b]);
}

const comment = Buffer.from("nexoraedge-sandbox-deploy");
const keyType = Buffer.from("ssh-ed25519");

let sec = Buffer.concat([
  check1 === check2 ? Buffer.alloc(4) : buf.subarray(0, 0), // reuse original checkints below
]);
// Rebuild explicitly with original checkints:
const origCheck = privSection.subarray(0, 4);
sec = Buffer.concat([
  origCheck,
  origCheck,
  sshString(keyType),
  sshString(pubBlob.subarray(pubBlob.length - 32)),
  sshString(privBlob),
  sshString(comment),
]);
const padLen = (8 - (sec.length % 8)) % 8;
const pad = Buffer.from(Array.from({ length: padLen }, (_, i) => i + 1));
sec = Buffer.concat([sec, pad]);

const container = Buffer.concat([
  Buffer.from("openssh-key-v1\0", "utf8"),
  sshString(cipher),
  sshString(kdf),
  sshString(Buffer.alloc(0)),
  Buffer.from([0, 0, 0, nkeys]),
  sshString(pubBlob),
  sshString(sec),
]);

const pem =
  "-----BEGIN OPENSSH PRIVATE KEY-----\n" +
  container.toString("base64").replace(/(.{70})/g, "$1\n").replace(/\n$/, "") +
  "\n-----END OPENSSH PRIVATE KEY-----\n";

writeFileSync(FILE, pem, { mode: 0o600 });
chmodSync(FILE, 0o600);
console.log(`Rebuilt container: sec ${sec.length} bytes (was ${privSection.length}), padding ${padLen}`);
