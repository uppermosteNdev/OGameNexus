import { OFFICIAL_GAME_ENTITIES } from '../i18n/gameData';
import { cleanUniverseId } from './universe';

/**
 * Flyable ship tech IDs (excludes 212 Solar Satellites and 217 Crawlers,
 * which cannot fly and do not appear on OGame's fleetdispatch page).
 */
export const FLYABLE_SHIP_IDS: readonly number[] = [
    202, 203, 204, 205, 206, 207, 208, 209, 210, 211, 213, 214, 215, 218, 219
];

/**
 * All ship tech IDs (flyable + 212 Solar Satellite + 217 Crawler).
 */
export const ALL_SHIP_IDS: readonly number[] = [
    202, 203, 204, 205, 206, 207, 208, 209, 210, 211, 212, 213, 214, 215, 217, 218, 219
];

/**
 * Canonical English keys matching ScrapOptimizer's SHIP_RESOURCES table.
 */
export const SHIP_ID_TO_CANONICAL_NAME: Record<number, string> = {
    202: 'Small Cargo',
    203: 'Large Cargo',
    204: 'Light Fighter',
    205: 'Heavy Fighter',
    206: 'Cruiser',
    207: 'Battleship',
    208: 'Colony Ship',
    209: 'Recycler',
    210: 'Espionage Probe',
    211: 'Bomber',
    212: 'Solar Satellite',
    213: 'Destroyer',
    214: 'Deathstar',
    215: 'Battlecruiser',
    217: 'Crawler',
    218: 'Reaper',
    219: 'Pathfinder',
};

const KNOWN_SHIP_ID_SET = new Set<number>(ALL_SHIP_IDS);

/**
 * Normalizes a localized ship label for exact dictionary matching across all scripts:
 * - Maps Polish ł/Ł -> l, German ß -> ss, Turkish İ/ı -> i
 * - Strips diacritics via NFD (Cyrillic ё -> е, Latin accents, Greek tonos, etc.)
 * - Lowercases
 * - Normalizes backticks (`) and typographic apostrophes (’ ‘ ´ ʼ) to ASCII '
 * - Strips ASCII and CJK fullwidth colons (: / ：) and trailing punctuation
 */
export function normalizeShipLabel(raw: string | null | undefined): string {
    if (!raw) return '';
    return raw
        .replace(/[łŁ]/g, 'l')
        .replace(/ß/g, 'ss')
        .replace(/[İı]/g, 'i')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[`´’‘ʼ]/g, "'")
        .replace(/[:\uFF1A]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

// Verified supplemental regional spellings (only full names >= 4 chars eligible for substring fallback)
const SUPPLEMENTAL_FULL_ALIASES: Record<number, string[]> = {
    202: ['carguero pequeno', 'kleiner transporter', 'petit transporteur'],
    203: ['carguero grande', 'grosser transporter', 'grand transporteur'],
    204: ['leichter jaeger'],
    205: ['schwerer jaeger'],
    209: ['recicladora'],
    210: ["sonde d'espionnage", 'sonde despionnage'],
    213: ['zerstoerer'],
    214: ['death star'],
    218: ['zniwiarz'],
    219: ['eclaireur'],
};

// Exact-match-only short abbreviations (NEVER eligible for .includes() substring matching)
const EXACT_ONLY_ABBREVIATIONS: Record<number, string[]> = {
    202: ['sc'],
    203: ['lc'],
    204: ['lf'],
    205: ['hf'],
    206: ['cr'],
    207: ['bs'],
    208: ['cs'],
    209: ['rec'],
    210: ['ep', 'probe'],
    213: ['dd'],
    214: ['rip'],
    215: ['bc'],
    219: ['pf'],
};

const EXACT_NAME_TO_SHIP_ID = new Map<string, number>();
const SUBSTRING_ALIASES: Array<{ normalized: string; shipId: number }> = [];

function initStaticShipMaps(): void {
    const substringSeen = new Set<string>();

    const registerExact = (label: string, shipId: number) => {
        const norm = normalizeShipLabel(label);
        if (norm && !EXACT_NAME_TO_SHIP_ID.has(norm)) {
            EXACT_NAME_TO_SHIP_ID.set(norm, shipId);
        }
    };

    const registerFull = (label: string, shipId: number) => {
        const norm = normalizeShipLabel(label);
        if (!norm) return;
        if (!EXACT_NAME_TO_SHIP_ID.has(norm)) {
            EXACT_NAME_TO_SHIP_ID.set(norm, shipId);
        }
        // Only register safe full names (>= 4 chars) for longest-first substring fallback
        if (norm.length >= 4 && !substringSeen.has(`${norm}|${shipId}`)) {
            substringSeen.add(`${norm}|${shipId}`);
            SUBSTRING_ALIASES.push({ normalized: norm, shipId });
        }
    };

    // 1. Official Gameforge localization.xml strings across all 12 bundled languages
    //    (en, de, fr, ro, pl, nl, es, it, ru, tr, br, pt)
    ALL_SHIP_IDS.forEach((shipId) => {
        EXACT_NAME_TO_SHIP_ID.set(String(shipId), shipId);
        const canonical = SHIP_ID_TO_CANONICAL_NAME[shipId];
        if (canonical) registerFull(canonical, shipId);

        const entity = OFFICIAL_GAME_ENTITIES[shipId];
        if (entity) {
            Object.entries(entity).forEach(([field, val]) => {
                if (field !== 'id' && typeof val === 'string' && val.trim()) {
                    registerFull(val, shipId);
                }
            });
        }

        const extraFull = SUPPLEMENTAL_FULL_ALIASES[shipId];
        if (extraFull) {
            extraFull.forEach((alias) => registerFull(alias, shipId));
        }

        const exactAbbrevs = EXACT_ONLY_ABBREVIATIONS[shipId];
        if (exactAbbrevs) {
            exactAbbrevs.forEach((abbr) => registerExact(abbr, shipId));
        }
    });

    // Sort longest-first so compound names (e.g. "battlecruiser", "incrociatore da battaglia")
    // always match before shorter substrings ("cruiser", "incrociatore").
    SUBSTRING_ALIASES.sort((a, b) => b.normalized.length - a.normalized.length);
}

initStaticShipMaps();

/**
 * Storage key for per-universe passively learned localized ship names (from OGame DOM).
 */
export function getShipNameMapStorageKey(universe?: string): string {
    const cleanUni = universe ? cleanUniverseId(universe) : '';
    return cleanUni ? `nexus_ship_name_map_${cleanUni}` : 'nexus_ship_name_map';
}

/**
 * Resolves any localized ship name, numeric ID, or abbreviation to its OGame tech ID (202-219).
 *
 * Resolution order (collision-free):
 * 1. Direct numeric ship ID (202-219)
 * 2. Exact match in per-universe DOM-learned map (covers ALL ~28+ OGame languages)
 * 3. Exact match in 12-language OFFICIAL_GAME_ENTITIES + abbreviations map
 * 4. Longest-first safe substring match (>= 4 chars) in learned map
 * 5. Longest-first safe substring match (>= 4 chars) in static full-name map
 */
export function resolveShipId(
    rawName: string | number | null | undefined,
    learnedMap?: Record<string, number> | null
): number | null {
    if (rawName === null || rawName === undefined) return null;

    if (typeof rawName === 'number') {
        return KNOWN_SHIP_ID_SET.has(rawName) ? rawName : null;
    }

    const trimmed = String(rawName).trim();
    if (!trimmed) return null;

    if (/^\d+$/.test(trimmed)) {
        const asNum = parseInt(trimmed, 10);
        if (KNOWN_SHIP_ID_SET.has(asNum)) return asNum;
    }

    const norm = normalizeShipLabel(trimmed);
    if (!norm) return null;

    // Pass 1: Exact match in passively learned live server map (any OGame language)
    if (learnedMap && typeof learnedMap === 'object') {
        const learnedExact = learnedMap[norm];
        if (typeof learnedExact === 'number' && KNOWN_SHIP_ID_SET.has(learnedExact)) {
            return learnedExact;
        }
    }

    // Pass 2: Exact match in 12-language official table + abbreviations
    const staticExact = EXACT_NAME_TO_SHIP_ID.get(norm);
    if (staticExact !== undefined) {
        return staticExact;
    }

    // Pass 3: Safe longest-first substring match in learned map (>= 4 chars)
    if (learnedMap && typeof learnedMap === 'object') {
        const learnedEntries = Object.entries(learnedMap)
            .filter(([k, v]) => k.length >= 4 && typeof v === 'number' && KNOWN_SHIP_ID_SET.has(v))
            .sort((a, b) => b[0].length - a[0].length);
        for (const [k, v] of learnedEntries) {
            if (norm.includes(k)) return v;
        }
    }

    // Pass 4: Safe longest-first substring match in static full-name table (>= 4 chars)
    for (const entry of SUBSTRING_ALIASES) {
        if (norm.includes(entry.normalized)) {
            return entry.shipId;
        }
    }

    return null;
}

/**
 * Resolves any localized ship name or ID to its canonical English key (e.g. "Large Cargo").
 */
export function resolveCanonicalShipName(
    rawName: string | number | null | undefined,
    learnedMap?: Record<string, number> | null
): string | null {
    const id = resolveShipId(rawName, learnedMap);
    return id !== null ? (SHIP_ID_TO_CANONICAL_NAME[id] || null) : null;
}

/**
 * Passively extracts `{ normalizedLocalizedName: shipId }` from OGame's Fleet Dispatch
 * or Shipyard DOM (`li.technology[data-technology="202..219"]`). Zero network requests.
 */
export function extractShipNameMapFromDom(root: Document | Element = document): Record<string, number> {
    const discovered: Record<string, number> = {};
    if (!root || typeof root.querySelectorAll !== 'function') return discovered;

    const nodes = root.querySelectorAll('li.technology[data-technology], .technology[data-technology]');
    nodes.forEach((node) => {
        const idAttr = node.getAttribute('data-technology');
        if (!idAttr) return;
        const shipId = parseInt(idAttr, 10);
        if (!KNOWN_SHIP_ID_SET.has(shipId)) return;

        const rawLabel =
            node.getAttribute('aria-label') ||
            node.querySelector('.technology-name')?.textContent ||
            node.querySelector('[aria-label]')?.getAttribute('aria-label') ||
            '';

        const cleaned = rawLabel.replace(/\s*\(\d[\d.,\s]*\)\s*$/, '').trim();
        const norm = normalizeShipLabel(cleaned);
        if (norm && norm.length >= 2) {
            discovered[norm] = shipId;
        }
    });

    return discovered;
}
