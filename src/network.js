/** Bound network requests without retrying non-idempotent operations. */
export async function fetchWithTimeout(input, options = {}, timeoutMs = 15000) {
    const controller = new AbortController();
    const parentSignal = options.signal || (input instanceof Request ? input.signal : null);
    const abortFromParent = () => controller.abort(parentSignal.reason);
    if (parentSignal?.aborted) abortFromParent();
    else parentSignal?.addEventListener('abort', abortFromParent, { once: true });
    const timer = setTimeout(() => controller.abort(new DOMException('Network request timed out', 'TimeoutError')), timeoutMs);
    try {
        return await fetch(input, { ...options, signal: controller.signal });
    } finally {
        clearTimeout(timer);
        parentSignal?.removeEventListener('abort', abortFromParent);
    }
}
