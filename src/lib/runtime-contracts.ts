/** Runtime contracts shared by control-plane routes and node protocol code. */

export const RUNTIME_TYPES = ["NODE", "PHP", "PYTHON"] as const;
export type RuntimeType = (typeof RUNTIME_TYPES)[number];

export const RUNTIME_NODE_STATES = [
  "PENDING",
  "ENROLLING",
  "READY",
  "DRAINING",
  "OFFLINE",
  "REVOKED",
] as const;
export type RuntimeNodeState = (typeof RUNTIME_NODE_STATES)[number];

export const RUNTIME_WORKLOAD_STATES = [
  "QUEUED",
  "BUILDING",
  "IMAGE_READY",
  "SCHEDULING",
  "STARTING",
  "HEALTH_CHECKING",
  "ACTIVE",
  "FAILED",
  "STOPPING",
  "STOPPED",
  "ROLLING_BACK",
] as const;
export type RuntimeWorkloadState = (typeof RUNTIME_WORKLOAD_STATES)[number];

export const RUNTIME_HEALTH_STATES = ["UNKNOWN", "STARTING", "HEALTHY", "UNHEALTHY"] as const;
export type RuntimeHealthState = (typeof RUNTIME_HEALTH_STATES)[number];

export interface RuntimeResourceRequest {
  cpuMillicores: number;
  memoryMb: number;
  diskMb: number;
  pidsLimit: number;
}

export interface RuntimeNodeCapacity {
  cpuCores: number;
  memoryMb: number;
  diskGb: number;
  reservedCpuCores: number;
  reservedMemoryMb: number;
  reservedDiskGb: number;
}

export interface RuntimeNodeHeartbeat {
  nodeId: string;
  keyId: string;
  timestamp: number;
  nonce: string;
  capacity: RuntimeNodeCapacity;
  activeWorkloads: number;
}

export const DEFAULT_RUNTIME_RESOURCES: Readonly<RuntimeResourceRequest> = Object.freeze({
  cpuMillicores: 500,
  memoryMb: 512,
  diskMb: 2048,
  pidsLimit: 128,
});

export const MAX_RUNTIME_RESOURCES: Readonly<RuntimeResourceRequest> = Object.freeze({
  cpuMillicores: 4000,
  memoryMb: 8192,
  diskMb: 51200,
  pidsLimit: 512,
});

export function isRuntimeType(value: unknown): value is RuntimeType {
  return typeof value === "string" && (RUNTIME_TYPES as readonly string[]).includes(value);
}

export function isRuntimeNodeState(value: unknown): value is RuntimeNodeState {
  return typeof value === "string" && (RUNTIME_NODE_STATES as readonly string[]).includes(value);
}

export function isRuntimeWorkloadState(value: unknown): value is RuntimeWorkloadState {
  return typeof value === "string" && (RUNTIME_WORKLOAD_STATES as readonly string[]).includes(value);
}

export function isValidResourceRequest(value: unknown): value is RuntimeResourceRequest {
  if (!value || typeof value !== "object") return false;
  const request = value as Record<string, unknown>;
  const keys: (keyof RuntimeResourceRequest)[] = ["cpuMillicores", "memoryMb", "diskMb", "pidsLimit"];
  return keys.every((key) => {
    const n = request[key];
    return typeof n === "number" && Number.isSafeInteger(n) && n > 0 &&
      n <= MAX_RUNTIME_RESOURCES[key];
  });
}

export function canTransitionWorkload(from: RuntimeWorkloadState, to: RuntimeWorkloadState): boolean {
  if (from === to) return true;
  const transitions: Record<RuntimeWorkloadState, readonly RuntimeWorkloadState[]> = {
    QUEUED: ["BUILDING", "FAILED", "STOPPED"],
    BUILDING: ["IMAGE_READY", "FAILED", "STOPPED"],
    IMAGE_READY: ["SCHEDULING", "FAILED", "STOPPED"],
    SCHEDULING: ["STARTING", "FAILED", "STOPPED"],
    STARTING: ["HEALTH_CHECKING", "FAILED", "STOPPING"],
    HEALTH_CHECKING: ["ACTIVE", "FAILED", "STOPPING"],
    ACTIVE: ["ROLLING_BACK", "STOPPING", "FAILED"],
    FAILED: ["ROLLING_BACK", "STOPPED"],
    STOPPING: ["STOPPED", "FAILED"],
    STOPPED: [],
    ROLLING_BACK: ["STARTING", "HEALTH_CHECKING", "ACTIVE", "FAILED"],
  };
  return transitions[from].includes(to);
}
