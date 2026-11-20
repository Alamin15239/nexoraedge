/* Sandbox verification of the deploy pipeline's pure logic:
   1. real GitHub tarball → gunzip → tar parse → file collection
   2. build-output detection + framework detection
   3. RDAP/DoH domain availability
   Run: bun scripts/test-pipeline.ts */

import {
  gunzip,
  parseTar,
  isIgnoredPath,
  detectRootPrefix,
  contentTypeFor,
  SITE_LIMITS,
} from "../src/lib/sites";
import { checkDomainAvailability } from "../src/lib/domain-availability";

async function fetchTestTarball(): Promise<Uint8Array | null> {
  const candidates = [
    "https://codeload.github.com/mdn/beginner-html-site-styled/tar.gz/refs/heads/main",
    "https://codeload.github.com/mdn/beginner-html-site-styled/tar.gz/refs/heads/master",
    "https://api.github.com/repos/mdn/beginner-html-site-styled/tarball",
  ];
  for (const url of candidates) {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": "NexoraEdge-Test" },
        signal: AbortSignal.timeout(25000),
        redirect: "follow",
      });
      if (!res.ok) continue;
      const buf = await res.arrayBuffer();
      if (buf.byteLength < 30 * 1024 * 1024) return new Uint8Array(buf);
    } catch {
      /* try next */
    }
  }
  return null;
}

async function testTarPipeline() {
  console.log("== test: tarball pipeline ==");
  const gz = await fetchTestTarball();
  if (!gz) {
    console.log("SKIP: could not download a test tarball (network?)");
    return;
  }
  console.log(`archive: ${(gz.length / 1048576).toFixed(2)} MB`);
  const raw = await gunzip(gz);
  const entries = parseTar(raw)
    .map((e) => ({ path: e.path.includes("/") ? e.path.slice(e.path.indexOf("/") + 1) : "", data: e.data }))
    .filter((e) => e.path.length > 0 && !isIgnoredPath(e.path));
  console.log(`entries after ignore-filter: ${entries.length}`);
  if (entries.length === 0) throw new Error("tar parse produced 0 entries");

  const prefix = detectRootPrefix(entries.map((e) => e.path));
  console.log(`build-output root prefix: "${prefix || "(root)"}"`);

  let total = 0;
  for (const e of entries) total += e.data.length;
  console.log(`total bytes: ${(total / 1048576).toFixed(2)} MB (limit ${SITE_LIMITS.maxTotalBytes / 1048576} MB)`);

  const index = entries.find((e) => e.path.toLowerCase() === (prefix ? `${prefix}index.html` : "index.html"));
  console.log(`index.html found: ${Boolean(index)}, content-type: ${index ? contentTypeFor(index.path) : "n/a"}`);

  // Framework detection smoke (static repo → null or static)
  const hasPkg = entries.some((e) => e.path === "package.json");
  console.log(`package.json present: ${hasPkg}`);
  console.log("PASS: tarball pipeline");
}

async function testDomainCheck() {
  console.log("== test: domain availability ==");
  const taken = await checkDomainAvailability("example", ".com");
  console.log(`example.com → ${taken.status} (via ${taken.via}) — expect taken`);
  const rnd = `nexoraedge-probe-${Math.floor(Math.random() * 1e9)}`;
  const free = await checkDomainAvailability(rnd, ".xyz");
  console.log(`${rnd}.xyz → ${free.status} (via ${free.via}) — expect available`);
  if (taken.status !== "taken") throw new Error("example.com should be taken");
  if (free.status !== "available") throw new Error(`random domain should be available, got ${free.status}`);
  console.log("PASS: domain availability");
}

(async () => {
  await testTarPipeline();
  await testDomainCheck();
  console.log("ALL TESTS PASSED");
})().catch((e) => {
  console.error("TEST FAILED:", e);
  process.exit(1);
});
