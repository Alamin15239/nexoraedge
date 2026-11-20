import {
  canTransitionWorkload,
  isRuntimeType,
  isValidResourceRequest,
} from "../src/lib/runtime-contracts";

const assert = (condition: boolean, message: string) => {
  if (!condition) throw new Error(message);
};

assert(isRuntimeType("NODE"), "NODE runtime should be accepted");
assert(isRuntimeType("PHP"), "PHP runtime should be accepted");
assert(isRuntimeType("PYTHON"), "PYTHON runtime should be accepted");
assert(!isRuntimeType("DOCKER"), "arbitrary runtime should be rejected");

assert(isValidResourceRequest({
  cpuMillicores: 500,
  memoryMb: 512,
  diskMb: 2048,
  pidsLimit: 128,
}), "valid bounded resource request should pass");
assert(!isValidResourceRequest({
  cpuMillicores: 999999,
  memoryMb: 512,
  diskMb: 2048,
  pidsLimit: 128,
}), "CPU request above hard maximum should fail");
assert(!isValidResourceRequest({
  cpuMillicores: 500,
  memoryMb: -1,
  diskMb: 2048,
  pidsLimit: 128,
}), "negative memory must fail");

assert(canTransitionWorkload("QUEUED", "BUILDING"), "queued should build");
assert(canTransitionWorkload("HEALTH_CHECKING", "ACTIVE"), "healthy check may activate");
assert(!canTransitionWorkload("STOPPED", "ACTIVE"), "stopped workload is terminal");
assert(!canTransitionWorkload("QUEUED", "ACTIVE"), "queued cannot skip safety gates");

console.log("Runtime contract checks passed");
