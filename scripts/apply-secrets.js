/* Applies Worker secrets stored in D1 (worker_secrets table, written once via
   /api/setup/secrets) to the Worker itself.

   Runs inside the Cloudflare Workers Builds container, which provides the
   CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID environment variables.
   Intended deploy command:
     npx wrangler deploy && node scripts/apply-secrets.js

   Never logs secret values — only names and HTTP statuses. */

const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
const TOKEN = process.env.CLOUDFLARE_API_TOKEN;
const SCRIPT_NAME = "nexoraedge";
const D1_DATABASE_ID = "4eda27f7-87af-49b4-8802-f4075326e40d"; // nexoraedge-db
const WANTED = ["AUTH_SECRET", "RESEND_API_KEY"];

if (!TOKEN || !ACCOUNT_ID) {
  console.error("apply-secrets: CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID missing from build env");
  process.exit(1);
}

function api(path, init) {
  return fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
      ...(init && init.headers ? init.headers : {}),
    },
  });
}

async function main() {
  const query = await api(`/accounts/${ACCOUNT_ID}/d1/database/${D1_DATABASE_ID}/query`, {
    method: "POST",
    body: JSON.stringify({ sql: 'SELECT "name", "value" FROM "worker_secrets"' }),
  });
  const queryJson = await query.json().catch(() => ({}));
  if (!query.ok || !queryJson.success) {
    console.error("apply-secrets: D1 query failed:", query.status, JSON.stringify(queryJson.errors || queryJson).slice(0, 300));
    process.exit(1);
  }

  const rows = (queryJson.result && queryJson.result.results) || [];
  const found = rows.filter((row) => WANTED.includes(row.name) && typeof row.value === "string" && row.value.length > 0);

  if (found.length === 0) {
    console.log("apply-secrets: no secrets stored in D1 yet — nothing to apply (skipping)");
    return;
  }

  for (const row of found) {
    const res = await api(`/accounts/${ACCOUNT_ID}/workers/scripts/${SCRIPT_NAME}/secrets`, {
      method: "PUT",
      body: JSON.stringify({ name: row.name, text: row.value, type: "secret_text" }),
    });
    const json = await res.json().catch(() => ({}));
    const ok = res.ok && json.success;
    console.log(`apply-secrets: ${row.name} -> HTTP ${res.status} ${ok ? "OK" : JSON.stringify(json.errors || json).slice(0, 300)}`);
    if (!ok) process.exit(1);
  }
  console.log("apply-secrets: done — secrets are bound to the Worker");
}

main().catch((error) => {
  console.error("apply-secrets: unexpected failure:", error && error.message ? error.message : error);
  process.exit(1);
});
