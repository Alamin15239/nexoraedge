/* Direct SSH auth probe against GitHub with the deploy key. */
import { readFileSync } from "node:fs";
import ssh2 from "ssh2";

const key = readFileSync("/home/z/my-project/deploy-keys/id_ed25519");
const pub = readFileSync("/home/z/my-project/deploy-keys/id_ed25519.pub", "utf8").trim();
console.log("offering pubkey:", pub);

const conn = new ssh2.Client();
conn
  .on("ready", () => {
    console.log("AUTH OK — GitHub accepted the key");
    conn.end();
  })
  .on("error", (e) => {
    console.log("AUTH FAIL level:", e.level, "| message:", e.message);
    process.exit(1);
  })
  .connect({
    host: "github.com",
    username: "git",
    privateKey: key,
    readyTimeout: 20000,
    debug: (line) => {
      if (/Offering|Signature|auth|Auth/.test(line)) console.log("[dbg]", line);
    },
  });
