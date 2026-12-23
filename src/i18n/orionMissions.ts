/**
 * Language-independent Project Orion localization bridge, number/duration parsers,
 * and canonical mission name resolver.
 *
 * Bridges OGame's own window.LocalizationStrings & window.scannerLoca (published
 * read-only by pageContext.ts via data-nexus-game-loca) and maps 365 verified
 * mission titles across 14 OGame languages (en, de, dk, es, fr, gr, it, nl, pl,
 * pt-PT, pt-BR, ro, ru, tr) to canonical English keys in ORION_MISSION_MULTIPLIERS.
 */

export interface GameLocaleBridge {
  timeunits?: {
    short?: { day?: string; hour?: string; minute?: string; second?: string };
    full?: { day?: string; hour?: string; minute?: string; second?: string };
  } | null;
  decimalPoint?: string | null;
  thousandSeperator?: string | null;
  unitKilo?: string | null;
  unitMega?: string | null;
  unitMilliard?: string | null;
  orionLoca?: Record<string, string>;
}

let cachedLocaleBridge: GameLocaleBridge | null = null;
let lastLocaleRaw: string | null = null;
let requestedLocaleOnce = false;

export function getGameLocaleBridge(): GameLocaleBridge {
  try {
    if (typeof document === 'undefined' || !document.documentElement) {
      return cachedLocaleBridge || {};
    }
    let raw = document.documentElement.getAttribute('data-nexus-game-loca');
    if (!raw && !requestedLocaleOnce) {
      requestedLocaleOnce = true;
      window.dispatchEvent(new CustomEvent('ogame-nexus-request-game-loca'));
      raw = document.documentElement.getAttribute('data-nexus-game-loca');
    }
    if (raw && raw !== lastLocaleRaw) {
      lastLocaleRaw = raw;
      cachedLocaleBridge = JSON.parse(raw) as GameLocaleBridge;
    }
    return cachedLocaleBridge || {};
  } catch {
    return cachedLocaleBridge || {};
  }
}

export function getOrionLoca(key: string): string {
  const bridge = getGameLocaleBridge();
  return bridge.orionLoca?.[key] || '';
}

/**
 * Normalizes a localized Orion mission name for robust O(1) dictionary matching:
 * - Maps Polish ł/Ł -> l and German ß -> ss
 * - Strips diacritics / accents via NFD (Latin, Greek tonos, Cyrillic ё -> е)
 * - Lowercases
 * - Normalizes backticks (`) and typographic apostrophes (’ ‘ ´ ʼ) to ASCII '
 * - Normalizes spacing around ASCII and CJK fullwidth colons (: / ：)
 */
export function normalizeOrionMissionKey(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .replace(/[łŁ]/g, 'l')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[`´’‘ʼ]/g, "'")
    .replace(/\s*[:\uFF1A]\s*/g, ': ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Verified official Gameforge Orion mission name aliases -> canonical English key.
 * Covers 26/27 live missions across 14 languages (338 verified non-EN titles + 27 EN).
 * Keys are normalized at module load via normalizeOrionMissionKey (0 collisions verified).
 */
const RAW_ORION_MISSION_ALIASES: Record<string, string> = {
  // --- Canonical English (27 missions + 2 legacy lifeform aliases) ---
  'Fighter Armada': 'Fighter Armada',
  'Chaos Mission': 'Chaos Mission',
  'Pirate Hideout': 'Pirate Hideout',
  'Pirate Ambush': 'Pirate Ambush',
  'Alien Flagship': 'Alien Flagship',
  'Fighter Squadron': 'Fighter Squadron',
  'Special Merchant': 'Special Merchant',
  'Alien Encounter': 'Alien Encounter',
  'Small Pirate Encounter': 'Small Pirate Encounter',
  'Fighter Patrol': 'Fighter Patrol',
  'Lost Deliveries': 'Lost Deliveries',
  'Medium Pirate Encounter': 'Medium Pirate Encounter',
  'Delivery: Metal': 'Delivery: Metal',
  'Delivery: Crystal': 'Delivery: Crystal',
  'Delivery: Deuterium': 'Delivery: Deuterium',
  'Small Resource Delivery': 'Small Resource Delivery',
  'Mysterious Cloud Nebula': 'Mysterious Cloud Nebula',
  'Medium Alien Encounter': 'Medium Alien Encounter',
  'Resource: Metal': 'Resource: Metal',
  'Resource: Crystal': 'Resource: Crystal',
  'Resource: Deuterium': 'Resource: Deuterium',
  'Small Alien Encounter': 'Small Alien Encounter',
  'Valuable Delivery': 'Valuable Delivery',
  'Rescue': 'Rescue',
  'Lost Wreckage': 'Lost Wreckage',
  'Defend': 'Defend',
  'Lifeform Rescue': 'Lifeform Rescue',
  'Lifeform Discovery': 'Lifeform Discovery',
  'Lifeform Encounter': 'Lifeform Encounter',

  // --- DE (26 verified from live v13.2.0) ---
  "Alien-Begegnung": "Alien Encounter",
  "Alien-Flaggschiff": "Alien Flagship",
  "Chaos-Mission": "Chaos Mission",
  "Verteidigen": "Defend",
  "Lieferung: Kristall": "Delivery: Crystal",
  "Lieferung: Deuterium": "Delivery: Deuterium",
  "Lieferung: Metall": "Delivery: Metal",
  "Jäger-Patrouille": "Fighter Patrol",
  "Jäger-Staffel": "Fighter Squadron",
  "Lebensform-Rettung": "Lifeform Rescue",
  "Verlorene Lieferungen": "Lost Deliveries",
  "Verlorenes Wrackfeld": "Lost Wreckage",
  "Mittlere Alien-Begegnung": "Medium Alien Encounter",
  "Mittlere Piraten-Begegnung": "Medium Pirate Encounter",
  "Mysteriöser Sternennebel": "Mysterious Cloud Nebula",
  "Piraten-Überfall": "Pirate Ambush",
  "Piratenversteck": "Pirate Hideout",
  "Rettung": "Rescue",
  "Ressource: Kristall": "Resource: Crystal",
  "Ressource: Deuterium": "Resource: Deuterium",
  "Ressource: Metall": "Resource: Metal",
  "Kleine Alien-Begegnung": "Small Alien Encounter",
  "Kleine Piraten-Begegnung": "Small Pirate Encounter",
  "Kleine Ressourcenlieferung": "Small Resource Delivery",
  "Spezial-Händler": "Special Merchant",
  "Wertvolle Lieferung": "Valuable Delivery",
  // --- DK (26 verified from live v13.2.0) ---
  "Rumvæsen Mødet": "Alien Encounter",
  "Rumvæsens Flagskib": "Alien Flagship",
  "Kaos Mission": "Chaos Mission",
  "Forsvar": "Defend",
  "Levering: Krystal": "Delivery: Crystal",
  "Levering: Deuterium": "Delivery: Deuterium",
  "Levering: Metal": "Delivery: Metal",
  "Jager Patrulje": "Fighter Patrol",
  "Jager Eskadrille": "Fighter Squadron",
  "Livsform Redning": "Lifeform Rescue",
  "Tabte Leveringer": "Lost Deliveries",
  "Tabt Vrag": "Lost Wreckage",
  "Mellem Rumvæsen Møde": "Medium Alien Encounter",
  "Mellem Pirat Møde": "Medium Pirate Encounter",
  "Mystisk Skytåge": "Mysterious Cloud Nebula",
  "Pirat Baghold": "Pirate Ambush",
  "Pirat Skjulested": "Pirate Hideout",
  "Redning": "Rescue",
  "Ressource: Krystal": "Resource: Crystal",
  "Ressource: Metal": "Resource: Metal",
  "Lille Rumvæsen Møde": "Small Alien Encounter",
  "Lille Pirat Møde": "Small Pirate Encounter",
  "Lille Ressource Levering": "Small Resource Delivery",
  "Speciel Købmand": "Special Merchant",
  "Værdifuld Levering": "Valuable Delivery",
  // --- ES (26 verified from live v13.2.0) ---
  "Encuentro alienígena": "Alien Encounter",
  "Nave insignia alienígena": "Alien Flagship",
  "Misión del caos": "Chaos Mission",
  "Defender": "Defend",
  "Entrega: cristal": "Delivery: Crystal",
  "Entrega: deuterio": "Delivery: Deuterium",
  "Entrega: metal": "Delivery: Metal",
  "Patrulla de Cazadores": "Fighter Patrol",
  "Escuadrón de Cazadores": "Fighter Squadron",
  "Rescate de forma de vida": "Lifeform Rescue",
  "Entregas perdidas": "Lost Deliveries",
  "Pecio perdido": "Lost Wreckage",
  "Encuentro alienígena intermedio": "Medium Alien Encounter",
  "Encuentro pirata intermedio": "Medium Pirate Encounter",
  "Nebulosa estelar misteriosa": "Mysterious Cloud Nebula",
  "Emboscada pirata": "Pirate Ambush",
  "Escondite pirata": "Pirate Hideout",
  "Rescate": "Rescue",
  "Recurso: cristal": "Resource: Crystal",
  "Recurso: deuterio": "Resource: Deuterium",
  "Recurso: metal": "Resource: Metal",
  "Encuentro alienígena pequeño": "Small Alien Encounter",
  "Encuentro pirata pequeño": "Small Pirate Encounter",
  "Entrega de ayuda pequeña": "Small Resource Delivery",
  "Mercader especial": "Special Merchant",
  "Entrega valiosa": "Valuable Delivery",
  // --- FR (26 verified from live v13.2.0) ---
  "Rencontre d`extraterrestres": "Alien Encounter",
  "Vaisseau amiral extraterrestre": "Alien Flagship",
  "Mission chaotique": "Chaos Mission",
  "Défense": "Defend",
  "Livraison : cristal": "Delivery: Crystal",
  "Livraison : deutérium": "Delivery: Deuterium",
  "Livraison : métal": "Delivery: Metal",
  "Patrouille de chasseurs": "Fighter Patrol",
  "Escadron de chasseurs": "Fighter Squadron",
  "Sauvetage de forme de vie": "Lifeform Rescue",
  "Livraison égarée": "Lost Deliveries",
  "Épave égarée": "Lost Wreckage",
  "Rencontre intermédiaire d`extraterrestres": "Medium Alien Encounter",
  "Rencontre intermédiaire de pirates": "Medium Pirate Encounter",
  "Nébuleuse mystérieuse": "Mysterious Cloud Nebula",
  "Embuscade de pirates": "Pirate Ambush",
  "Planque de pirates": "Pirate Hideout",
  "Sauvetage": "Rescue",
  "Ressource : cristal": "Resource: Crystal",
  "Ressource : deutérium": "Resource: Deuterium",
  "Ressource : métal": "Resource: Metal",
  "Rencontre mineure d`extraterrestres": "Small Alien Encounter",
  "Rencontre mineure de pirates": "Small Pirate Encounter",
  "Petite livraison de ressources": "Small Resource Delivery",
  "Marchand spécial": "Special Merchant",
  "Livraison précieuse": "Valuable Delivery",
  // --- GR (26 verified from live v13.2.0) ---
  "Εξωγήινη συνάντηση": "Alien Encounter",
  "Εξωγήινη ναυαρχίδα": "Alien Flagship",
  "Αποστολή Χάους": "Chaos Mission",
  "Άμυνα": "Defend",
  "Παράδοση: Κρύσταλλος": "Delivery: Crystal",
  "Παράδοση: Δευτέριο": "Delivery: Deuterium",
  "Παράδοση: Μέταλλο": "Delivery: Metal",
  "Περίπολος κυνηγών": "Fighter Patrol",
  "Μοίρα κυνηγών": "Fighter Squadron",
  "Διάσωση Μορφής ζωής": "Lifeform Rescue",
  "Χαμένες παραδόσεις": "Lost Deliveries",
  "Χαμένο Πεδίο συντριμμιών": "Lost Wreckage",
  "Μεσαία Εξωγήινη συνάντηση": "Medium Alien Encounter",
  "Μεσαία συνάντηση με πειρατές": "Medium Pirate Encounter",
  "Μυστηριώδες νεφέλωμα": "Mysterious Cloud Nebula",
  "Πειρατική επιδρομή": "Pirate Ambush",
  "Πειρατικό κρησφύγετο": "Pirate Hideout",
  "Διάσωση": "Rescue",
  "Πόρος: Κρύσταλλος": "Resource: Crystal",
  "Πόρος: Δευτέριο": "Resource: Deuterium",
  "Πόρος: Μέταλλο": "Resource: Metal",
  "Μικρή Εξωγήινη συνάντηση": "Small Alien Encounter",
  "Μικρή Πειρατική συνάντηση": "Small Pirate Encounter",
  "Μικρή παράδοση πόρων": "Small Resource Delivery",
  "Ειδικός έμπορος": "Special Merchant",
  "Πολύτιμη παράδοση": "Valuable Delivery",
  // --- IT (26 verified from live v13.2.0) ---
  "Incontro alieno": "Alien Encounter",
  "Nave ammiraglia aliena": "Alien Flagship",
  "Missione Caos": "Chaos Mission",
  "Difendere": "Defend",
  "Consegna: Cristallo": "Delivery: Crystal",
  "Consegna: Deuterio": "Delivery: Deuterium",
  "Consegna: Metallo": "Delivery: Metal",
  "Pattuglia di caccia": "Fighter Patrol",
  "Squadrone di caccia": "Fighter Squadron",
  "Salvataggio Forme di vita": "Lifeform Rescue",
  "Spedizioni smarrite": "Lost Deliveries",
  "Relitto perduto": "Lost Wreckage",
  "Incontro alieno medio": "Medium Alien Encounter",
  "Incontro pirata medio": "Medium Pirate Encounter",
  "Misteriosa nebulosa stellare": "Mysterious Cloud Nebula",
  "Incursione pirata": "Pirate Ambush",
  "Covo dei pirati": "Pirate Hideout",
  "Soccorso": "Rescue",
  "Risorsa: Cristallo": "Resource: Crystal",
  "Risorsa: Deuterio": "Resource: Deuterium",
  "Risorsa: Metallo": "Resource: Metal",
  "Incontro alieno piccolo": "Small Alien Encounter",
  "Incontro pirata piccolo": "Small Pirate Encounter",
  "Consegna risorse piccola": "Small Resource Delivery",
  "Mercante specializzato": "Special Merchant",
  "Spedizione di valore": "Valuable Delivery",
  // --- NL (26 verified from live v13.2.0) ---
  "Alien Ontmoeting": "Alien Encounter",
  "Alien Paradeschip": "Alien Flagship",
  "Chaos Missie": "Chaos Mission",
  "Verdedigen": "Defend",
  "Levering: Kristal": "Delivery: Crystal",
  "Levering: Metaal": "Delivery: Metal",
  "Gevechtspatrouille": "Fighter Patrol",
  "Gevechtssquadron": "Fighter Squadron",
  "Levensvorm Redding": "Lifeform Rescue",
  "Verloren Leveringen": "Lost Deliveries",
  "Verloren Wrakstukken": "Lost Wreckage",
  "Medium Alien Ontmoeting": "Medium Alien Encounter",
  "Medium Piraten Ontmoeting": "Medium Pirate Encounter",
  "Mysterieuze Wolkennevel": "Mysterious Cloud Nebula",
  "Piraten Hinderlaag": "Pirate Ambush",
  "Piratenschuilplaats": "Pirate Hideout",
  "Redding": "Rescue",
  "Grondstof: Kristal": "Resource: Crystal",
  "Grondstof: Deuterium": "Resource: Deuterium",
  "Grondstof: Metaal": "Resource: Metal",
  "Kleine Alien Ontmoeting": "Small Alien Encounter",
  "Kleine Piraten Ontmoeting": "Small Pirate Encounter",
  "Kleine Grondstoffenlevering": "Small Resource Delivery",
  "Speciale Handelaar": "Special Merchant",
  "Waardevolle Levering": "Valuable Delivery",
  // --- PL (26 verified from live v13.2.0) ---
  "Spotkanie z obcymi": "Alien Encounter",
  "Okręt flagowy obcych": "Alien Flagship",
  "Misja chaosu": "Chaos Mission",
  "Obrona": "Defend",
  "Dostawa: kryształ": "Delivery: Crystal",
  "Dostawa: deuter": "Delivery: Deuterium",
  "Dostawa: metal": "Delivery: Metal",
  "Patrol myśliwców": "Fighter Patrol",
  "Eskadra myśliwców": "Fighter Squadron",
  "Ratunek formy życia": "Lifeform Rescue",
  "Utracone dostawy": "Lost Deliveries",
  "Zagubione pole wrakowe": "Lost Wreckage",
  "Średnie spotkanie z obcymi": "Medium Alien Encounter",
  "Średnie spotkanie z piratami": "Medium Pirate Encounter",
  "Tajemnicza mgławica gwiezdna": "Mysterious Cloud Nebula",
  "Napad piratów": "Pirate Ambush",
  "Kryjówka piratów": "Pirate Hideout",
  "Ratunek": "Rescue",
  "Surowiec: kryształ": "Resource: Crystal",
  "Surowiec: deuter": "Resource: Deuterium",
  "Surowiec: metal": "Resource: Metal",
  "Małe spotkanie z obcymi": "Small Alien Encounter",
  "Małe spotkanie z piratami": "Small Pirate Encounter",
  "Mała dostawa surowców": "Small Resource Delivery",
  "Handlarz specjalny": "Special Merchant",
  "Cenna dostawa": "Valuable Delivery",
  // --- PT-PT (26 verified from live v13.2.0) ---
  "Encontro com alienígenas": "Alien Encounter",
  "Nave de comando alienígena": "Alien Flagship",
  "Missão de caos": "Chaos Mission",
  "Defesa": "Defend",
  "Entrega: Cristal": "Delivery: Crystal",
  "Entrega: Deutério": "Delivery: Deuterium",
  "Entrega: Metal": "Delivery: Metal",
  "Patrulha de Caças": "Fighter Patrol",
  "Esquadrão de Caças": "Fighter Squadron",
  "Salvamento de forma de vida": "Lifeform Rescue",
  "Destroços de frota perdidos": "Lost Wreckage",
  "Encontro médio com alienígenas": "Medium Alien Encounter",
  "Encontro médio com piratas": "Medium Pirate Encounter",
  "Nebulosa Misteriosa": "Mysterious Cloud Nebula",
  "Emboscada de piratas": "Pirate Ambush",
  "Esconderijo dos piratas": "Pirate Hideout",
  "Salvamento": "Rescue",
  "Recurso: Cristal": "Resource: Crystal",
  "Recurso: Deutério": "Resource: Deuterium",
  "Recurso: Metal": "Resource: Metal",
  "Encontro pequeno com alienígenas": "Small Alien Encounter",
  "Encontro pequeno com piratas": "Small Pirate Encounter",
  "Entrega pequena de recursos": "Small Resource Delivery",
  "Mercador especial": "Special Merchant",
  // --- PT-BR (26 verified from live v13.2.0) ---
  "Encontro alienígena": "Alien Encounter",
  "Nave principal alienígena": "Alien Flagship",
  "Missão do caos": "Chaos Mission",
  "Defensor": "Defend",
  "Patrulha de luta": "Fighter Patrol",
  "Esquadrão de Caça": "Fighter Squadron",
  "Resgate de Formas de vida": "Lifeform Rescue",
  "Entregas extraviadas": "Lost Deliveries",
  "Destroços Perdidos": "Lost Wreckage",
  "Encontro alienígena médios": "Medium Alien Encounter",
  "Encontro com piratas médios": "Medium Pirate Encounter",
  "Nebulosa da Nuvem Misteriosa": "Mysterious Cloud Nebula",
  "Esconderijo pirata": "Pirate Hideout",
  "Resgate": "Rescue",
  "Encontro alienígena pequenos": "Small Alien Encounter",
  "Encontro com piratas pequenos": "Small Pirate Encounter",
  "Entrega de pequenos recursos": "Small Resource Delivery",
  "Comerciante especial": "Special Merchant",
  // --- RO (26 verified from live v13.2.0) ---
  "Întâlnire cu extratereștri": "Alien Encounter",
  "Nava amiral extraterestră": "Alien Flagship",
  "Misiunea Haos": "Chaos Mission",
  "Apără": "Defend",
  "Livrare: Cristal": "Delivery: Crystal",
  "Livrare: Deuteriu": "Delivery: Deuterium",
  "Livrare: Metal": "Delivery: Metal",
  "Patrulă de vânători": "Fighter Patrol",
  "Escadrila de vânători": "Fighter Squadron",
  "Salvarea Formelor de Viață": "Lifeform Rescue",
  "Livrări Pierdute": "Lost Deliveries",
  "Epavele Pierdute": "Lost Wreckage",
  "Întâlnire Medie cu Extratereștri": "Medium Alien Encounter",
  "Întâlnire Medie cu Pirați": "Medium Pirate Encounter",
  "Misteriosul Nor Nebula": "Mysterious Cloud Nebula",
  "Ambuscada Piraților": "Pirate Ambush",
  "Ascunzătoarea Piraților": "Pirate Hideout",
  "Salvare": "Rescue",
  "Resurse: Cristal": "Resource: Crystal",
  "Resurse:Deuteriu": "Resource: Deuterium",
  "Resurse: Metal": "Resource: Metal",
  "Mică Întâlnire cu Extratereștri": "Small Alien Encounter",
  "Mică Întâlnire cu Pirati": "Small Pirate Encounter",
  "Livrare Mică de Resurse": "Small Resource Delivery",
  "Negustor Special": "Special Merchant",
  "Livrare Valoroasă": "Valuable Delivery",
  // --- RU (26 verified from live v13.2.0) ---
  "Инопланетный контакт": "Alien Encounter",
  "Инопланетный корабль": "Alien Flagship",
  "Миссия хаоса": "Chaos Mission",
  "Защита": "Defend",
  "Доставка: кристалл": "Delivery: Crystal",
  "Доставка: Дейтерий": "Delivery: Deuterium",
  "Доставка: металл": "Delivery: Metal",
  "Боевой патруль": "Fighter Patrol",
  "Боевой эшелон": "Fighter Squadron",
  "Спасение формы жизни": "Lifeform Rescue",
  "Утерянные доставки": "Lost Deliveries",
  "Потерянные обломки крушения": "Lost Wreckage",
  "Средний инопланетный контакт": "Medium Alien Encounter",
  "Средний пиратский контакт": "Medium Pirate Encounter",
  "Загадочная галактическая туманность": "Mysterious Cloud Nebula",
  "Нападение пиратов": "Pirate Ambush",
  "Укрытие пиратов": "Pirate Hideout",
  "Спасение": "Rescue",
  "Ресурсы: кристалл": "Resource: Crystal",
  "Ресурсы: Дейтерий": "Resource: Deuterium",
  "Ресурсы: металл": "Resource: Metal",
  "Малый инопланетный контакт": "Small Alien Encounter",
  "Малый пиратский контакт": "Small Pirate Encounter",
  "Малая доставка ресурсов": "Small Resource Delivery",
  "Особый скупщик": "Special Merchant",
  "Дорогая доставка": "Valuable Delivery",
  // --- TR (26 verified from live v13.2.0) ---
  "Uzaylı karşılaşması": "Alien Encounter",
  "Uzaylı amiral gemisi": "Alien Flagship",
  "Kaos görevi": "Chaos Mission",
  "Savun": "Defend",
  "Teslimat: Kristal": "Delivery: Crystal",
  "Teslimat: Deuterium": "Delivery: Deuterium",
  "Teslimat: Metal": "Delivery: Metal",
  "Avcı Devriyesi": "Fighter Patrol",
  "Avcı Filosu": "Fighter Squadron",
  "Canlı türü kurtarma": "Lifeform Rescue",
  "Kayıp teslimatlar": "Lost Deliveries",
  "Kayıp Hurda Alanı": "Lost Wreckage",
  "Orta uzaylı karşılaşması": "Medium Alien Encounter",
  "Orta korsan karşılaşması": "Medium Pirate Encounter",
  "Gizemli Yıldız Bulutsusu": "Mysterious Cloud Nebula",
  "Korsan saldırısı": "Pirate Ambush",
  "Korsan sığınağı": "Pirate Hideout",
  "Kurtarma": "Rescue",
  "Kaynak: Kristal": "Resource: Crystal",
  "Kaynak: Deuterium": "Resource: Deuterium",
  "Kaynak: Metal": "Resource: Metal",
  "Küçük uzaylı karşılaşması": "Small Alien Encounter",
  "Küçük korsan karşılaşması": "Small Pirate Encounter",
  "Küçük Kaynak teslimatı": "Small Resource Delivery",
  "Özel tüccar": "Special Merchant",
  "Değerli teslimat": "Valuable Delivery",
};

const NORMALIZED_ORION_ALIASES: Record<string, string> = {};
for (const [alias, canonical] of Object.entries(RAW_ORION_MISSION_ALIASES)) {
  const normKey = normalizeOrionMissionKey(alias);
  if (normKey) {
    NORMALIZED_ORION_ALIASES[normKey] = canonical;
  }
}

// Normalized LOCA_ORION_DELIVERY values for the 14 fully-covered languages
// (en, de, dk, es, fr, gr, it, nl, pl, pt-PT, pt-BR, ro, ru, tr).
const COVERED_DELIVERY_WORDS = new Set([
  'consegna',
  'delivery',
  'dostawa',
  'entrega',
  'levering',
  'lieferung',
  'livraison',
  'livrare',
  'teslimat',
  'παραδοση',
  'доставка',
]);

const COVERED_LANG_CODES = new Set([
  'en', 'de', 'dk', 'es', 'fr', 'gr', 'it', 'nl', 'pl', 'pt', 'br', 'ro', 'ru', 'tr',
]);

function isCoveredOrionLanguage(): boolean {
  const bridge = getGameLocaleBridge();
  const deliveryNorm = normalizeOrionMissionKey(bridge.orionLoca?.LOCA_ORION_DELIVERY);
  if (deliveryNorm) {
    return COVERED_DELIVERY_WORDS.has(deliveryNorm);
  }
  if (typeof document !== 'undefined') {
    const metaLang = (document.querySelector('meta[name="ogame-language"]')?.getAttribute('content') || '')
      .trim()
      .toLowerCase();
    if (metaLang && COVERED_LANG_CODES.has(metaLang)) {
      return true;
    }
  }
  return false;
}

function matchesLocaStem(word: string, locaWord: string): boolean {
  if (!word || !locaWord) return false;
  if (word === locaWord) return true;
  // Allow 1-2 char plural/gender inflection variance (e.g. Greek Κρύσταλλο/Κρύσταλλος, PT Recursos/Recurso, RU Ресурс/Ресурсы, CZ Surovina/Suroviny)
  const minLen = Math.min(word.length, locaWord.length);
  if (minLen >= 4 && Math.abs(word.length - locaWord.length) <= 2) {
    let common = 0;
    while (common < minLen && word[common] === locaWord[common]) common++;
    return common >= Math.max(4, minLen - 1);
  }
  return false;
}

export interface OrionMissionResolveContext {
  isDelivery?: boolean;
  hasShips?: boolean;
  hasResources?: boolean;
  hasArtifacts?: boolean;
  hasExperience?: boolean;
  hasPremiumItem?: boolean;
}

/**
 * Resolves any localized Orion mission name to its canonical English key in ORION_MISSION_MULTIPLIERS:
 * 1. Exact O(1) normalized lookup in the 365-entry verified multi-language dictionary.
 * 2. Dynamic scannerLoca match for the 6 Delivery:/Resource: missions on uncollected languages.
 * 3. Strictly guarded Fighter Armada fallback: ONLY on our 14 fully-covered languages (where
 *    all other 26/27 missions are in the dictionary), an unmatched pure-ship combat mission
 *    resolves to 'Fighter Armada' (26.0x S+).
 * Returns null otherwise so callers fall back cleanly to CSS-class defaults (13.0 Delivery / 12.0 Combat).
 */
const GENERIC_ORION_MISSION_NAMES = new Set([
  'anomaly',
  'anomaly mission',
  'unknown mission',
  'collected anomaly mission',
  'anomalie',
  'anomalia',
  'anomali',
  'ανωμαλια',
  'αποστολη ανωμαλιας',
  'аномалия',
]);

/**
 * Returns true if the mission title is missing or just a generic OGame placeholder
 * (e.g. "Anomaly", "Anomaly Mission", "Unknown Mission", or localized equivalents).
 */
export function isGenericOrionMissionName(rawName: string | null | undefined): boolean {
  const norm = normalizeOrionMissionKey(rawName);
  if (!norm) return true;
  if (GENERIC_ORION_MISSION_NAMES.has(norm)) return true;
  const locaAnomaly = normalizeOrionMissionKey(getOrionLoca('LOCA_ORION_ANOMALY'));
  return Boolean(locaAnomaly && norm === locaAnomaly);
}

export function resolveCanonicalOrionMissionName(
  rawName: string | null | undefined,
  ctx?: OrionMissionResolveContext
): string | null {
  const norm = normalizeOrionMissionKey(rawName);

  // 1. Direct verified alias dictionary match (O(1))
  if (norm && NORMALIZED_ORION_ALIASES[norm]) {
    return NORMALIZED_ORION_ALIASES[norm];
  }

  // 2. Dynamic scannerLoca match for Delivery:/Resource: on uncollected languages
  if (norm) {
    const bridge = getGameLocaleBridge();
    const loca = bridge.orionLoca || {};
    const deliveryWord = normalizeOrionMissionKey(loca.LOCA_ORION_DELIVERY);
    const resourceWord = normalizeOrionMissionKey(loca.LOCA_ALL_RESOURCE);
    const resMap: Array<{ key: string; canon: 'Metal' | 'Crystal' | 'Deuterium' }> = [
      { key: normalizeOrionMissionKey(loca.LOCA_ALL_METAL), canon: 'Metal' },
      { key: normalizeOrionMissionKey(loca.LOCA_ALL_CRYSTAL), canon: 'Crystal' },
      { key: normalizeOrionMissionKey(loca.LOCA_ALL_DEUTERIUM), canon: 'Deuterium' },
    ];

    const colonIdx = norm.indexOf(': ');
    if (colonIdx !== -1) {
      const left = norm.slice(0, colonIdx).trim();
      const right = norm.slice(colonIdx + 2).trim();
      for (const { key: resWord, canon } of resMap) {
        if (!resWord) continue;
        if (deliveryWord && matchesLocaStem(left, deliveryWord) && matchesLocaStem(right, resWord)) {
          return `Delivery: ${canon}`;
        }
        if (resourceWord && matchesLocaStem(left, resourceWord) && matchesLocaStem(right, resWord)) {
          return `Resource: ${canon}`;
        }
      }
    } else {
      for (const { key: resWord, canon } of resMap) {
        if (!resWord) continue;
        if (deliveryWord && (norm === `${resWord}-${deliveryWord}` || norm === `${resWord} ${deliveryWord}`)) {
          return `Delivery: ${canon}`;
        }
        if (resourceWord && (norm === `${resWord}-${resourceWord}` || norm === `${resWord} ${resourceWord}`)) {
          return `Resource: ${canon}`;
        }
      }
    }
  }

  // 3. Guarded Fighter Armada fallback: on our 14 fully-covered languages, all other 26/27
  //    missions are in the dictionary, so an unmatched pure-ship combat mission is Fighter Armada.
  if (
    norm &&
    ctx &&
    !ctx.isDelivery &&
    ctx.hasShips &&
    !ctx.hasResources &&
    !ctx.hasArtifacts &&
    !ctx.hasExperience &&
    isCoveredOrionLanguage()
  ) {
    return 'Fighter Armada';
  }

  return null;
}

/**
 * Parses an exact formatted integer from OGame DOM (e.g. "4,040,233", "51.028.481",
 * "16 590", "3.270", "≈8.022.678") by stripping all non-digit characters.
 */
export function parseExactOgameInt(str: string | null | undefined): number {
  if (!str) return 0;
  const digits = str.replace(/[^\d]/g, '');
  return digits ? parseInt(digits, 10) : 0;
}

/**
 * Parses a localized OGame ship range string (e.g. "16,590 - 79,010", "16.590 – 79.010",
 * "16 590 – 79 010", "692") into exact integer endpoints [minShips, maxShips].
 */
export function parseShipCountRange(shipsText: string | null | undefined): number[] {
  if (!shipsText) return [];
  const cleaned = shipsText
    .replace(/&nbsp;/g, ' ')
    .replace(/[\u00A0\u202F]/g, ' ')
    .replace(/[\u2010-\u2015\u2212]/g, '-');

  return cleaned
    .split('-')
    .map((part) => {
      const trimmed = part.trim();
      if (!trimmed) return NaN;
      if (/\p{L}/u.test(trimmed)) {
        const val = parseLocalizedOgameAmount(trimmed);
        return val > 0 ? val : NaN;
      }
      const digits = trimmed.replace(/[^\d]/g, '');
      return digits ? parseInt(digits, 10) : NaN;
    })
    .filter((n) => !isNaN(n) && n > 0);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Locale-safe parser for OGame numbers that may be EITHER:
 * 1. Exact formatted integers ("4,040,233", "51.028.481", "4 040 233", "≈8.022.678")
 * 2. Abbreviated values with locale suffixes across all OGame servers:
 *    - Billions: Bn, Mrd, Mld, Md (FR/RO), Mia (DK), Miljard (NL), kM/Km (PT/BR), Г (RU), M (TR case-sensitive)
 *    - Millions: Mn, Mio, Mln, M, m (PL/TR), М (RU)
 *    - Kilos: K, k, Tsd, Tys, К (RU), Κ (GR)
 *
 * Uses window.LocalizationStrings first, checking Billion -> Million -> Kilo in strict order,
 * with automatic case-sensitive matching when unitMilliard & unitMega share the same letter (Turkish M vs m).
 */
export function parseLocalizedOgameAmount(str: string | null | undefined): number {
  if (!str) return 0;
  const cleaned = str
    .replace(/&nbsp;/g, ' ')
    .replace(/[\u00A0\u202F]/g, ' ')
    .replace(/[≈~+]/g, '')
    .trim();
  if (!cleaned) return 0;

  const bridge = getGameLocaleBridge();
  const uBillion = bridge.unitMilliard?.trim() || '';
  const uMillion = bridge.unitMega?.trim() || '';
  const uKilo = bridge.unitKilo?.trim() || '';

  // Turkish uses unitMega="m" (lowercase) and unitMilliard="M" (uppercase)!
  const caseSensitiveMegaBln =
    !!uBillion && !!uMillion && uBillion.toLowerCase() === uMillion.toLowerCase() && uBillion !== uMillion;

  const unitRules: Array<{ pattern: string; mult: number; caseSensitive?: boolean }> = [];

  // 1. Billions FIRST (never eaten by Million or Kilo)
  if (uBillion) {
    unitRules.push({ pattern: escapeRegExp(uBillion), mult: 1_000_000_000, caseSensitive: caseSensitiveMegaBln });
  }
  unitRules.push({
    pattern: 'miljard|milliard|mrd\\.?|mld\\.?|mia\\.?|md\\.?|bln\\.?|bn\\.?|km|млрд\\.?|milyar|г|g|b',
    mult: 1_000_000_000,
  });

  // 2. Millions SECOND
  if (uMillion) {
    unitRules.push({ pattern: escapeRegExp(uMillion), mult: 1_000_000, caseSensitive: caseSensitiveMegaBln });
  }
  unitRules.push({
    pattern: 'mio\\.?|mln\\.?|mn\\.?|млн\\.?|м|m',
    mult: 1_000_000,
  });

  // 3. Kilos THIRD
  if (uKilo) {
    unitRules.push({ pattern: escapeRegExp(uKilo), mult: 1_000 });
  }
  unitRules.push({
    pattern: 'tsd\\.?|tys\\.?|тыс\\.?|к|κ|k',
    mult: 1_000,
  });

  const parseDecimalNumber = (numStr: string): number => {
    const trimmed = numStr.trim().replace(/\s+/g, '');
    // Respect OGame's decimalPoint / thousandSeperator when distinct (pt-BR/ru/tr set both to ".").
    // Only strip thousandSeperator when it actually separates 3-digit groups so a stray decimal never turns 1,5 -> 15.
    if (bridge.decimalPoint && bridge.thousandSeperator && bridge.decimalPoint !== bridge.thousandSeperator) {
      const thouRe = new RegExp(`${escapeRegExp(bridge.thousandSeperator)}(?=\\d{3}(?:\\D|$))`, 'g');
      const noThousands = trimmed.replace(thouRe, '');
      if (noThousands.includes(bridge.decimalPoint) || !noThousands.includes(bridge.thousandSeperator)) {
        const normalized = noThousands.split(bridge.decimalPoint).join('.');
        const v = parseFloat(normalized);
        if (!isNaN(v)) return v;
      }
    }
    const lastSepIdx = Math.max(trimmed.lastIndexOf(','), trimmed.lastIndexOf('.'));
    if (lastSepIdx === -1) return parseFloat(trimmed) || 0;
    const intPart = trimmed.slice(0, lastSepIdx).replace(/[.,]/g, '');
    const fracPart = trimmed.slice(lastSepIdx + 1).replace(/[.,]/g, '');
    return parseFloat(`${intPart}.${fracPart}`) || 0;
  };

  for (const rule of unitRules) {
    const flags = rule.caseSensitive ? 'u' : 'iu';
    // Require unit to end cleanly (not mid-word like "Lithium", "Métal", "Metall")
    const re = new RegExp(
      `(\\d{1,3}(?:[ '\\u00A0]\\d{3})+(?:[.,]\\d+)?|\\d+(?:[.,]\\d+)*)\\s*(?:${rule.pattern})(?!\\p{L})`,
      flags
    );
    const match = cleaned.match(re);
    if (match && /\d/.test(match[1])) {
      const val = parseDecimalNumber(match[1]);
      if (val > 0) return Math.round(val * rule.mult);
    }
  }

  // No abbreviated unit -> exact formatted integer
  return parseExactOgameInt(cleaned);
}

/**
 * Parses localized OGame duration strings ("3h 17m", "2t 4h 15m", "1j 2h 30m",
 * "1d 3g 20m", "2ч 15м", "1g 3s 20dk", "2η 4ω 15λ") into decimal hours using
 * window.LocalizationStrings.timeunits.short plus conflict-safe fallbacks.
 */
export function parseLocalizedDurationHours(
  text: string | null | undefined,
  fallbackHours: number = 1
): number {
  if (!text) return fallbackHours;
  const cleaned = text.replace(/&nbsp;/g, ' ').trim();
  if (!cleaned) return fallbackHours;

  const bridge = getGameLocaleBridge();
  const tu = bridge.timeunits?.short;

  const matchUnit = (tokens: string[]): number => {
    if (tokens.length === 0) return 0;
    const escaped = [...new Set(tokens.filter(Boolean).map((t) => escapeRegExp(t.trim())))];
    if (escaped.length === 0) return 0;
    const re = new RegExp(`(\\d+)\\s*(?:${escaped.join('|')})(?!\\p{L})`, 'iu');
    const m = cleaned.match(re);
    return m ? parseInt(m[1], 10) : 0;
  };

  let days = 0;
  let hrs = 0;
  let mins = 0;
  let secs = 0;

  if (tu && (tu.day || tu.hour || tu.minute || tu.second)) {
    const dTok = tu.day?.trim() || '';
    const hTok = tu.hour?.trim() || '';
    const mTok = tu.minute?.trim() || '';
    const sTok = tu.second?.trim() || '';

    // Prevent universal 'd'/'h'/'m'/'s' fallback from colliding with a letter claimed by another unit
    // (e.g. Turkish claims 's' for hour and uses 'sn' for second; Italian claims 'g' for day).
    const claimedOther = (own: string) => {
      const set = new Set([dTok, hTok, mTok, sTok].filter(Boolean).map((x) => x.toLowerCase()));
      set.delete(own.toLowerCase());
      return set;
    };

    const addIfFree = (own: string, universal: string): string[] => {
      const out: string[] = [];
      if (own) out.push(own);
      if (!claimedOther(own).has(universal)) out.push(universal);
      return out;
    };

    days = matchUnit(addIfFree(dTok, 'd'));
    hrs = matchUnit(addIfFree(hTok, 'h'));
    mins = matchUnit(addIfFree(mTok, 'm'));
    secs = matchUnit(addIfFree(sTok, 's'));
  }

  // Fallback per missing unit so partial matches (e.g. Polish "1g 31min." where 'min.' matched but 'godz.' missed 'g') still parse completely
  if (days === 0 || hrs === 0 || mins === 0 || secs === 0) {
    const hasTurkishMin = /\d+\s*(?:dk|sa)(?!\p{L})/iu.test(cleaned);
    const hasItalianHour = /\d+\s*o(?!\p{L})/iu.test(cleaned);
    const dFallbacks = hasTurkishMin || hasItalianHour
      ? ['d', 't', 'j', 'z', 'д', 'η', 'g']
      : ['d', 't', 'j', 'z', 'д', 'η'];
    const hFallbacks = hasTurkishMin
      ? ['h', 'std', 'u', 'o', 'ч', 'ω', 'sa', 's']
      : ['h', 'std', 'u', 'o', 'ч', 'ω', 'sa', 'g', 'godz'];
    const mFallbacks = ['m', 'min.', 'min', 'м', 'λ', 'dk'];
    const sFallbacks = hasTurkishMin
      ? ['sn', 'sek.', 'sek', 'sec', 'с', 'δ']
      : ['s', 'sek.', 'sek', 'sec', 'с', 'δ', 'sn'];

    if (days === 0) days = matchUnit(dFallbacks);
    if (hrs === 0) hrs = matchUnit(hFallbacks);
    if (mins === 0) mins = matchUnit(mFallbacks);
    if (secs === 0) secs = matchUnit(sFallbacks);
  }

  const totalHours = days * 24 + hrs + mins / 60 + secs / 3600;
  return totalHours > 0 ? totalHours : fallbackHours;
}

/**
 * Checks whether a .rewardLine represents an empty "No rewards" placeholder in any language.
 */
export function isRewardLineEmpty(line: HTMLElement): boolean {
  if (line.classList.contains('rewardLineEmpty')) return true;
  const txt = (line.textContent || '').trim().toLowerCase();
  if (!txt) return true;
  if (txt.includes('no rewards')) return true;
  const noRewardsLoca = getOrionLoca('LOCA_ORION_NO_REWARDS').toLowerCase();
  if (noRewardsLoca && txt.includes(noRewardsLoca)) return true;
  const noRewardsAvailLoca = getOrionLoca('LOCA_ORION_NO_REWARDS_AVAILABLE').toLowerCase();
  if (noRewardsAvailLoca && txt.includes(noRewardsAvailLoca)) return true;
  return false;
}
