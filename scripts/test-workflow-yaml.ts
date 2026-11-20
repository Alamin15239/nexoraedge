/* Validate the NexoraEdge build workflow YAML + env loader script syntax,
   and simulate the env-loader against GITHUB_ENV to prove injection works. */
import { parse } from "yaml";
import { workflowYaml, envScript } from "../src/lib/remote-build.ts";
import { writeFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const yaml = workflowYaml();
const doc = parse(yaml);

const inputs = doc.on["workflow_dispatch"].inputs;
const steps = doc.jobs.build.steps.map((s: { name?: string }) => s.name);
console.log("inputs:", Object.keys(inputs).join(", "));
console.log("steps:", steps.join(" | "));
if (!inputs.env_vars) throw new Error("env_vars input missing");
if (!steps.includes("Apply NexoraEdge environment variables")) throw new Error("env step missing");
if (!steps.includes("Patch Next.js for static export")) throw new Error("patch step missing");

// Simulate the env loader: NEXORA_ENV_VARS JSON -> GITHUB_ENV heredoc lines.
const dir = mkdtempSync(join(tmpdir(), "nexora-env-"));
const githubEnv = join(dir, "github_env");
const envLoader = envScript();
writeFileSync(join(dir, "nexora-env.cjs"), envLoader);
const payload = JSON.stringify({
  NEXT_PUBLIC_API_URL: "https://api.fleet.example.com",
  DATABASE_URL: "postgres://fleet:pass@db.local:5432/fleet\nsecond-line-secret",
  "bad key!": "dropped",
});
const out = execFileSync("node", [join(dir, "nexora-env.cjs")], {
  env: { ...process.env, NEXORA_ENV_VARS: payload, GITHUB_ENV: githubEnv },
}).toString();
console.log("loader:", out.trim());
const written = readFileSync(githubEnv, "utf8");
console.log("GITHUB_ENV:\n" + written);
if (!written.includes("<<NEXORA_DATABASE_URL")) throw new Error("heredoc missing");
if (!written.includes("second-line-secret")) throw new Error("multiline value lost");
if (written.includes("bad key!")) throw new Error("invalid key leaked");

console.log("WORKFLOW YAML OK, ENV LOADER OK");
