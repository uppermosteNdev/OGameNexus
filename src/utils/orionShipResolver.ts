import { SHIP_DATA } from '../db/staticData';
import { OFFICIAL_GAME_ENTITIES, SupportedLanguage, detectLanguageFromServerLink } from '../i18n/gameData';
import { getOrionLoca } from '../i18n/orionMissions';

export interface ShipCostInfo {
  metal: number;
  crystal: number;
  deuterium: number;
  msu: number;
}

export interface ResolvedShipInfo {
  shipId: number;
  canonicalName: string;
  iconAttr: string;
  baseCargo: number;
  cost: ShipCostInfo;
  msu: number;
}

export interface ShipResolveOptions {
  tooltipContainer?: Element | null;
  activeLang?: SupportedLanguage | null;
  orionLoca?: Record<string, string> | null;
}

const SUPPORTED_LANGS: readonly SupportedLanguage[] = [
  'en', 'de', 'fr', 'ro', 'pl', 'nl', 'es', 'it', 'ru', 'tr', 'br', 'pt'
];

/** Maps OGame <technology-icon> attribute / CSS class tokens to canonical ship names. */
export const ICON_ATTR_TO_SHIP: Record<string, string> = {
  fighterlight: 'light fighter',
  fighterheavy: 'heavy fighter',
  cruiser: 'cruiser',
  battleship: 'battleship',
  interceptor: 'battlecruiser',
  bomber: 'bomber',
  destroyer: 'destroyer',
  deathstar: 'deathstar',
  reaper: 'reaper',
  explorer: 'pathfinder',
  pathfinder: 'pathfinder',
  transportersmall: 'small cargo',
  transporterlarge: 'large cargo',
  colonyship: 'colony ship',
  recycler: 'recycler',
  espionageprobe: 'espionage probe',
  crawler: 'crawler',
  solarsatellite: 'solar satellite'
};

/** Official base cargo capacities for all OGame vessels (before player Hyperspace Tech). */
export const SHIP_ID_TO_BASE_CARGO: Record<number, number> = {
  202: 5000,    // Small Cargo
  203: 25000,   // Large Cargo
  204: 50,      // Light Fighter
  205: 100,     // Heavy Fighter
  206: 800,     // Cruiser
  207: 1500,    // Battleship
  208: 7500,    // Colony Ship
  209: 20000,   // Recycler
  210: 5,       // Espionage Probe
  211: 500,     // Bomber
  212: 0,       // Solar Satellite
  213: 2000,    // Destroyer
  214: 1000000, // Deathstar (RIP)
  215: 750,     // Battlecruiser
  216: 0,       // Trade Ship
  217: 0,       // Crawler
  218: 10000,   // Reaper
  219: 10000    // Pathfinder
};

export const SHIP_NAME_TO_ID: Record<string, number> = {
  'small cargo': 202,
  'large cargo': 203,
  'light fighter': 204,
  'heavy fighter': 205,
  'cruiser': 206,
  'battleship': 207,
  'colony ship': 208,
  'recycler': 209,
  'espionage probe': 210,
  'bomber': 211,
  'solar satellite': 212,
  'destroyer': 213,
  'deathstar': 214,
  'battlecruiser': 215,
  'trade ship': 216,
  'crawler': 217,
  'reaper': 218,
  'pathfinder': 219
};

export const CANONICAL_SHIP_TO_ICON_ATTR: Record<string, string> = {
  'light fighter': 'fighterlight',
  'heavy fighter': 'fighterheavy',
  'cruiser': 'cruiser',
  'battleship': 'battleship',
  'battlecruiser': 'interceptor',
  'bomber': 'bomber',
  'destroyer': 'destroyer',
  'deathstar': 'deathstar',
  'reaper': 'reaper',
  'pathfinder': 'pathfinder',
  'small cargo': 'transportersmall',
  'large cargo': 'transporterlarge',
  'colony ship': 'colonyship',
  'recycler': 'recycler',
  'espionage probe': 'espionageprobe',
  'crawler': 'crawler',
  'solar satellite': 'solarsatellite',
  'trade ship': 'transporterlarge'
};

export const SHIP_COST_MAP: Record<string, ShipCostInfo> = {};
export const SHIP_MSU_MAP: Record<string, number> = {};
export const SHIP_COST_BY_KEY: Record<string, ShipCostInfo> = {};
SHIP_DATA.forEach((s) => {
  const m = s.metadata?.cost?.metal || 0;
  const c = s.metadata?.cost?.crystal || 0;
  const d = s.metadata?.cost?.deuterium || 0;
  const msu = m * 1.0 + c * 1.5 + d * 3.0;
  const key = s.name.toLowerCase().trim();
  const info = { metal: m, crystal: c, deuterium: d, msu };
  SHIP_COST_MAP[key] = info;
  SHIP_MSU_MAP[key] = msu;
  SHIP_COST_BY_KEY[key] = info;
  SHIP_COST_BY_KEY[String(s.id)] = info;
});

/**
 * Strips legacy pre-fix ship build costs when an older wave/cumulative record baked them
 * inside raw metal/crystal/deuterium alongside a populated ships map.
 * Modern unbaked records satisfy `resMsu + shipMsu <= expectedMsu * 1.02` and are returned untouched.
 */
export function stripLegacyBakedShipCosts(
  rawMetal: number,
  rawCrystal: number,
  rawDeuterium: number,
  expectedMsu: number,
  shipsObj: Record<string, unknown> | undefined | null,
  canHaveLegacyBakedShips: boolean = true
): { metal: number; crystal: number; deuterium: number; stripped: boolean } {
  let metal = Number(rawMetal) || 0;
  let crystal = Number(rawCrystal) || 0;
  let deuterium = Number(rawDeuterium) || 0;
  const expected = Number(expectedMsu) || 0;

  if (!canHaveLegacyBakedShips || !shipsObj || typeof shipsObj !== 'object' || expected <= 0) {
    return { metal, crystal, deuterium, stripped: false };
  }

  let shipMetal = 0;
  let shipCrystal = 0;
  let shipDeut = 0;
  let shipMsu321 = 0;

  for (const [k, cnt] of Object.entries(shipsObj)) {
    const n = Number(cnt) || 0;
    if (n <= 0) continue;
    const normKey = k.toLowerCase().trim();
    const cost = SHIP_COST_BY_KEY[normKey];
    if (cost) {
      shipMetal += cost.metal * n;
      shipCrystal += cost.crystal * n;
      shipDeut += cost.deuterium * n;
      shipMsu321 += cost.msu * n;
    }
  }

  const resMsu321 = metal + crystal * 1.5 + deuterium * 3;
  if (
    shipMsu321 > 0 &&
    resMsu321 >= shipMsu321 - 1 &&
    resMsu321 + shipMsu321 > expected * 1.02 &&
    metal >= shipMetal &&
    crystal >= shipCrystal &&
    deuterium >= shipDeut
  ) {
    metal -= shipMetal;
    crystal -= shipCrystal;
    deuterium -= shipDeut;
    return { metal, crystal, deuterium, stripped: true };
  }

  return { metal, crystal, deuterium, stripped: false };
}

/**
 * Normalizes a localized ship or tooltip header label across scripts,
 * stripping diacritics, trailing colons/hyphens, and normalizing spacing.
 */
export function normalizeShipEntityLabel(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .replace(/[łŁ]/g, 'l')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[`´’‘ʼ]/g, "'")
    .replace(/[:\-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const CANONICAL_BY_LANG: Record<SupportedLanguage, Record<string, string>> = {} as Record<
  SupportedLanguage,
  Record<string, string>
>;
const CANONICAL_EXACT_ALL: Record<string, string> = {};
const NON_SHIP_TECH_LABELS = new Set<string>([
  'ships',
  'ship',
  'arrival time',
  'arrival',
  'fleet',
  'fleets',
  'navi',
  'schiffe',
  'vaisseaux',
  'flotte',
  'flotten',
  'naves',
  'nave',
  'statki',
  'schepen',
  'gemiler',
  'корабли',
  'πλοια',
  'random ships',
  'weapons technology',
  'shielding technology',
  'armour technology',
  'armor technology',
  'technology'
]);

SUPPORTED_LANGS.forEach((lang) => {
  CANONICAL_BY_LANG[lang] = {};
});

// Seed canonical names & technology-icon aliases
Object.entries(SHIP_NAME_TO_ID).forEach(([canonical]) => {
  CANONICAL_EXACT_ALL[normalizeShipEntityLabel(canonical)] = canonical;
});
Object.entries(ICON_ATTR_TO_SHIP).forEach(([attr, canonical]) => {
  CANONICAL_EXACT_ALL[attr.toLowerCase()] = canonical;
});

// Seed exact per-language names from OFFICIAL_GAME_ENTITIES (ships 202..219)
Object.entries(SHIP_NAME_TO_ID).forEach(([canonical, shipId]) => {
  const entity = OFFICIAL_GAME_ENTITIES[shipId];
  if (!entity) return;
  SUPPORTED_LANGS.forEach((lang) => {
    const localized = normalizeShipEntityLabel(entity[lang]);
    if (localized) {
      CANONICAL_BY_LANG[lang][localized] = canonical;
      if (!CANONICAL_EXACT_ALL[localized]) {
        CANONICAL_EXACT_ALL[localized] = canonical;
      }
    }
  });
});

// Seed exact combat technology names (109, 110, 111) so they are always treated as non-ship headers
[109, 110, 111].forEach((techId) => {
  const entity = OFFICIAL_GAME_ENTITIES[techId];
  if (!entity) return;
  SUPPORTED_LANGS.forEach((lang) => {
    const localized = normalizeShipEntityLabel(entity[lang]);
    if (localized) {
      NON_SHIP_TECH_LABELS.add(localized);
    }
  });
});

/** Builds an immutable ResolvedShipInfo record for a canonical ship name. */
export function getResolvedShipByCanonical(canonicalName: string): ResolvedShipInfo | null {
  const canonical = canonicalName.toLowerCase().trim();
  const shipId = SHIP_NAME_TO_ID[canonical];
  if (!shipId) return null;
  const cost = SHIP_COST_MAP[canonical] || { metal: 0, crystal: 0, deuterium: 0, msu: 0 };
  return {
    shipId,
    canonicalName: canonical,
    iconAttr: CANONICAL_SHIP_TO_ICON_ATTR[canonical] || 'interceptor',
    baseCargo: SHIP_ID_TO_BASE_CARGO[shipId] ?? 0,
    cost,
    msu: SHIP_MSU_MAP[canonical] ?? cost.msu
  };
}

/**
 * Detects the active OGame DOM language directly from the game page metadata or URL,
 * intentionally ignoring Nexus's own UI display-language preference.
 */
export function detectActivePageGameLanguage(): SupportedLanguage | null {
  try {
    if (typeof document !== 'undefined') {
      const rawMetaLang =
        document.querySelector('meta[name="ogame-language"]')?.getAttribute('content')?.trim().toLowerCase() || '';
      const mapped =
        rawMetaLang === 'us' || rawMetaLang === 'gb'
          ? 'en'
          : rawMetaLang === 'mx' || rawMetaLang === 'ar'
          ? 'es'
          : rawMetaLang;
      if ((SUPPORTED_LANGS as readonly string[]).includes(mapped)) {
        return mapped as SupportedLanguage;
      }

      const metaUni = document.querySelector('meta[name="ogame-universe"]')?.getAttribute('content');
      const fromMeta = detectLanguageFromServerLink(metaUni);
      if (fromMeta) return fromMeta;
    }

    if (typeof window !== 'undefined') {
      const fromHref = detectLanguageFromServerLink(window.location.href);
      if (fromHref) return fromHref;
    }
  } catch {
    // Fallback to null when running outside browser DOM
  }
  return null;
}

const LIVE_NON_SHIP_LOCA_KEYS = [
  'LOCA_ALL_SHIPS',
  'LOCA_ALL_FLEETS',
  'LOCA_ALL_ARRIVAL',
  'LOCA_ORION_ARRIVAL_TIME',
  'LOCA_ORION_FLEET',
  'LOCA_ORION_WORK_COL_FLEET',
  'LOCA_ORION_RANDOM_SHIPS',
  'LOCA_TECH_WEAPONSTECHNOLOGY_NAME',
  'LOCA_TECH_SHIELDINGTECHNOLOGY_NAME',
  'LOCA_TECH_ARMOURTECHNOLOGY_NAME',
  'LOCA_ALL_METAL',
  'LOCA_ALL_CRYSTAL',
  'LOCA_ALL_DEUTERIUM',
  'LOCA_ALL_LIFEFORM_ARTIFACTS',
  'LOCA_ORION_REWARD_TYPE_SPECIES_EXPERIENCE'
] as const;

function readLocaValue(key: string, overrideLoca?: Record<string, string> | null): string {
  if (overrideLoca && typeof overrideLoca[key] === 'string') {
    return overrideLoca[key];
  }
  return getOrionLoca(key);
}

/**
 * Checks whether a normalized row label is a non-ship header, arrival label,
 * tech label, or resource label in any language or OGame's live LOCA bridge.
 */
export function isNonShipTooltipLabel(
  cleanLabel: string,
  overrideLoca?: Record<string, string> | null
): boolean {
  if (!cleanLabel) return true;
  if (NON_SHIP_TECH_LABELS.has(cleanLabel) || cleanLabel.includes('technology')) {
    return true;
  }
  for (const key of LIVE_NON_SHIP_LOCA_KEYS) {
    const val = normalizeShipEntityLabel(readLocaValue(key, overrideLoca));
    if (val && cleanLabel === val) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves a canonical ship from a label using exact, non-reverse matching.
 * Checks the active game UI language first, then exact entity names across languages.
 */
export function resolveShipFromLabel(
  rawName: string | null | undefined,
  options?: Pick<ShipResolveOptions, 'activeLang' | 'orionLoca'>
): ResolvedShipInfo | null {
  const clean = normalizeShipEntityLabel(rawName);
  if (!clean || isNonShipTooltipLabel(clean, options?.orionLoca)) {
    return null;
  }

  const activeLang = options?.activeLang ?? detectActivePageGameLanguage();
  if (activeLang && CANONICAL_BY_LANG[activeLang]?.[clean]) {
    return getResolvedShipByCanonical(CANONICAL_BY_LANG[activeLang][clean]);
  }

  const exactCanonical = CANONICAL_EXACT_ALL[clean];
  if (exactCanonical) {
    return getResolvedShipByCanonical(exactCanonical);
  }

  return null;
}

/**
 * Extracts a ship match from a <technology-icon> element (checking attributes and class tokens),
 * or returns undefined when no <technology-icon> element exists, or null when a non-ship icon is present.
 */
export function resolveShipFromIconElement(el: Element): ResolvedShipInfo | null | undefined {
  const techIcon = el.querySelector('technology-icon');
  if (!techIcon) return undefined;

  for (const attrName of techIcon.getAttributeNames()) {
    const canonical = ICON_ATTR_TO_SHIP[attrName.toLowerCase()];
    if (canonical) {
      return getResolvedShipByCanonical(canonical);
    }
  }

  for (const cls of Array.from(techIcon.classList)) {
    const canonical = ICON_ATTR_TO_SHIP[cls.toLowerCase()];
    if (canonical) {
      return getResolvedShipByCanonical(canonical);
    }
  }

  // Non-ship <technology-icon> present (weapons/shielding/armour tech, defense, or randomShips)
  return null;
}

/**
 * Language-independent ship resolution from an OGame tooltip row or reward line element.
 * 1. Matches <technology-icon> attributes & class names first.
 * 2. Checks CSS class tokens on the row itself.
 * 3. In tooltips that already render <technology-icon> elements on ship/tech rows, skips iconless metadata rows.
 * 4. Falls back strictly to exact normalized label matching (never reverse-substring matching).
 */
export function resolveShipFromElement(
  el: Element,
  options?: ShipResolveOptions
): ResolvedShipInfo | null {
  // 1. Authoritative <technology-icon> check
  const iconResult = resolveShipFromIconElement(el);
  if (iconResult !== undefined) {
    return iconResult;
  }

  // 2. Class token check on the row itself (legacy / custom elements)
  for (const cls of Array.from(el.classList)) {
    const canonical = ICON_ATTR_TO_SHIP[cls.toLowerCase()];
    if (canonical) {
      return getResolvedShipByCanonical(canonical);
    }
  }

  // 3. Structural tooltip guard: if the parent .fleetTooltip uses <technology-icon> on its ship/tech rows,
  // any .fleetTooltipRow lacking <technology-icon> is a summary/metadata row (e.g. "Ships:", "Navi:", "Schiffe:").
  const container = options?.tooltipContainer ?? el.closest('.fleetTooltip');
  if (container && container.querySelector('technology-icon') !== null) {
    return null;
  }

  // 4. Exact localized text fallback
  const nameEl = el.querySelector('.fleetTooltipName, .rewardName, .name');
  const rawName = nameEl?.textContent || '';
  return resolveShipFromLabel(rawName, options);
}

/**
 * Language-independent resource type check for Orion .rewardLine elements.
 */
export function resolveRewardResourceType(
  line: Element,
  nameTextLower: string,
  overrideLoca?: Record<string, string> | null
): 'metal' | 'crystal' | 'deuterium' | null {
  const locaMetal = normalizeShipEntityLabel(readLocaValue('LOCA_ALL_METAL', overrideLoca));
  const locaCrystal = normalizeShipEntityLabel(readLocaValue('LOCA_ALL_CRYSTAL', overrideLoca));
  const locaDeut = normalizeShipEntityLabel(readLocaValue('LOCA_ALL_DEUTERIUM', overrideLoca));
  const cleanName = normalizeShipEntityLabel(nameTextLower);

  const isMetal =
    line.querySelector('.metal, [class*="metal"]') !== null ||
    nameTextLower.includes('metal') ||
    (!!locaMetal && cleanName.includes(locaMetal));
  if (isMetal) return 'metal';

  const isCrystal =
    line.querySelector('.crystal, [class*="crystal"]') !== null ||
    nameTextLower.includes('crystal') ||
    (!!locaCrystal && cleanName.includes(locaCrystal));
  if (isCrystal) return 'crystal';

  const isDeut =
    line.querySelector('.deuterium, [class*="deuterium"]') !== null ||
    nameTextLower.includes('deut') ||
    (!!locaDeut && cleanName.includes(locaDeut));
  if (isDeut) return 'deuterium';

  return null;
}
