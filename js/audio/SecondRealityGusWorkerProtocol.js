// Shared message primitives; no audio engine or preparation work is imported.
export const SECOND_REALITY_GUS_WORKER_PROTOCOL = 1;

export function gusWorkerAbortError(message = 'A newer GUS preparation request superseded this one') {
  return new DOMException(message, 'AbortError');
}

export function gusWorkerMessageId(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`Invalid GUS worker ${name}`);
  return value;
}

// Transfer an already-detached DTO without duplicating aliases. Shared buffers
// are intentionally not transferable; callers must not mutate immutable assets.
export function secondRealityGusTransferables(value) {
  const objects = new Set(), buffers = new Set();
  function visit(item) {
    if (!item || typeof item !== 'object' || objects.has(item)) return;
    objects.add(item);
    if (item instanceof ArrayBuffer) { buffers.add(item); return; }
    if (ArrayBuffer.isView(item)) {
      if (item.buffer instanceof ArrayBuffer) buffers.add(item.buffer);
      return;
    }
    if (item instanceof Map) for (const [key, child] of item) { visit(key); visit(child); }
    else if (item instanceof Set) for (const child of item) visit(child);
    else for (const child of Object.values(item)) visit(child);
  }
  visit(value);
  return [...buffers];
}
