/* Validate that remote builds never transport environment values through
   workflow_dispatch inputs or workflow-run metadata. */
import { parse } from "yaml";
import { workflowYaml } from "../src/lib/remote-build.ts";

const yaml = workflowYaml();
const doc = parse(yaml);
const inputs = doc.on["workflow_dispatch"].inputs;
const steps = doc.jobs.build.steps.map((s: { name?: string }) => s.name);

if ("env_vars" in inputs) throw new Error("unsafe env_vars dispatch input is present");
if (yaml.includes("NEXORA_ENV_VARS")) throw new Error("environment payload is referenced by the workflow");
if (steps.some((name: string | undefined) => name?.toLowerCase().includes("environment variables"))) {
  throw new Error("environment injection step is present");
}
if (!steps.includes("Patch Next.js for static export")) throw new Error("static-export patch step missing");
if (!steps.includes("Build")) throw new Error("build step missing");

console.log("WORKFLOW YAML OK; NO ENVIRONMENT VALUES IN DISPATCH");
