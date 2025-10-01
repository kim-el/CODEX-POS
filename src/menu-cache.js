import { normalizeName, normalizeText, capitalizeWords } from './normalize.js';

const menuCacheState = {
    promptSignature: '',
    items: [],
    byId: new Map(),
    byKey: new Map(),
    builtAt: 0,
    fuzzyIndex: null
};

function hashPrompt(text) {
    const normalized = normalizeText(text);
    let hash = 0;
    for (let i = 0; i < normalized.length; i++) {
        hash = (hash * 31 + normalized.charCodeAt(i)) >>> 0;
    }
    return hash.toString(16);
}

function tokenizeForIndex(name, synonyms = []) {
    const baseTokens = new Set();
    const sourceStrings = [name, ...synonyms];
    sourceStrings.forEach(str => {
        const normalized = normalizeName(str);
        if (!normalized) return;
        const withoutSpaces = normalized.replace(/\s+/g, '');
        if (withoutSpaces.length >= 3) {
            for (let i = 0; i <= withoutSpaces.length - 3; i++) {
                baseTokens.add(withoutSpaces.slice(i, i + 3));
            }
        }
        normalized.split(' ').forEach(token => {
            if (token.length) baseTokens.add(token);
        });
    });
    return Array.from(baseTokens);
}

export function parseMenuFromPrompt(promptText) {
    const items = [];
    if (!promptText) {
        return items;
    }

    const lines = String(promptText).split('\n');

    lines.forEach(line => {
        const trimmed = line.trim();
        if (!trimmed) return;
        if (trimmed.startsWith('```')) return;
        if (/^#+/.test(trimmed)) return;
        const match = trimmed.match(/^[\-*•]?\s*([^:]+?)(?:\(|-|:)?\s*(?:RM|rm|\$)?\s*(\d+[\d.,]*)?/);
        if (!match) return;

        let rawName = match[1].trim();
        const priceMatch = trimmed.match(/(?:RM|rm|\$)\s*(\d+(?:\.\d+)?)/);
        const price = priceMatch ? parseFloat(priceMatch[1]) : null;
        if (!rawName) return;

        rawName = rawName
            .replace(/^[\-*•]+\s*/, '')
            .replace(/\(.*?\)/g, '')
            .replace(/\s+/g, ' ')
            .trim();

        const normalizedKey = normalizeName(rawName);
        if (!normalizedKey) return;
        const name = capitalizeWords(normalizedKey);
        const id = normalizedKey;
        const item = {
            id,
            name,
            price: typeof price === 'number' && !Number.isNaN(price) ? price : 0,
            synonyms: [name, rawName],
            tokens: tokenizeForIndex(name)
        };
        items.push(item);
    });

    return items;
}

export function buildMenuCacheFromPrompt(promptText) {
    const signature = hashPrompt(promptText || '');
    if (menuCacheState.promptSignature === signature && menuCacheState.items.length) {
        return menuCacheState;
    }

    const items = parseMenuFromPrompt(promptText);
    const byId = new Map();
    const byKey = new Map();

    items.forEach(item => {
        byId.set(item.id, item);
        byKey.set(normalizeName(item.name), item);
        (item.synonyms || []).forEach(syn => {
            const key = normalizeName(syn);
            if (key) {
                byKey.set(key, item);
            }
        });
    });

    menuCacheState.promptSignature = signature;
    menuCacheState.items = items;
    menuCacheState.byId = byId;
    menuCacheState.byKey = byKey;
    menuCacheState.builtAt = performance.now?.() ?? Date.now();
    menuCacheState.fuzzyIndex = buildSimpleIndex(items);

    return menuCacheState;
}

function buildSimpleIndex(items) {
    const map = new Map();
    items.forEach(item => {
        map.set(item.id, new Set(item.tokens || tokenizeForIndex(item.name, item.synonyms)));
    });
    return map;
}

export function getMenuCache() {
    if (!menuCacheState.items.length) {
        throw new Error('Menu cache not built yet');
    }
    return menuCacheState;
}

export function findMenuItemByName(name) {
    if (!name) return null;
    const key = normalizeName(name);
    return menuCacheState.byKey.get(key) || null;
}

export function serializeMenuItems() {
    return menuCacheState.items.slice();
}

export function getFuzzyIndex() {
    return menuCacheState.fuzzyIndex;
}
