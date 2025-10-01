export const debugLog = [];
export const metrics = {
    cacheHits: 0,
    cacheMisses: 0,
    dispatchLatencyMs: [],
    wsReconnects: 0,
    lastMetricsLog: 0
};

const LOG_CAP = 200;

export function recordEvent(event, data = {}) {
    const entry = {
        t: Date.now(),
        event,
        ...data
    };
    debugLog.push(entry);
    if (debugLog.length > LOG_CAP) {
        debugLog.shift();
    }
    window.voiceAppDebugLog = debugLog;
    if (window.VOICE_LOG_LEVEL === 'debug') {
        console.debug('[voice-debug]', event, data);
    }
}

export function addLatencySample(value) {
    if (!Number.isFinite(value)) return;
    metrics.dispatchLatencyMs.push(value);
    if (metrics.dispatchLatencyMs.length > 100) {
        metrics.dispatchLatencyMs.shift();
    }
}

export function logMetricsThrottled() {
    const now = performance.now?.() ?? Date.now();
    if (now - metrics.lastMetricsLog < 5000) {
        return;
    }
    metrics.lastMetricsLog = now;
    const samples = metrics.dispatchLatencyMs.slice().sort((a, b) => a - b);
    const avg = samples.length ? samples.reduce((sum, value) => sum + value, 0) / samples.length : 0;
    const p95 = samples.length ? samples[Math.max(0, Math.floor(samples.length * 0.95) - 1)] : 0;
    console.log(`[metrics] cache hits: ${metrics.cacheHits}, misses: ${metrics.cacheMisses}, latency avg: ${avg.toFixed(1)}ms, p95: ${p95.toFixed(1)}ms (samples: ${samples.length})`);
}
