let lastSignature = '';
let lastSignatureTime = 0;

export function resetDecider() {
    lastSignature = '';
    lastSignatureTime = 0;
}

function buildSignature(items) {
    return items
        .map(item => `${item.itemId}:${item.quantity}:${item.mods.map(mod => mod.name).join(',')}`)
        .sort()
        .join('|');
}

export function decideCommit({ isFinal, parsed, config }) {
    const { ASR_COMMIT = 'final', MATCH_MIN_SCORE = 0.82, PARTIAL_MIN_SCORE = 0.92 } = config || {};
    if (!Array.isArray(parsed) || parsed.length === 0) {
        return [];
    }

    const threshold = isFinal || ASR_COMMIT === 'final' ? MATCH_MIN_SCORE : PARTIAL_MIN_SCORE;
    const filtered = parsed.filter(item => item.score >= threshold);
    if (!filtered.length) {
        return [];
    }

    if (ASR_COMMIT === 'final' && !isFinal) {
        return [];
    }

    if (!isFinal && ASR_COMMIT !== 'final') {
        const signature = buildSignature(filtered);
        const now = performance.now?.() ?? Date.now();
        if (signature === lastSignature && now - lastSignatureTime < 1500) {
            return [];
        }
        lastSignature = signature;
        lastSignatureTime = now;
    }

    if (isFinal) {
        lastSignature = '';
        lastSignatureTime = 0;
    }

    return filtered;
}
