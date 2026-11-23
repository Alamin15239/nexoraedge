/* Validate that remote builds never transport environment values through
   workflow_dispatch inputs or workflow-run metadata. */
import { parse } from "yaml";
import { readFileSync } from "node:fs";
import { workflowYaml } from "../src/lib/remote-build.ts";

const yaml = workflowYaml();
const doc = parse(yaml);
const inputs = doc.on["workflow_dispatch"].inputs;
const steps = doc.jobs.build.steps.map((s: { name?: string }) => s.name);

if ("env_vars" in inputs) throw new Error("unsafe env_vars dispatch input is present");
if (Object.keys(inputs).some((key) => /secret|token|env_vars/i.test(key))) {
  throw new Error("secret material or secret references must not be workflow_dispatch inputs");
}
if (yaml.includes("NEXORA_ENV_VARS")) throw new Error("environment payload is referenced by the workflow");
if (doc.permissions?.["id-token"] !== "write") throw new Error("GitHub OIDC permission is missing");
if (!("environment_enabled" in inputs)) throw new Error("environment-enabled flag is missing");
if (!steps.includes("Load encrypted deployment environment")) throw new Error("OIDC environment exchange step missing");
if (steps.indexOf("Load encrypted deployment environment") > steps.indexOf("Build")) {
  throw new Error("environment must be loaded before the build step");
}
if (!yaml.includes("api://nexoraedge-remote-build")) throw new Error("custom OIDC audience is missing");
if (!yaml.includes("NEXORA_BUILD_COMMAND:") || !yaml.includes('CMD="$NEXORA_BUILD_COMMAND"')) {
  throw new Error("build command must be passed as data, not interpolated into shell source");
}
if (!yaml.includes("NEXORA_OUTPUT_DIR:") || !yaml.includes('DIR="$NEXORA_OUTPUT_DIR"')) {
  throw new Error("output directory must be passed as data, not interpolated into shell source");
}
if (yaml.includes('CMD="${{ github.event.inputs.build_command }}"') || yaml.includes('DIR="${{ github.event.inputs.output_dir }}"')) {
  throw new Error("unsafe direct workflow-input interpolation detected");
}
if (!yaml.includes("/api/internal/remote-build-secrets")) throw new Error("one-time secret broker endpoint is missing");
if (yaml.includes("GITHUB_ENV")) throw new Error("build secrets must not be exported to every later workflow step");
if (!steps.includes("Install dependencies in isolated container")) throw new Error("dependency installation must be isolated from OIDC credentials");
if (!yaml.includes("persist-credentials: false")) throw new Error("GitHub checkout credentials must not be persisted into the customer workspace");
if (!yaml.includes("node:20-bookworm")) throw new Error("isolated Node build container is missing");
if (!yaml.includes("delete runnerEnv.ACTIONS_ID_TOKEN_REQUEST_URL") || !yaml.includes("delete runnerEnv.ACTIONS_ID_TOKEN_REQUEST_TOKEN")) {
  throw new Error("GitHub OIDC credentials must not enter the customer build container");
}
if (!yaml.includes('runnerEnv[key] = String(value)') || !yaml.includes('args.push("--env", key)')) {
  throw new Error("build environment must be passed only to the isolated container");
}
if (!yaml.includes('delete runnerEnv.ACTIONS_ID_TOKEN_REQUEST_TOKEN')) throw new Error("OIDC token must be removed before spawning customer build code");
if (!yaml.includes("for attempt in $(seq 1 30)")) throw new Error("workflow run binding retry is missing");
if (!steps.includes("Patch Next.js for static export")) throw new Error("static-export patch step missing");
if (!steps.includes("Build")) throw new Error("build step missing");

const qualityWorkflow = parse(readFileSync(".github/workflows/quality.yml", "utf8"));
const qualitySteps = qualityWorkflow.jobs?.checks?.steps ?? [];
const checkout = qualitySteps.find((step: { name?: string }) => step.name === "Check out repository");
if (checkout?.with?.["persist-credentials"] !== false) {
  throw new Error("quality workflow must not persist GitHub credentials into the checkout");
}
if (qualityWorkflow.permissions?.contents !== "read") {
  throw new Error("quality workflow must use read-only repository permissions");
}
if (qualitySteps.some((step: { name?: string }) => /lockfile/i.test(step.name ?? ""))) {
  throw new Error("quality workflow must not mutate or auto-commit the dependency lockfile");
}
const install = qualitySteps.find((step: { name?: string }) => step.name === "Install locked dependencies");
if (!String(install?.run ?? "").includes("npm ci")) {
  throw new Error("quality workflow must install the committed lockfile with npm ci");
}

console.log("WORKFLOW YAML OK; ENVIRONMENT VALUES USE VERIFIED OIDC EXCHANGE");
