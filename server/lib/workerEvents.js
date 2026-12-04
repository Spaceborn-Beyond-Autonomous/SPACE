import { EventEmitter } from "node:events";

const emitter = new EventEmitter();
emitter.setMaxListeners(200);

/**
 * Emits a real-time worker job event to all SSE/WebSocket subscribers.
 * @param {string} jobId
 * @param {{ type: "status" | "stdout" | "stderr" | "done", jobId?: string, data: any, timestamp?: string }} event
 */
export function emitJobEvent(jobId, event) {
  if (!jobId) return;
  const payload = {
    type: event?.type || "status",
    jobId,
    data: event?.data ?? null,
    timestamp: event?.timestamp || new Date().toISOString(),
  };
  emitter.emit(`job:${jobId}`, payload);
  emitter.emit("job:*", payload);
}

/**
 * Subscribes to events for a specific jobId (or "*" for all jobs).
 * Returns an unsubscribe function.
 * @param {string} jobId
 * @param {(event: any) => void} handler
 * @returns {() => void}
 */
export function subscribeJobEvents(jobId, handler) {
  const channel = jobId === "*" ? "job:*" : `job:${jobId}`;
  emitter.on(channel, handler);
  return () => {
    emitter.off(channel, handler);
  };
}
