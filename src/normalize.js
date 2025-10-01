export function normalizeText(input) {
    return String(input || '')
        .replace(/\u00a0/g, ' ')
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[“”„”"']/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

export function normalizeName(input) {
    const normalized = normalizeText(input);
    return normalized.replace(/\b([a-z])\s+(?=[a-z])/g, '$1');
}

export function capitalizeWords(input) {
    return String(input || '')
        .toLowerCase()
        .replace(/\b\w/g, char => char.toUpperCase());
}
