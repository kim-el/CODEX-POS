const wordToNumber = {
    satu: 1,
    dua: 2,
    tiga: 3,
    empat: 4,
    lima: 5,
    enam: 6,
    tujuh: 7,
    lapan: 8,
    sembilan: 9,
    sepuluh: 10,
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10
};

export function extractQuantity(text, span) {
    if (!text) return 1;
    const [start, end] = span || [0, text.length];
    const windowStart = Math.max(0, start - 64);
    const windowEnd = Math.min(text.length, end + 64);
    const windowText = text.slice(windowStart, windowEnd).toLowerCase();

    const wordMatch = windowText.match(/\b(satu|dua|tiga|empat|lima|enam|tujuh|lapan|sembilan|sepuluh|one|two|three|four|five|six|seven|eight|nine|ten)\b/);
    if (wordMatch) {
        return wordToNumber[wordMatch[1]] || 1;
    }

    const digitMatch = windowText.match(/\b(?!\d+\.\d{1,2})(\d{1,2})\b/);
    if (digitMatch) {
        const value = parseInt(digitMatch[1], 10);
        if (Number.isFinite(value) && value > 0) {
            return Math.min(value, 99);
        }
    }

    return 1;
}

export function extractModifiers(text, span, menuItem) {
    const lower = text.toLowerCase();
    const modifiers = [];

    if (/kurang ?manis|tak ?nak ?manis/.test(lower)) {
        modifiers.push({ name: 'kurang manis', qty: 1, delta: -0.2 });
    }

    if (/dalam (mangkuk|bowl)/.test(lower)) {
        modifiers.push({ name: 'dalam mangkuk', qty: 1, delta: 0.5 });
    }

    if (!menuItem || !Array.isArray(menuItem.modifiers)) {
        return modifiers;
    }

    return modifiers.map(mod => {
        const matched = menuItem.modifiers.find(candidate => {
            const names = [candidate.name, ...(candidate.synonyms || [])];
            return names.some(n => n.toLowerCase() === mod.name.toLowerCase());
        });
        if (matched) {
            return {
                name: matched.name,
                qty: mod.qty,
                delta: typeof matched.price === 'number' ? matched.price : mod.delta
            };
        }
        return mod;
    });
}
