import { normalizeName, normalizeText } from './normalize.js';

let indexedItems = [];
let tokenSets = new Map();

function ensureSet(id) {
    if (!tokenSets.has(id)) {
        tokenSets.set(id, new Set());
    }
    return tokenSets.get(id);
}

function tokenize(str) {
    const normalized = normalizeName(str);
    const compact = normalized.replace(/\s+/g, '');
    const set = new Set();
    if (compact.length >= 3) {
        for (let i = 0; i <= compact.length - 3; i++) {
            set.add(compact.slice(i, i + 3));
        }
    }
    normalized.split(' ').forEach(token => {
        if (token.length) set.add(token);
    });
    return set;
}

function buildIndex(menu) {
    indexedItems = menu || [];
    tokenSets = new Map();
    indexedItems.forEach(item => {
        const baseSet = ensureSet(item.id);
        tokenize(item.name).forEach(tok => baseSet.add(tok));
        (item.synonyms || []).forEach(syn => {
            tokenize(syn).forEach(tok => baseSet.add(tok));
        });
    });
}

function jaccard(a, b) {
    if (!a.size || !b.size) return 0;
    let intersection = 0;
    a.forEach(token => {
        if (b.has(token)) {
            intersection++;
        }
    });
    const union = new Set([...a, ...b]).size;
    return union ? intersection / union : 0;
}

self.onmessage = event => {
    const msg = event.data;
    if (msg.type === 'INDEX') {
        buildIndex(msg.menu || []);
        self.postMessage({ type: 'INDEXED', count: indexedItems.length });
        return;
    }

    if (msg.type === 'MATCH') {
        const requestId = msg.requestId;
        const text = normalizeText(msg.text || '');
        const inputTokens = tokenize(text);
        const results = [];
        indexedItems.forEach(item => {
            const score = jaccard(inputTokens, tokenSets.get(item.id) || new Set());
            if (score > 0) {
                results.push({
                    itemId: item.id,
                    name: item.name,
                    score,
                    span: [0, text.length],
                    text
                });
            }
        });
        results.sort((a, b) => b.score - a.score);
        self.postMessage({
            type: 'MATCH_RESULT',
            requestId,
            results: results.slice(0, msg.topK || 5)
        });
    }
};
