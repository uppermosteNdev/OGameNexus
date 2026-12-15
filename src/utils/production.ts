/** Hourly production of a planet, as stored in `db.planets`. */
export interface HourlyProduction {
    metal: number;
    crystal: number;
    deuterium: number;
    lastUpdated: number;
    /** True when computed by our formula, or outdated by a mine change: must never be treated as a game value. */
    estimated?: boolean;
}

/** True only when the planet holds a production value read from the game itself. */
export function hasServerProduction<T>(planet: T): planet is T & { production: HourlyProduction } {
    const prod = (planet as any)?.production;
    if (!prod || prod.estimated) return false;
    return Number(prod.metal) > 0 || Number(prod.crystal) > 0 || Number(prod.deuterium) > 0;
}

/**
 * Picks the production to store when a sync is merged into an existing planet.
 * A game value is kept until the mines or production settings change; it is then flagged
 * as estimated so the formula takes over until the game provides a new value.
 */
export function resolvePlanetProduction(params: {
    scraped?: any;
    incoming?: any;
    existing?: any;
    isAuthoritative: boolean;
    inputsChanged: boolean;
}): HourlyProduction | undefined {
    const { scraped, incoming, existing, isAuthoritative, inputsChanged } = params;

    if (hasServerProduction({ production: scraped })) {
        return {
            metal: scraped.metal,
            crystal: scraped.crystal,
            deuterium: scraped.deuterium,
            lastUpdated: scraped.lastUpdated
        };
    }
    if (
        hasServerProduction({ production: incoming }) &&
        (isAuthoritative || (incoming.lastUpdated || 0) > (existing?.lastUpdated || 0))
    ) {
        return incoming;
    }
    if (existing && inputsChanged) return { ...existing, estimated: true };
    return existing;
}

const DOT_DECIMAL_LANGUAGES = new Set(['en', 'us', 'gb', 'mx', 'tw', 'jp']);

/**
 * Integer part of a number formatted by the game ("1,653,186.355", "1.653.186,355", "45.678").
 * A lone separator followed by 3 digits is ambiguous, so the game language decides.
 */
export function parseLocalizedInteger(raw: string, language: string): number | null {
    const text = raw.replace(/<[^>]*>/g, '').replace(/\s/g, '');
    const match = text.match(/[-\u2212]?\d[\d.,]*/);
    if (!match) return null;

    const negative = /^[-\u2212]/.test(match[0]);
    let digits = match[0].replace(/^[-\u2212]/, '').replace(/[.,]+$/, '');
    const last = Math.max(digits.lastIndexOf('.'), digits.lastIndexOf(','));

    if (last !== -1) {
        const separator = digits[last];
        const other = separator === '.' ? ',' : '.';
        const occurrences = digits.split(separator).length - 1;
        const decimalSeparator = DOT_DECIMAL_LANGUAGES.has(language.toLowerCase()) ? '.' : ',';
        const isDecimal = digits.includes(other)
            ? occurrences === 1
            : occurrences === 1 && (digits.length - last - 1 !== 3 || digits.startsWith('0') || separator === decimalSeparator);
        if (isDecimal) digits = digits.slice(0, last);
    }

    const value = parseInt(digits.replace(/\D/g, ''), 10);
    if (isNaN(value)) return null;
    return negative ? -value : value;
}
