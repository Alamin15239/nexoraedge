/* GIT_SSH replacement: runs git's SSH transport over the ssh2 library.
   Used because the sandbox has no ssh binary. Configured via:
     git config core.sshCommand "node /home/z/my-project/scripts/git-ssh-wrapper.js"
*/
import ssh2 from "ssh2";
import { readFileSync } from "node:fs";

const { Client } = ssh2;
const { parseKey } = ssh2.utils ?? {};

const KEY_PATH = "/home/z/my-project/deploy-keys/id_ed25519";

const argv = process.argv.slice(2);

// Skip ssh options (-o val, -i val, -p val, -l val, -q, -T ...)
let i = 0;
let hostArg = null;
const cmdParts = [];
while (i < argv.length) {
  const a = argv[i];
  if (a === "-o" || a === "-i" || a === "-p" || a === "-l") {
    i += 2;
    continue;
  }
  if (a.startsWith("-")) {
    i += 1;
    continue;
  }
  if (hostArg === null && /^[\w.-]+@[\w.\-]+$|^\d{1,3}(\.\d{1,3}){3}$|^github\.com$/.test(a)) {
    hostArg = a;
    i += 1;
    continue;
  }
  cmdParts.push(a);
  i += 1;
}

if (!hostArg || cmdParts.length === 0) {
  console.error("git-ssh-wrapper: could not parse host/command from:", argv);
  process.exit(1);
}

const [user, host] = hostArg.includes("@") ? hostArg.split("@") : ["git", hostArg];
const command = cmdParts.join(" ");

const keyBuffer = readFileSync(KEY_PATH);
const parsed = (() => {
  const r = parseKey(keyBuffer);
  return Array.isArray(r) ? r[0] : r;
})();
if (parsed instanceof Error) {
  console.error("git-ssh-wrapper: failed to parse private key:", parsed.message ?? parsed);
  process.exit(1);
}

const conn = new Client();
conn
  .once("ready", () => {
    conn.exec(command, (err, stream) => {
      if (err) {
        console.error("git-ssh-wrapper: exec failed:", err.message);
        conn.end();
        process.exit(1);
      }
      stream.on("close", (code) => {
        conn.end();
        process.exit(code ?? 0);
      });
      process.stdin.pipe(stream.stdin);
      stream.pipe(process.stdout);
      stream.stderr.pipe(process.stderr);
    });
  })
  .once("error", (err) => {
    console.error(`git-ssh-wrapper: connection to ${user}@${host}:22 failed: ${err.message}`);
    process.exit(1);
  })
  .connect({
    host,
    port: 22,
    username: user,
    privateKey: parsed,
    readyTimeout: 30000,
  });
