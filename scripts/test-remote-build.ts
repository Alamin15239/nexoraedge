/* Validation harness for remote-build.ts (run with bun):
   1. workflow YAML parses (python yaml.safe_load)
   2. unzip() reads a real deflate zip created by python zipfile
   3. findServerMarkers() flags the user's real Fleet-Manager-System data
   4. planBuildForFramework returns the Next.js export plan */
import { writeFileSync, readFileSync } from "node:fs";
import { unzip, findServerMarkers, planBuildForFramework } from "@/lib/remote-build";

// --- 1. YAML ---
const { execSync } = await import("node:child_process");
const rb = await import("@/lib/remote-build");
// re-generate the yaml by calling the unexported fn? It's not exported — extract via
// a dispatch dry-run instead: temporarily replicate through the module's source.
const src = readFileSync("src/lib/remote-build.ts", "utf8");
const yamlMatch = src.match(/function workflowYaml\(\): string \{\n  return (`[^`]+`);/);
if (!yamlMatch) throw new Error("workflowYaml template not found");
const yaml = eval(yamlMatch[1]) as string;
writeFileSync("/tmp/nexora-build.yml", yaml);
const yamlCheck = execSync("python3 -c \"import yaml,sys; yaml.safe_load(open('/tmp/nexora-build.yml')); print('YAML OK')\"").toString();
console.log(yamlCheck.trim());

// --- 2. ZIP parser: python makes a deflate zip with a common prefix dir ---
execSync(
  `python3 - <<'PY'
import zipfile, os
with zipfile.ZipFile('/tmp/site.zip','w',zipfile.ZIP_DEFLATED) as z:
    z.writestr('out/index.html', '<html><body>hi</body></html>')
    z.writestr('out/style.css', 'body{color:red}')
    z.writestr('out/js/app.js', 'console.log(1)')
    z.writestr('out/nested/deep/pic.txt', 'x'*5000)
print('zip created')
PY`
);
const zipBytes = new Uint8Array(readFileSync("/tmp/site.zip"));
const entries = await unzip(zipBytes);
console.log("zip entries:", entries.map((e) => `${e.path} (${e.data.length}b)`).join(", "));
if (entries.length !== 4) throw new Error(`expected 4 entries, got ${entries.length}`);

// --- 3. marker detection with the user's real deps ---
const pkg = JSON.parse(readFileSync("/tmp/nxtest/package.json", "utf8"));
const files = new Map<string, unknown>([
  ["package.json", { data: new Uint8Array() }],
  ["src/app/page.tsx", {}],
  ["src/app/api/organizations/route.ts", {}],
  ["prisma/schema.prisma", {}],
  ["src/middleware.ts", {}],
]);
const markers = findServerMarkers(files.keys(), { ...pkg.dependencies, ...pkg.devDependencies });
console.log("markers for Fleet-Manager-System:", markers.join(" | "));
if (!markers.some((m) => m.includes("Prisma")) || !markers.some((m) => m.includes("API route"))) {
  throw new Error("marker detection failed");
}

// --- 4. build plan ---
const plan = planBuildForFramework("Next.js", { next: "15.0.0" });
console.log("plan:", JSON.stringify(plan));
if (plan.frameworkKey !== "next" || !plan.nextExport) throw new Error("bad next plan");

// clean static repo must show NO markers
const cleanMarkers = findServerMarkers(new Map([["package.json", {}], ["src/app/page.tsx", {}]]).keys(), {
  next: "15.0.0",
  react: "18",
});
console.log("clean static markers:", JSON.stringify(cleanMarkers));
if (cleanMarkers.length !== 0) throw new Error("false-positive markers on static repo");

console.log("ALL REMOTE-BUILD CHECKS PASSED");
