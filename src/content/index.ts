
import { db, Planet, ActiveResearchInfo } from '../db';
import { fetchGameOnLoad, fetchGameOnUserAction, createTicket, isPageLoadValid } from '../utils/networkGuard';
import { initContentSettings } from './settings';
import { trackExpeditions, trackRawExpeditions, injectTodaySummaryCard, updateExpeditionViewDisplay } from './expeditions';

import { detectLanguageFromServerLink } from '../i18n';
import { IS_EXTENSION_DISABLED } from '../config/killSwitch';

if (IS_EXTENSION_DISABLED) {
  console.info('[OGame Nexus] Extension is deactivated pursuant to Gameforge directives. In-game features and background syncs are suspended.');
} else {
  initContentSettings();
}

function initLanguageAutoDetection(): void {
  try {
    const rawMetaLang = document.querySelector('meta[name="ogame-language"]')?.getAttribute('content')?.trim().toLowerCase() || '';
    const metaLangNorm = rawMetaLang === 'us' || rawMetaLang === 'gb' ? 'en' : (rawMetaLang === 'mx' || rawMetaLang === 'ar' ? 'es' : rawMetaLang);
    const supportedLangs = ['en', 'de', 'fr', 'ro', 'pl', 'nl', 'es', 'it', 'ru', 'tr', 'br', 'pt'];
    const fromMetaLang = supportedLangs.includes(metaLangNorm) ? (metaLangNorm as any) : null;
    const metaUniverse = document.querySelector('meta[name="ogame-universe"]')?.getAttribute('content');
    const detected = fromMetaLang || detectLanguageFromServerLink(metaUniverse) || detectLanguageFromServerLink(window.location.href);
    if (!detected || typeof chrome === 'undefined' || !chrome.storage?.local) {
      return;
    }

    // Always record the server's detected language for reference
    chrome.storage.local.set({ 'ognexus_server_detected_language': detected });

    // Check if user has already set a language or if a language is stored
    chrome.storage.local.get(['ognexus_language_manual', 'ognexus_selected_language'], (res) => {
      const isManual = res?.['ognexus_language_manual'] === true;
      const stored = res?.['ognexus_selected_language'];

      // If user has a selected language (either manual or previously stored), NEVER overwrite it!
      // Synchronize it into this page's localStorage so content scripts and in-game tabs have it synchronously
      if (stored) {
        try {
          localStorage.setItem('ognexus_selected_language', stored);
          if (isManual) {
            localStorage.setItem('ognexus_language_manual', 'true');
          }
        } catch { }
        return;
      }

      // Only on a clean install where no language has ever been selected:
      if (!isManual && !stored) {
        chrome.storage.local.set({ 'ognexus_selected_language': detected });
        try {
          localStorage.setItem('ognexus_selected_language', detected);
        } catch { }
      }
    });
  } catch (e) {
    console.warn('[OGameNexus] Language auto-detection error:', e);
  }
}

if (!IS_EXTENSION_DISABLED) {
  initLanguageAutoDetection();
}
import { trackLifeformDiscoveries, trackRawLifeformDiscoveries } from './lifeforms';
import { scrapeEmpireData, parseOgameTime, parseExternalDataExportJson } from './empire';
import { calculateEmpireProduction, AMORTIZATION_TABLE, getPlanetTechMultiplier, getAmortizationEntry, findMatchingQueueItem, getCollectorClassBoost } from '../utils/amortizationCalc';
import { cleanUniverseId } from '../utils/universe';
import { findItemByRef, findItemByStyle, findItemByName, getLegacyTypeAndBonus, getProductionBoosters, sanitizeItemTitle } from '../utils/items';
import itemsMapping from '../db/items_mapping.json';
import { trackDebrisHarvests } from './harvests';
import { trackCombatReports, trackRawCombatReports, injectTodayCombatSummaryCard } from './combats';
import { trackEspionageReports, trackRawEspionageReports, enhanceEspionageMessageCards } from './espionage';
import { renderAnalyticsTab } from './analytics';
import { initGalaxyView, cleanupGalaxyView } from './galaxy';
import { initAssistantBar, refreshAssistantBar, debouncedRefreshAssistantBar, isOverseerDisabled, registerOverseerSyncHandler } from './assistant/assistantBar';
import { scrapeImportExportDom, initImportExportListener, saveImportExportInfo } from './assistant/importExport';
import { fetchPlayerInventory, parseInventoryHtml, savePlayerInventory, scrapeInventoryDom, initInventoryListener } from './inventory';
import { fetchEmpireProductionQueue, getStoredProductionQueue, scrapeActivePlanetQueuesFromDom, initProductionQueueListener } from './productionQueue';
import { initProductionBoxSpeedups, updateProductionBoxSpeedups } from './productionBoxSpeedups';
import { initFleetMovementListener, parseEventListDom, saveFleetMovements, updateDispatchSlotsFromDom, scrapeAndSyncFleetDispatch, syncFleetMovementsFromDom, learnShipNamesFromDom } from './fleetMovement';
import {
  shouldRunLoginBootstrap,
  markLoginBootstrapped,
  clearAccountBootstrapFlag,
  isImportExportRefreshNeeded
} from './syncState';
import { injectChangelogTab } from './changelogTab';
import { initAllianceOverwatchBanner } from './allianceBanner';
import { ALLY_OVERWATCH_ENABLED } from '../config/overwatchTestingConfig';
import { initOrionMissionEnhancer, initOrionScannerEnhancer, handleOrionAutoFleetDispatch, enhanceCollectRewardsOverlay } from './orion';
import {
  SHIP_DATA,
  RESEARCH_DATA,
  DEFENCE_DATA,
  BUILDING_DATA,
  LIFEFORM_RESEARCH_DATA,
  LIFEFORM_BUILDING_DATA
} from '../db/staticData';

const PLANET_PROPERTY_NAMES: Record<string, string> = {
  metalMine: "Metal Mine",
  crystalMine: "Crystal Mine",
  deuteriumMine: "Deuterium Synthesizer",
  solarPlant: "Solar Plant",
  fusionReactor: "Fusion Reactor",
  solarSatellites: "Solar Satellites",
  metalStorage: "Metal Storage",
  crystalStorage: "Crystal Storage",
  deuteriumStorage: "Deuterium Tank",
  roboticsFactory: "Robotics Factory",
  naniteFactory: "Nanite Factory",
  shipyard: "Shipyard",
  researchLab: "Research Lab",
  terraformer: "Terraformer",
  allianceDepot: "Alliance Depot",
  missileSilo: "Missile Silo",
  spaceDock: "Space Dock",
  lunarBase: "Lunar Base",
  sensorPhalanx: "Sensor Phalanx",
  jumpGate: "Jump Gate",
  crawlers: "Crawlers"
};

function getEntityName(id: number): string {
  const ship = SHIP_DATA.find(x => x.id === id);
  if (ship) return ship.name;

  const def = DEFENCE_DATA.find(x => x.id === id);
  if (def) return def.name;

  const res = RESEARCH_DATA.find(x => x.id === id);
  if (res) return res.name;

  const bld = BUILDING_DATA.find(x => x.id === id);
  if (bld) return bld.name;

  const lfBld = LIFEFORM_BUILDING_DATA.find(x => x.id === id);
  if (lfBld) return lfBld.name;

  const lfRes = LIFEFORM_RESEARCH_DATA.find(x => x.id === id);
  if (lfRes) return lfRes.name;

  return `Tech #${id}`;
}

/**
 * Safely sends a message to the background script.
 * Handles the "Extension context invalidated" error which occurs when the extension is updated or reloaded.
 */
function safeSendMessage(message: any) {
  try {
    if (chrome.runtime && chrome.runtime.id) {
      chrome.runtime.sendMessage(message, () => {
        const lastError = chrome.runtime.lastError;
        if (lastError && lastError.message?.includes("context invalidated")) {
          console.warn("OGame Nexus: Extension context invalidated. Please refresh the page.");
        }
      });
    }
  } catch (e: any) {
    if (e.message?.includes("context invalidated")) {
      console.warn("OGame Nexus: Extension context invalidated. Please refresh the page.");
    } else {
      console.error("OGame Nexus: Error sending message", e);
    }
  }
}

function getMetaContent(name: string) {
  return document.querySelector(`meta[name="${name}"]`)?.getAttribute("content") || null;
}

function scrapePlayerClass() {
  const classNode = document.querySelector("#characterclass a.tooltipHTML");
  if (!classNode) return undefined;

  // Language-independent check using classList of the child sprite element
  const spriteEl = classNode.querySelector(".sprite");
  if (spriteEl) {
    if (spriteEl.classList.contains("miner")) return 1;    // Collector
    if (spriteEl.classList.contains("warrior")) return 2;  // General/Warrior
    if (spriteEl.classList.contains("explorer")) return 3; // Discoverer/Researcher
  }

  // Fallback to English tooltip check if sprite is not present
  const tooltipTitle = classNode.getAttribute("data-tooltip-title") || "";
  if (tooltipTitle.includes("Collector")) return 1;
  if (tooltipTitle.includes("Warrior")) return 2;
  if (tooltipTitle.includes("Discoverer")) return 3;

  return undefined;
}

function parseOfficerDetail(selector: string): { active: boolean; hoursRemaining?: number; rawText?: string } {
  const officersEl = document.querySelector("#officers");
  if (!officersEl) return { active: false };

  const el = officersEl.querySelector(selector);
  if (!el) return { active: false };

  // OGame sets .on on active officer links regardless of server language.
  if (!el.classList.contains("on")) {
    return { active: false };
  }

  const tooltipHtml = el.getAttribute("data-tooltip-title") || el.getAttribute("title") || "";
  const decoded = tooltipHtml
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#10;/g, " ")
    .replace(/&#43;/g, "+")
    .replace(/&nbsp;/g, " ");

  // Tooltip layout is consistently "<Title>|<Perks><br><Status line>".
  // Isolate only the final <br> segment so perk numbers (+40, 25%, +2) never interfere.
  const segments = decoded
    .split(/<br\s*\/?>/i)
    .map(s => s.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean);

  const statusLine = segments.length > 0 ? segments[segments.length - 1] : "";
  const rawText = segments.join(" ").trim();
  if (!statusLine) {
    return { active: true, rawText };
  }

  // Fold diacritics (e.g. días -> dias, gün -> gun, ώρα -> ωρα) for uniform matching.
  const norm = statusLine
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

  const DAY_UNITS = "days?|tage?|dage?|jours?|giorn[io]|dias?|dni|dzien|gun|zi(?:le)?|nap(?:ok|ja)?|den|dny|dag(?:en|ar|er)?|paiv(?:aa|a)?|dana?|дн(?:ей|я|и)?|день|ημερ(?:ες|α)?|μερ(?:ες|α)?|日(?!間)|天|일|يوم|ايام|d";
  const HOUR_UNITS = "hours?|hrs?|stunden?|std|timer?|heures?|ore|ora|horas?|godzin[ay]?|godz|saat|orak?|hodin[ay]?|uur|uren|timmar|tuntia?|sat[ia]?|час(?:а|ов)?|ωρ(?:ες|α)?|時間|시간|小時|小时|ساع(?:ة|ات)|h";
  const MIN_UNITS = "minutes?|mins?|minuten?|minutter?|minuto?s?|minuty?|minut|min|dakika|dk|perc(?:ek|e)?|минут[ыа]?|λεπτ[αο]?|分鐘|分钟|分|분|دقيق(?:ة|ق)|m";
  const END = "(?=$|[\\s.,;:!?()\\[\\]])";

  let hoursRemaining: number | undefined = undefined;

  const daysMatch = norm.match(new RegExp(`(\\d+)\\s*(?:${DAY_UNITS})${END}`, "i"));
  if (daysMatch) {
    hoursRemaining = parseInt(daysMatch[1], 10) * 24;
  } else {
    const combinedMatch = norm.match(new RegExp(`(\\d+)\\s*(?:${HOUR_UNITS})\\s*(?:and|&)?\\s*(\\d+)\\s*(?:${MIN_UNITS})${END}`, "i"));
    if (combinedMatch) {
      hoursRemaining = parseInt(combinedMatch[1], 10) + parseInt(combinedMatch[2], 10) / 60;
    } else {
      const hoursMatch = norm.match(new RegExp(`(\\d+)\\s*(?:${HOUR_UNITS})${END}`, "i"));
      const minsMatch = norm.match(new RegExp(`(\\d+)\\s*(?:${MIN_UNITS})${END}`, "i"));
      if (hoursMatch) {
        hoursRemaining = parseInt(hoursMatch[1], 10) + (minsMatch ? parseInt(minsMatch[1], 10) / 60 : 0);
      } else if (minsMatch) {
        hoursRemaining = parseInt(minsMatch[1], 10) / 60;
      } else if (!/\d/.test(norm)) {
        // Active officer status line with no digits (e.g. "less than an hour" / "moins d'une heure")
        hoursRemaining = 0.5;
      }
    }
  }

  return {
    active: true,
    hoursRemaining,
    rawText
  };
}

function scrapeOfficers() {
  const commander = parseOfficerDetail("a.commander");
  const admiral = parseOfficerDetail("a.admiral");
  const engineer = parseOfficerDetail("a.engineer");
  const geologist = parseOfficerDetail("a.geologist");
  const technocrat = parseOfficerDetail("a.technocrat");

  return {
    hasCommander: commander.active,
    hasAdmiral: admiral.active,
    hasEngineer: engineer.active,
    hasGeologist: geologist.active,
    hasTechnocrat: technocrat.active,
    officersDetails: {
      commander,
      admiral,
      engineer,
      geologist,
      technocrat
    }
  };
}

function scrapeAllianceClass(): number | undefined {
  // 1. Check Resource Settings page (tr[data-techid="1005"])
  const allyRow = document.querySelector('tr[data-techid="1005"]');
  if (allyRow) {
    const classEl = allyRow.querySelector('.allianceclass');
    if (!classEl) return 0; // No class active
    if (classEl.classList.contains('warrior')) return 1; // Warrior (OGame ID 1)
    if (classEl.classList.contains('trader')) return 2; // Trader (OGame ID 2)
    if (classEl.classList.contains('researcher')) return 3; // Researcher (OGame ID 3)
    return 0;
  }

  // 2. Check Alliance Overview page (component=alliance)
  const allyOverviewEl = document.querySelector('#allianceOverview, #alliance, .alliance_class, .allianceclass');
  if (allyOverviewEl) {
    const classEl = document.querySelector('.allianceclass, .alliance_class, [class*="alliance_class_"]');
    if (classEl) {
      const cls = classEl.className.toLowerCase();
      if (cls.includes('warrior')) return 1;
      if (cls.includes('trader')) return 2;
      if (cls.includes('researcher')) return 3;
    }
  }

  return undefined;
}

function scrapePlanetList() {
  const planets: any[] = [];
  const planetNodes = document.querySelectorAll(
    "#planetList .smallplanet, .smallplanet, #myPlanets .smallplanet, #myWorlds .smallplanet, [id^='planet-']"
  );

  const seenIds = new Set<string>();

  planetNodes.forEach(node => {
    // Extract planet ID from data attributes, classes, or node ID
    const rawId = node.getAttribute("data-planet-id") || node.id.replace(/^planet[-_]?/i, "").trim();
    if (!rawId || seenIds.has(rawId) || isNaN(Number(rawId))) {
      return;
    }

    const nameEl = node.querySelector(".planet-name, .planetName, [class*='planet-name']");
    const planetName = nameEl?.textContent?.trim() || "Planet";

    // Extract coords from standard classes, custom skins, or tooltips
    const coordsEl = node.querySelector(".planet-koords, .planet-coords, .planetCoords, [class*='koord'], [class*='coord']");
    let planetCoordsRaw = (coordsEl?.textContent || "").replace(/[\[\]]/g, "").trim();

    if (!planetCoordsRaw || planetCoordsRaw === "0:0:0") {
      const linkEl = node.querySelector("a");
      const tooltip = linkEl?.getAttribute("title") || linkEl?.getAttribute("data-tooltip-title") || "";
      const match = tooltip.match(/\[(\d+:\d+:\d+)\]/);
      if (match) planetCoordsRaw = match[1].trim();
    }

    // Ignore placeholder slots (Free Slot) which have coords 0:0:0
    if (!planetCoordsRaw || planetCoordsRaw === "0:0:0") {
      return;
    }

    seenIds.add(rawId);

    const planetImgEl = node.querySelector(".planetPic, img[src*='planeten']") as HTMLImageElement | null;
    const planetImg = planetImgEl?.src || planetImgEl?.getAttribute("src") || "";

    planets.push({
      id: rawId,
      name: planetName,
      coords: planetCoordsRaw,
      type: "planet",
      imgUrl: planetImg,
      lastUpdated: Date.now()
    });

    const moonLink = node.querySelector(".moonlink, a[href*='cp='][class*='moon'], .icon-moon");
    if (moonLink) {
      const href = moonLink.getAttribute("href") || "";
      const cpMatch = href.match(/cp=(\d+)/);
      if (cpMatch) {
        const moonId = cpMatch[1];
        if (!seenIds.has(moonId)) {
          seenIds.add(moonId);
          let moonName = "Moon";
          const tooltip = moonLink.getAttribute("data-tooltip-title") || moonLink.getAttribute("title");
          if (tooltip) {
            const nameMatch = tooltip.match(/<b>(.*?)\[/);
            if (nameMatch) moonName = nameMatch[1].trim();
          }

          const moonImgEl = moonLink.querySelector(".icon-moon, img") as HTMLImageElement | null;
          const moonImg = moonImgEl?.src || moonImgEl?.getAttribute("src") || "";

          planets.push({
            id: moonId,
            name: moonName,
            coords: planetCoordsRaw,
            type: "moon",
            imgUrl: moonImg,
            parentPlanetId: rawId,
            lastUpdated: Date.now()
          });
        }
      }
    }
  });
  return planets;
}

function getActivePlanetId() {
  const url = window.location.href;
  const cpMatch = url.match(/[?&]cp=(\d+)/);
  if (cpMatch) return cpMatch[1];

  // Fallback 1: Look for the active link in the planet list
  const activePlanetNode = document.querySelector("#planetList .smallplanet.active, #planetList .smallplanet.active_home");
  if (activePlanetNode) return activePlanetNode.id.replace("planet-", "");

  // Fallback 2: Look for the planet switch links
  const activeLink = document.querySelector("#planetList a.active");
  if (activeLink) {
    const href = activeLink.getAttribute("href") || "";
    const m = href.match(/cp=(\d+)/);
    if (m) return m[1];
  }

  return null;
}

function scrapeLifeformId() {
  const url = window.location.href;
  const supportedComponents = [
    "component=overview",
    "component=supplies",
    "component=lfbuildings",
    "component=facilities",
    "component=research",
    "component=lfresearch"
  ];

  const hasSupportedComponent = supportedComponents.some(comp => url.includes(comp));
  if (!hasSupportedComponent) {
    return null;
  }

  // Fail-safe: Check if the resource header is loaded and present
  const resourcesHeader = document.querySelector("#resources_metal") || document.querySelector("#header");
  if (!resourcesHeader) {
    return null;
  }

  // Moons can't have lifeforms, so do not scrape/overwrite for moons
  const planetType = getMetaContent("ogame-planet-type");
  const isMoon = planetType === "3" || !!document.querySelector("#planetList .smallplanet .moonlink.active");
  if (isMoon) {
    return null;
  }

  // Check for the lifeform container element in the header
  const lfContainer = document.querySelector("#lifeform");
  if (!lfContainer) {
    // If the #lifeform container itself is missing, return null to avoid corruption
    return null;
  }

  const lfIconNode = lfContainer.querySelector(".lifeform-item-icon");
  if (lfIconNode) {
    const classList = lfIconNode.className;
    const match = classList.match(/lifeform(\d+)/);
    if (match) return parseInt(match[1], 10);
  }
  return 0; // If none of these are present then it means the planet has no lifeform
}

function scrapeOverviewData() {
  const url = window.location.href;
  if (!url.includes("page=ingame") || !url.includes("component=overview")) return null;

  const getXPathText = (xpath: string) => {
    const result = document.evaluate(xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
    return result.singleNodeValue?.textContent?.trim() || null;
  };

  // 1. Diameter & Fields: //*[@id="diameterContentField"]
  // Format: "12,800km (244/245)"
  const diameterText = getXPathText('//*[@id="diameterContentField"]');
  let diameter, fieldsUsed, fieldsTotal;
  if (diameterText) {
    const dMatch = diameterText.match(/([\d,.]+)\s*km/i);
    if (dMatch) diameter = parseInt(dMatch[1].replace(/,/g, ''));

    // Note: The XPath text might contain children content. 
    // Usually it looks like "12,800km ( 244 / 245 )" or similar
    const fMatch = diameterText.match(/(\d+)\s*\/\s*(\d+)/);
    if (fMatch) {
      fieldsUsed = parseInt(fMatch[1]);
      fieldsTotal = parseInt(fMatch[2]);
    }
  }

  // 2. Temperature: //*[@id="temperatureContentField"]
  const tempText = getXPathText('//*[@id="temperatureContentField"]');
  let tempMin, tempMax;
  if (tempText) {
    const temps = tempText.match(/(-?\d+)/g);
    if (temps && temps.length >= 2) {
      tempMin = parseInt(temps[0]);
      tempMax = parseInt(temps[1]);
    }
  }

  // 3. Honour points: //*[@id="honorContentField"]
  const honorText = getXPathText('//*[@id="honorContentField"]');
  let honorPoints;
  if (honorText) {
    honorPoints = parseInt(honorText.replace(/[,.]/g, ''));
  }

  // 4. Score & Rank
  const scoreText = getXPathText('//*[@id="scoreContentField"]');
  let score, rank, totalPlayers;
  if (scoreText) {
    // Score is always before the opening parenthesis, language-independent (handles German, Spanish, French, etc.)
    const beforeParen = scoreText.split('(')[0]?.trim();
    if (beforeParen) {
      const cleanDigits = beforeParen.replace(/[^\d]/g, '');
      if (cleanDigits) {
        score = parseInt(cleanDigits, 10);
      }
    }
    // Rank & total players inside parentheses — supports thousands separators (,, ., space, NBSP) and any language
    const parenSection = scoreText.match(/\(([^)]+)\)/);
    if (parenSection) {
      const nums = parenSection[1].match(/\d+(?:[.,\s\u00A0]\d+)*/g);
      if (nums && nums.length >= 2) {
        rank = parseInt(nums[0].replace(/[^\d]/g, ''), 10);
        totalPlayers = parseInt(nums[1].replace(/[^\d]/g, ''), 10);
      }
    }
  }

  // 5. Active Items & Boosters
  const activeItems: any[] = [];

  const activeItemsEl = document.querySelector('.active_items');
  if (activeItemsEl) {
    const itemContainers = activeItemsEl.querySelectorAll('div[data-uuid]');
    itemContainers.forEach(container => {
      const itemEl = container.querySelector('a.active_item');
      if (!itemEl) return;

      const tooltipTitle = itemEl.getAttribute('data-tooltip-title') || itemEl.getAttribute('title') || '';
      const titleParts = tooltipTitle.split('|');
      const title = titleParts[0].trim();
      const bodyHtml = titleParts.slice(1).join('|');

      const dataUuid = container.getAttribute('data-uuid') || '';
      const style = itemEl.getAttribute('style');
      const mappedItem = findItemByRef(dataUuid) || findItemByStyle(style) || findItemByName(title);

      const ref = mappedItem?.ref || dataUuid || '';
      let type: any = 'other';
      let bonus = 0;

      if (mappedItem) {
        const legacy = getLegacyTypeAndBonus(mappedItem);
        type = legacy.type;
        bonus = legacy.bonus;
      } else {
        const lowerTitle = title.toLowerCase();
        if (lowerTitle.includes('metal booster')) {
          type = 'metal';
          if (lowerTitle.includes('platinum')) bonus = 0.40;
          else if (lowerTitle.includes('gold')) bonus = 0.30;
          else if (lowerTitle.includes('silver')) bonus = 0.20;
          else if (lowerTitle.includes('bronze')) bonus = 0.10;
        } else if (lowerTitle.includes('crystal booster')) {
          type = 'crystal';
          if (lowerTitle.includes('platinum')) bonus = 0.40;
          else if (lowerTitle.includes('gold')) bonus = 0.30;
          else if (lowerTitle.includes('silver')) bonus = 0.20;
          else if (lowerTitle.includes('bronze')) bonus = 0.10;
        } else if (lowerTitle.includes('deuterium booster')) {
          type = 'deuterium';
          if (lowerTitle.includes('platinum')) bonus = 0.40;
          else if (lowerTitle.includes('gold')) bonus = 0.30;
          else if (lowerTitle.includes('silver')) bonus = 0.20;
          else if (lowerTitle.includes('bronze')) bonus = 0.10;
        } else if (lowerTitle.includes('expedition resource booster')) {
          type = 'expedition_res';
        } else if (lowerTitle.includes('resource booster')) {
          type = 'resource';
        } else if (lowerTitle.includes('expedition slots')) {
          type = 'expedition_slots';
        } else if (lowerTitle.includes('fleet slots')) {
          type = 'fleet_slots';
        } else if (lowerTitle.includes('planet fields')) {
          type = 'fields';
        }

        const titlePercentMatch = title.match(/\((\d+)%\)/);
        if (titlePercentMatch) {
          bonus = parseInt(titlePercentMatch[1], 10) / 100;
        }
      }

      let rarity = '';
      const elClass = itemEl.className || '';
      const parentClass = container.className || '';
      const rarityMatch = elClass.match(/r_(\w+)/) || parentClass.match(/r_(\w+)/);
      if (rarityMatch) rarity = rarityMatch[1];

      let timeRemaining = '';
      let expiryTimestamp: number | undefined;
      let duration = '';
      let isPermanent = false;

      const decodedHtml = bodyHtml
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#43;/g, '+');

      const restTimeMatch = decodedHtml.match(/class="restTime"[^>]*>Time remaining:\s*([^<]+)/i) ||
        decodedHtml.match(/Time remaining:\s*([^<]+)/i);
      if (restTimeMatch) {
        timeRemaining = restTimeMatch[1].trim();
        const secondsRemaining = parseOgameTime(timeRemaining);
        if (secondsRemaining > 0) {
          expiryTimestamp = Date.now() + (secondsRemaining * 1000);
        }
      }

      const durationMatch = decodedHtml.match(/Duration:\s*([^<]+)/i);
      if (durationMatch) {
        duration = durationMatch[1].trim();
        if (duration.toLowerCase().includes('permanent')) {
          isPermanent = true;
        }
      }

      const cleanTitle = sanitizeItemTitle(title, bonus);
      activeItems.push({
        ref,
        name: cleanTitle,
        title: cleanTitle,
        rarity,
        timeRemaining,
        expiryTimestamp,
        duration,
        isPermanent,
        bonus,
        type
      });
    });
  }

  let lifeformId = 0;
  const lfIconNode = document.querySelector("#lifeform .lifeform-item-icon");
  if (lfIconNode) {
    const classList = lfIconNode.className;
    const match = classList.match(/lifeform(\d+)/);
    if (match) lifeformId = parseInt(match[1], 10);
  }

  return {
    planetData: {
      diameter,
      fieldsUsed,
      fieldsTotal,
      tempMin,
      tempMax,
      lifeformId,
      ...(activeItemsEl ? { activeItems } : {})
    },
    accountData: {
      score,
      rank,
      totalPlayers,
      honorPoints
    }
  };
}

function parseResourceSettings(doc: Document | HTMLElement) {
  const settings: Record<string, number> = {};
  
  const mapTechIdToSettingKey = (techId: number): string | null => {
      switch (techId) {
          case 1: return 'metalMine';
          case 2: return 'crystalMine';
          case 3: return 'deuteriumMine';
          case 4: return 'solarPlant';
          case 12: return 'fusionReactor';
          case 212: return 'solarSatellites';
          case 217: return 'crawlers';
          default: return null;
      }
  };

  // 1. Direct row lookup using data-techid or tr class
  const rows = doc.querySelectorAll('tr[data-techid], tr[data-technology], .listOfResourceSettingsPerPlanet tr');
  rows.forEach(row => {
    let techId: number | null = null;
    const rowTech = row.getAttribute('data-techid') || row.getAttribute('data-technology') || row.getAttribute('data-tech');
    if (rowTech) {
      techId = parseInt(rowTech, 10);
    } else {
      const clsMatch = row.className.match(/\b(1|2|3|4|12|212|217)\b/);
      if (clsMatch) techId = parseInt(clsMatch[1], 10);
    }

    if (techId) {
      const key = mapTechIdToSettingKey(techId);
      if (key) {
        const select = row.querySelector('select') as HTMLSelectElement | null;
        if (select) {
          const selectedOption = select.querySelector('option[selected]') as HTMLOptionElement | null;
          const valStr = selectedOption ? selectedOption.value : select.value;
          const val = parseInt(valStr || '100', 10);
          if (!isNaN(val)) settings[key] = val;
        } else {
          const dropdownLink = row.querySelector('.dropdown a[data-value]') as HTMLElement | null;
          if (dropdownLink) {
            const valStr = dropdownLink.getAttribute('data-value');
            const val = parseInt(valStr || '100', 10);
            if (!isNaN(val)) settings[key] = val;
          }
        }
      }
    }
  });

  // 2. Fallback: Select elements with name matching productionFactor[techId] or last[techId]
  const selects = doc.querySelectorAll('select[name*="productionFactor"], select[name^="last"], select');
  selects.forEach(el => {
    const name = el.getAttribute('name') || '';
    let techId: number | null = null;

    const pfMatch = name.match(/productionFactor\[(\d+)\]/i);
    if (pfMatch) {
      techId = parseInt(pfMatch[1], 10);
    } else {
      const nameMatch = name.match(/(?:last|setting|tech)?(\d+)/i);
      if (nameMatch) techId = parseInt(nameMatch[1], 10);
    }

    if (techId) {
      const key = mapTechIdToSettingKey(techId);
      if (key && settings[key] === undefined) {
        const selectEl = el as HTMLSelectElement;
        const selectedOption = selectEl.querySelector('option[selected]') as HTMLOptionElement | null;
        const valStr = selectedOption ? selectedOption.value : selectEl.value;
        const val = parseInt(valStr || '100', 10);
        if (!isNaN(val)) settings[key] = val;
      }
    }
  });

  return settings;
}

function scrapeProductionData() {
  const url = window.location.href.toLowerCase();
  if (!url.includes("resourcesettings")) return null;

  // Hourly production row is usually after the table. 
  // Based on OGame structure, we can target the data-resourceidx cells in the summaryHourly row
  const getSummaryVal = (idx: number) => {
    // Try both naming conventions for the summary row
    let el = document.querySelector(`tr.summaryHourly td[data-resourceidx="${idx}"]`) ||
      document.querySelector(`tr.summary.hourly td[data-resourceidx="${idx}"]`) ||
      document.querySelector(`tr.summary td[data-resourceidx="${idx}"]`);

    // Fallback 1: Search for the row by text content
    if (!el) {
      const allRows = Array.from(document.querySelectorAll('tr'));
      const hourlyRow = allRows.find(r => {
        const txt = r.textContent?.toLowerCase() || '';
        return (txt.includes('total hourly production') ||
          txt.includes('total production per hour') ||
          txt.includes('producción horaria total') || // Spanish
          txt.includes('stündliche produktion insgesamt')); // German
      });
      if (hourlyRow) {
        const tds = hourlyRow.querySelectorAll('td');
        // Metal is usually index 1, Crystal 2, Deuterium 3 (skipping the label td at 0)
        if (tds.length > idx + 1) {
          el = tds[idx + 1];
        }
      }
    }

    if (!el) return null;

    // Try to get value from tooltip first (most precise)
    // IMPORTANT: The data-tooltip-title is often on a child <span> (e.g. class="tooltipCustom"), not the td itself
    const tooltipNode = el.querySelector('[data-tooltip-title]') || el;
    const tooltip = tooltipNode.getAttribute("data-tooltip-title") || tooltipNode.getAttribute("title");

    if (tooltip) {
      // Clean HTML tags if any (unlikely in title but possible)
      // Example value: "1,653,186.355" or "1.653.186,355"
      const rawVal = tooltip.replace(/<[^>]*>/g, '').trim();

      // Determine separator types to handle formatting
      const hasComma = rawVal.includes(',');
      const hasDot = rawVal.includes('.');

      let cleanVal = rawVal;

      // If mixed separators (e.g. 1,234.56 or 1.234,56), truncate at the LAST visual separator which is likely decimal
      if (hasComma && hasDot) {
        const lastComma = rawVal.lastIndexOf(',');
        const lastDot = rawVal.lastIndexOf('.');

        if (lastDot > lastComma) {
          // English format: 1,234.56 -> Truncate at dot
          cleanVal = rawVal.substring(0, lastDot);
        } else {
          // Euro format: 1.234,56 -> Truncate at comma
          cleanVal = rawVal.substring(0, lastComma);
        }
      } else if (hasDot && !hasComma) {
        // Ambiguous: 1.234 (1234) or 1.234 (decimal)?
        // Safer bet: If the string ends with .xxx (3 digits), it's likely a decimal part in English.
        if (/\.\d{3}$/.test(rawVal)) {
          cleanVal = rawVal.substring(0, rawVal.lastIndexOf('.'));
        } else if (/\.\d{1,2}$/.test(rawVal)) {
          // .x or .xx -> likely decimal
          cleanVal = rawVal.substring(0, rawVal.lastIndexOf('.'));
        }
      } else if (hasComma && !hasDot) {
        // Ambiguous comma.
        if (/,\d{3}$/.test(rawVal)) {
          cleanVal = rawVal.substring(0, rawVal.lastIndexOf(','));
        } else if (/,\d{1,2}$/.test(rawVal)) {
          cleanVal = rawVal.substring(0, rawVal.lastIndexOf(','));
        }
      }

      // Remove all non-digits from the integer part
      const val = parseInt(cleanVal.replace(/\D/g, ''));
      if (!isNaN(val)) return val;
    }

    // Fallback: Parse the text content directly (e.g. "1Mn", "45k")
    const textVal = el.textContent?.trim() || '';
    const textMatch = textVal.match(/[\d,.\s\w]+/g);
    if (textMatch) {
      // Join match parts in case scraped as ["1", "Mn"]
      let rawVal = textMatch.join('').toLowerCase().trim();
      let multiplier = 1;

      if (rawVal.endsWith('k')) {
        multiplier = 1000;
        rawVal = rawVal.slice(0, -1);
      }
      else if (rawVal.endsWith('m') || rawVal.endsWith('mn')) {
        multiplier = 1000000;
        rawVal = rawVal.replace(/mn$/, '').replace(/m$/, '');
      }
      else if (rawVal.endsWith('b') || rawVal.endsWith('bn')) {
        multiplier = 1000000000;
        rawVal = rawVal.replace(/bn$/, '').replace(/b$/, '');
      }

      // Replace comma with dot for parseFloat normalization
      const normalized = rawVal.replace(',', '.').replace(/[^\d.]/g, '');
      const floatVal = parseFloat(normalized);

      const val = Math.floor(floatVal * multiplier);
      if (!isNaN(val)) return val;
    }

    return null;
  };

  const metalVal = getSummaryVal(0);
  const crystalVal = getSummaryVal(1);
  const deuteriumVal = getSummaryVal(2);

  if (metalVal === null && crystalVal === null && deuteriumVal === null) return null;

  // Storage row: find the row containing "Storage capacity"
  const rows = Array.from(document.querySelectorAll("tr.alt"));
  const storageRow = rows.find(r => r.textContent?.includes("Storage capacity"));
  let metalStorage, crystalStorage, deuteriumStorage;

  if (storageRow) {
    const tds = storageRow.querySelectorAll("td.normalmark");
    if (tds.length >= 3) {
      const getTdVal = (td: Element) => {
        const span = td.querySelector("span[data-tooltip-title]");
        const tooltip = span?.getAttribute("data-tooltip-title") || td.getAttribute("data-tooltip-title") || td.getAttribute("title");
        if (tooltip) {
          const m = tooltip.match(/[\d,.\s]+/);
          if (m) return parseInt(m[0].replace(/\D/g, '')) || 0;
        }
        const txt = td.textContent?.trim() || "";
        const tm = txt.match(/[\d,.\s]+/);
        if (tm) return parseInt(tm[0].replace(/\D/g, '')) || 0;
        return 0;
      };
      metalStorage = getTdVal(tds[0]);
      crystalStorage = getTdVal(tds[1]);
      deuteriumStorage = getTdVal(tds[2]);
    }
  }

  const settings = parseResourceSettings(document);

  return {
    metal: metalVal || 0,
    crystal: crystalVal || 0,
    deuterium: deuteriumVal || 0,
    metalCapacity: metalStorage,
    crystalCapacity: crystalStorage,
    deuteriumCapacity: deuteriumStorage,
    lastUpdated: Date.now(),
    ...(Object.keys(settings).length > 0 ? { productionSettings: settings } : {})
  };
}

function scrapeSuppliesData() {
  const url = window.location.href;
  if (!url.includes("page=ingame") || !url.includes("component=supplies")) return null;

  const data: any = {};
  const buildingNodes = document.querySelectorAll("#technologies li.technology");

  buildingNodes.forEach(node => {
    const techId = parseInt(node.getAttribute("data-technology") || "0");
    const levelNode = node.querySelector(".level");
    const amountNode = node.querySelector(".amount");
    if (techId > 0 && (levelNode || amountNode)) {
      const rawVal = levelNode?.getAttribute("data-value") ?? amountNode?.getAttribute("data-value") ?? "0";
      let level = parseInt(rawVal, 10) || 0;
      // Only subtract 1 if a construction countdown/timer is genuinely active on this node
      const isUpgrading = Boolean(levelNode) && node.classList.contains("active") && !!node.querySelector('.countdown, time, [data-end], .timer');
      if (isUpgrading && level > 0) {
        level--;
      }

      // Map tech IDs to fields
      if (techId === 1) data.metalMine = level;
      else if (techId === 2) data.crystalMine = level;
      else if (techId === 3) data.deuteriumMine = level;
      else if (techId === 4) data.solarPlant = level;
      else if (techId === 12) data.fusionReactor = level;
      else if (techId === 212) data.solarSatellites = level;
      else if (techId === 217) data.crawlers = level;
      else if (techId === 22) data.metalStorage = level;
      else if (techId === 23) data.crystalStorage = level;
      else if (techId === 24) data.deuteriumStorage = level;
    }
  });

  return Object.keys(data).length > 0 ? data : null;
}

/**
 * Language-independent Shipyard DOM scraper (reads data-technology + .amount[data-value]).
 * Captures all stationed ships on the active planet/moon, including Solar Satellites (212) and Crawlers (217).
 */
function scrapeShipyardData(): Record<number, number> | null {
  const url = window.location.href;
  if (!url.includes("page=ingame") || !url.includes("component=shipyard")) return null;

  const shipNodes = document.querySelectorAll("#technologies li.technology[data-technology]");
  if (shipNodes.length === 0) return null;

  const ships: Record<number, number> = {};
  let parsedAny = false;

  shipNodes.forEach((node) => {
    const techId = parseInt(node.getAttribute("data-technology") || "0", 10);
    if (!techId || isNaN(techId)) return;
    const amountEl = node.querySelector(".amount");
    if (!amountEl) return;

    const rawAttr = amountEl.getAttribute("data-value");
    let count = 0;
    if (rawAttr !== null && rawAttr !== "") {
      count = parseInt(rawAttr, 10);
    } else {
      const stockText = amountEl.querySelector(".stockAmount")?.textContent || amountEl.textContent || "";
      const digits = stockText.replace(/[^\d]/g, "");
      count = digits ? parseInt(digits, 10) : 0;
    }
    if (!isNaN(count) && count >= 0) {
      parsedAny = true;
      if (count > 0 || techId === 212 || techId === 217) {
        ships[techId] = count;
      }
    }
  });

  return parsedAny ? ships : null;
}

function scrapeResearchLevels() {
  const url = window.location.href;
  if (!url.includes("component=research")) return null;

  const researches: { id: number, level: number }[] = [];
  const techNodes = document.querySelectorAll("#technologies li.technology");

  techNodes.forEach(node => {
    const techId = parseInt(node.getAttribute("data-technology") || "0");
    const levelNode = node.querySelector(".level");
    if (techId > 0 && levelNode) {
      let level = parseInt(levelNode.getAttribute("data-value") || "0");
      // Only subtract 1 if a research countdown/timer is genuinely active on this node
      const isResearching = node.classList.contains("active") && !!node.querySelector('.countdown, time, [data-end], .timer');
      if (isResearching && level > 0) {
        level--;
      }
      researches.push({ id: techId, level });
    }
  });

  return researches.length > 0 ? researches : null;
}

function scrapeActiveResearch(): ActiveResearchInfo | null {
  const url = window.location.href;
  if (url.includes("component=research")) {
    const activeNode = document.querySelector("#technologies li.technology.active");
    if (!activeNode) return null;

    const techId = parseInt(activeNode.getAttribute("data-technology") || "0", 10);
    const levelNode = activeNode.querySelector(".level");
    const targetLevel = parseInt(levelNode?.getAttribute("data-value") || "0", 10);
    const techName = activeNode.querySelector(".technology-name")?.textContent?.trim() || undefined;

    let completeTimestamp: number | undefined = undefined;
    const timerNode = document.querySelector("#researchCountdown") ||
                      activeNode.querySelector(".countdown") ||
                      document.querySelector("#boxResearchCountdown") ||
                      document.querySelector(".technology.active .timer") ||
                      document.querySelector(".researchCountdown");
    if (timerNode) {
      const endAttr = timerNode.getAttribute("data-end") || timerNode.getAttribute("data-timestamp");
      if (endAttr && Number(endAttr) > 0) {
        completeTimestamp = Number(endAttr) > 1e11 ? Number(endAttr) : Number(endAttr) * 1000;
      }
    }

    return {
      techId,
      techName,
      targetLevel,
      completeTimestamp,
      lastUpdated: Date.now()
    };
  }

  // On any page, if global countdown element exists
  const countdownEl = document.querySelector("#researchCountdown") ||
                      document.querySelector("#boxResearchCountdown") ||
                      document.querySelector(".researchCountdown") ||
                      document.querySelector("#productionboxresearchcomponent .countdown");
  if (countdownEl) {
    const endAttr = countdownEl.getAttribute("data-end") || countdownEl.getAttribute("data-timestamp");
    if (endAttr && Number(endAttr) > 0) {
      const completeTimestamp = Number(endAttr) > 1e11 ? Number(endAttr) : Number(endAttr) * 1000;
      return {
        techId: 0,
        targetLevel: 0,
        completeTimestamp,
        lastUpdated: Date.now()
      };
    }
  }

  return null;
}

function scrapeLifeformSetup() {
  const url = window.location.href;
  if (!url.includes("component=lfresearch")) return null;

  const techSetup: { slotNumber: number, selectedTechId: number, level: number }[] = [];
  const techNodes = document.querySelectorAll("#technologies li.technology");

  techNodes.forEach(node => {
    const ogTechId = node.getAttribute("data-technology") || "";
    // Map to internal 1-72 technical ID
    // Structure: 1 [Species] [Type=2] [Slot01-18]
    const lfId = parseInt(ogTechId[1]);
    const slotNumber = parseInt(ogTechId.substring(3, 5), 10);

    if (isNaN(lfId) || isNaN(slotNumber)) return;

    const internalTechId = (slotNumber - 1) * 4 + lfId;

    const levelNode = node.querySelector(".level");
    if (levelNode) {
      let level = parseInt(levelNode.getAttribute("data-value") || "0");
      // Only subtract 1 if a research countdown/timer is genuinely active on this node
      const isResearching = node.classList.contains("active") && !!node.querySelector('.countdown, time, [data-end], .timer');
      if (isResearching && level > 0) {
        level--;
      }
      techSetup.push({ slotNumber, selectedTechId: internalTechId, level });
    }
  });

  // Sort by slot number to ensure consistent comparison
  techSetup.sort((a, b) => a.slotNumber - b.slotNumber);

  return techSetup.length > 0 ? techSetup : null;
}

function scrapeLifeformExperience(sourceDoc?: ParentNode) {
  if (!sourceDoc) {
    const url = window.location.href;
    if (!url.includes("component=lfbonuses")) return null;
  }

  const root = sourceDoc || document;
  const experience: { lifeformId: number, level: number, currentExp: number, nextLevelExp: number }[] = [];
  const items = root.querySelectorAll("lifeform-item");

  items.forEach(item => {
    const icon = item.querySelector(".lifeform-item-icon");
    if (icon) {
      const lfMatch = icon.className.match(/lifeform(\d+)/);
      if (lfMatch) {
        const lifeformId = parseInt(lfMatch[1]);
        let level = 0;
        let currentExp = 0;
        let nextLevelExp = 100;
        let found = false;

        const langLvlPattern = "(?:Level|Stufe|Nivel|Nível|Niveau|Nivå|Livello|Poziom|Stupeň|Seviye|Уровень|Ур\\.?|Szint|Taso|Επίπεδο|Razina|Nivo|Lvl|Lv\\.?)";
        const xpRegex = new RegExp(`${langLvlPattern}\\s+(\\d+):\\s*(\\d+)\\s*\\/\\s*(\\d+)`, "i");
        const lvlRegex = new RegExp(`${langLvlPattern}\\s*(\\d+)`, "i");

        // Primary Source: Try checking .currentlevel first as the cleanest source of the actual level!
        const currentLevelNode = item.querySelector(".currentlevel");
        if (currentLevelNode) {
          const text = currentLevelNode.textContent || "";
          const match = text.match(lvlRegex);
          if (match) {
            level = parseInt(match[1], 10);
            found = true;

            // Now try to get the XP details if possible from xpBar or tooltips to populate progress
            const xpBar = item.querySelector(".xpbar");
            if (xpBar) {
              const tooltipTitle = xpBar.getAttribute("data-tooltip-title") || xpBar.getAttribute("title");
              if (tooltipTitle) {
                const xpMatch = tooltipTitle.match(xpRegex);
                if (xpMatch) {
                  currentExp = parseInt(xpMatch[2], 10);
                  nextLevelExp = parseInt(xpMatch[3], 10);
                }
              }
            }
            if (level >= 100) {
              currentExp = 100;
              nextLevelExp = 100;
            }
          }
        }

        // Fallback 1: Try to find level and experience from xpbar first if it exists (if primary failed)
        if (!found) {
          const xpBar = item.querySelector(".xpbar");
          if (xpBar) {
            const tooltipTitle = xpBar.getAttribute("data-tooltip-title");
            if (tooltipTitle) {
              const xpMatch = tooltipTitle.match(xpRegex);
              if (xpMatch) {
                level = parseInt(xpMatch[1], 10);
                currentExp = parseInt(xpMatch[2], 10);
                nextLevelExp = parseInt(xpMatch[3], 10);
                found = true;
              } else {
                // Try standard OGame max level level parser (e.g. Level 100) or plain level
                const lvlMatch = tooltipTitle.match(lvlRegex);
                if (lvlMatch) {
                  level = parseInt(lvlMatch[1], 10);
                  currentExp = level >= 100 ? 100 : 0;
                  nextLevelExp = level >= 100 ? 100 : 100;
                  found = true;
                }
              }
            }
          }
        }

        // Fallback 2: Try checking any tooltips in the item for "Level X" or localized equivalent
        if (!found) {
          const tooltipElements = item.querySelectorAll("[data-tooltip-title], [title]");
          for (const el of tooltipElements) {
            const title = el.getAttribute("data-tooltip-title") || el.getAttribute("title");
            if (title) {
              const xpMatch = title.match(xpRegex);
              if (xpMatch) {
                level = parseInt(xpMatch[1], 10);
                currentExp = parseInt(xpMatch[2], 10);
                nextLevelExp = parseInt(xpMatch[3], 10);
                found = true;
                break;
              }
              const match = title.match(lvlRegex);
              if (match) {
                level = parseInt(match[1], 10);
                currentExp = level >= 100 ? 100 : 0;
                nextLevelExp = level >= 100 ? 100 : 100;
                found = true;
                break;
              }
            }
          }
        }

        // Fallback 3: Try checking text content of the item itself
        if (!found) {
          const text = item.textContent || "";
          const xpMatch = text.match(xpRegex);
          if (xpMatch) {
            level = parseInt(xpMatch[1], 10);
            currentExp = parseInt(xpMatch[2], 10);
            nextLevelExp = parseInt(xpMatch[3], 10);
            found = true;
          } else {
            const match = text.match(lvlRegex);
            if (match) {
              level = parseInt(match[1], 10);
              currentExp = level >= 100 ? 100 : 0;
              nextLevelExp = level >= 100 ? 100 : 100;
              found = true;
            }
          }
        }

        // Only add if we found a level or if we have at least identified the lifeform
        if (found || lifeformId > 0) {
          experience.push({
            id: lifeformId,
            lifeformId,
            level,
            bonus: Number((level * 0.1).toFixed(1)),
            currentExp,
            nextLevelExp
          } as any);
        }
      }
    }
  });
  return experience.length > 0 ? experience : null;
}

function scrapeLifeformBuildings() {
  const url = window.location.href;
  if (!url.includes("component=lfbuildings")) return null;

  const buildings: { id: number, name: string, level: number }[] = [];
  const buildingNodes = document.querySelectorAll("#technologies li.technology");

  buildingNodes.forEach(node => {
    const techId = parseInt(node.getAttribute("data-technology") || "0");
    const name = node.getAttribute("aria-label") || "Unknown Building";
    const levelNode = node.querySelector(".level");

    if (techId > 0 && levelNode) {
      let level = parseInt(levelNode.getAttribute("data-value") || "0");
      // Only subtract 1 if a construction countdown/timer is genuinely active on this node
      const isUpgrading = node.classList.contains("active") && !!node.querySelector('.countdown, time, [data-end], .timer');
      if (isUpgrading && level > 0) {
        level--;
      }
      buildings.push({ id: techId, name, level });
    }
  });

  return buildings.length > 0 ? buildings : null;
}

function scrapeFacilitiesData() {
  const url = window.location.href;
  if (!url.includes("page=ingame") || !url.includes("component=facilities")) return null;

  const buildings: { id: number, name: string, level: number }[] = [];
  const buildingNodes = document.querySelectorAll("#technologies li.technology");

  buildingNodes.forEach(node => {
    const techId = parseInt(node.getAttribute("data-technology") || "0");
    const name = node.getAttribute("aria-label") || "Unknown Facility";
    const levelNode = node.querySelector(".level");

    if (techId > 0 && levelNode) {
      let level = parseInt(levelNode.getAttribute("data-value") || "0");
      // Only subtract 1 if a construction countdown/timer is genuinely active on this node
      const isUpgrading = node.classList.contains("active") && !!node.querySelector('.countdown, time, [data-end], .timer');
      if (isUpgrading && level > 0) {
        level--;
      }
      buildings.push({ id: techId, name, level });
    }
  });

  return buildings.length > 0 ? buildings : null;
}

function scrapeControlCenterBuildings(): { id: number, name: string, level: number }[] | null {
  const url = window.location.href;
  const isControlCenter = (url.includes("component=orion") && url.includes("tab=controlcenter")) ||
                          !!document.querySelector('#technologies li.technology[data-technology="4001"]');
  if (!isControlCenter) return null;

  const buildings: { id: number, name: string, level: number }[] = [];
  const buildingNodes = document.querySelectorAll("#technologies li.technology");

  buildingNodes.forEach(node => {
    const techId = parseInt(node.getAttribute("data-technology") || "0", 10);
    const name = node.getAttribute("aria-label") || "Unknown Control Centre Building";
    const levelNode = node.querySelector(".level");

    if (techId >= 4001 && techId <= 4007 && levelNode) {
      let level = parseInt(levelNode.getAttribute("data-value") || "0", 10);
      const isUpgrading = node.classList.contains("active") && !!node.querySelector('.countdown, time, [data-end], .timer');
      if (isUpgrading && level > 0) {
        level--;
      }
      buildings.push({ id: techId, name, level });
    }
  });

  return buildings.length > 0 ? buildings : null;
}

function parseResourceElementValue(el: Element | null): number | undefined {
  if (!el) return undefined;

  // 1. Authoritative OGame exact integer attribute (100% locale-independent, never abbreviated)
  const rawAttr = el.getAttribute('data-raw') ?? el.querySelector('[data-raw]')?.getAttribute('data-raw');
  if (rawAttr !== null && rawAttr !== undefined && rawAttr.trim() !== '') {
    const parsedRaw = Number(rawAttr.trim());
    if (Number.isFinite(parsedRaw) && parsedRaw >= 0) {
      return Math.floor(parsedRaw);
    }
  }

  // 2. Fallback: suffix-aware text parser (handles 43.01Bn / 43,01Mrd / 43.0G / 12.5M / 500K / 1.234.567)
  const text = (el.textContent || '').replace(/\u00A0/g, ' ').trim();
  if (!text) return undefined;

  const match = text.match(/^([\d.,\s]+)\s*([a-zA-Z\u0400-\u04FF]+)?$/);
  if (!match) return undefined;

  const numPart = match[1].replace(/\s+/g, '');
  const suffix = (match[2] || '').toLowerCase();

  let multiplier = 1;
  if (suffix) {
    if (suffix === 't' || suffix === 'tr' || suffix === 'tn' || suffix === 'tril') {
      multiplier = 1e12;
    } else if (suffix === 'bn' || suffix === 'b' || suffix === 'g' || suffix === 'mrd' || suffix === 'млрд') {
      multiplier = 1e9;
    } else if (suffix === 'm' || suffix === 'mn' || suffix === 'mio' || suffix === 'млн') {
      multiplier = 1e6;
    } else if (suffix === 'k' || suffix === 'tsd' || suffix === 'тыс') {
      multiplier = 1e3;
    } else {
      // Unknown suffix — refuse to guess rather than corrupt DB with a truncated integer
      return undefined;
    }

    // With an abbreviation suffix, normalize the decimal separator cleanly
    const lastComma = numPart.lastIndexOf(',');
    const lastDot = numPart.lastIndexOf('.');
    let normalized = numPart;
    if (lastComma > lastDot) {
      normalized = numPart.replace(/\./g, '').replace(',', '.');
    } else if (lastDot > lastComma) {
      normalized = numPart.replace(/,/g, '');
    }
    const val = parseFloat(normalized);
    return Number.isFinite(val) && val >= 0 ? Math.floor(val * multiplier) : undefined;
  }

  // Plain integer with thousands separators (e.g. "1.234.567" or "1,234,567")
  const intVal = parseInt(numPart.replace(/[.,]/g, ''), 10);
  return Number.isFinite(intVal) && intVal >= 0 ? intVal : undefined;
}

function scrapeHeaderResources() {
  const metalEl = document.querySelector("#resources_metal");
  const crystalEl = document.querySelector("#resources_crystal");
  const deuteriumEl = document.querySelector("#resources_deuterium");

  return {
    metal: parseResourceElementValue(metalEl),
    crystal: parseResourceElementValue(crystalEl),
    deuterium: parseResourceElementValue(deuteriumEl)
  };
}

function scrapeAndSync() {
  const playerId = getMetaContent("ogame-player-id");
  const playerName = getMetaContent("ogame-player-name");

  if (!playerId || !playerName) return;

  debouncedRefreshAssistantBar(playerId);

  // Scrape Avatar URL
  let avatarUrl = "";
  const avatarEl = document.querySelector("#playerName profile-picture");
  if (avatarEl) {
    const style = window.getComputedStyle(avatarEl);
    const bgImage = style.backgroundImage;
    if (bgImage && bgImage !== 'none') {
      const match = bgImage.match(/url\(["']?(.*?)["']?\)/);
      if (match) avatarUrl = match[1];
    }
  }

  const empire = scrapeEmpireData();
  let planets = scrapePlanetList();

  if ((!planets || planets.length === 0) && !empire) {
    console.warn("OGame Nexus: Skipping sync - no planets in sidebar and no empire view detected.");
    return;
  }

  const hasPlanetList = !!document.querySelectorAll("#planetList .smallplanet").length;

  // If we are on empire page and side planet list is missing, use empire planets as reference
  if ((!planets || planets.length === 0) && empire) {
    planets = empire.planets.map(p => ({
      id: p.id,
      name: p.name || "Unknown",
      coords: p.coords || "",
      type: p.type || "planet",
      lastUpdated: Date.now()
    }));
  }

  // Inject current header resources for the active planet/moon (keeping p.resources in sync)
  const activePlanetId = getActivePlanetId();
  const headerRes = scrapeHeaderResources();
  planets.forEach(p => {
    if (p.id === activePlanetId) {
      const nextRes: any = { ...(p.resources || {}) };
      let hasResUpdate = false;
      if (headerRes.metal !== undefined) { p.metal = headerRes.metal; nextRes.metal = headerRes.metal; hasResUpdate = true; }
      if (headerRes.crystal !== undefined) { p.crystal = headerRes.crystal; nextRes.crystal = headerRes.crystal; hasResUpdate = true; }
      if (headerRes.deuterium !== undefined) { p.deuterium = headerRes.deuterium; nextRes.deuterium = headerRes.deuterium; hasResUpdate = true; }
      if (hasResUpdate) {
        p.resources = nextRes;
      }
    }
  });

  const data = {
    isFullPlanetList: false, // Ordinary page scrapes should never claim to be the full authoritative planet list
    isAuthoritativeServerSync: false,
    account: {
      playerId,
      playerName,
      universe: getMetaContent("ogame-universe") || "unknown",
      universeName: getMetaContent("ogame-universe-name") || "unknown",
      allianceId: getMetaContent("ogame-alliance-id") || undefined,
      allianceName: getMetaContent("ogame-alliance-name") || undefined,
      allianceTag: getMetaContent("ogame-alliance-tag") || undefined,
      avatarUrl: avatarUrl || undefined,
      serverUrl: window.location.origin,
      playerClass: scrapePlayerClass(),
      allianceClass: scrapeAllianceClass(),
      ...scrapeOfficers()
    },
    planets,
    activePlanetId: getActivePlanetId(),
    lifeformId: scrapeLifeformId(),
    activeResearch: scrapeActiveResearch(),
    researches: scrapeResearchLevels() || undefined,
    lifeformSetup: undefined,
    lifeformExperience: window.location.href.includes("component=lfbonuses")
      ? (scrapeLifeformExperience(document) || undefined)
      : undefined,
    lifeformBuildings: undefined,
    overview: scrapeOverviewData(),
    supplies: scrapeSuppliesData(),
    shipyardShips: scrapeShipyardData() || undefined,
    facilities: scrapeFacilitiesData() || undefined,
    controlCenterBuildings: scrapeControlCenterBuildings() || undefined,
    production: scrapeProductionData(),
    empire: empire
  };

  if (window.location.href.includes("component=research")) {
    const activeRes = scrapeActiveResearch();
    chrome.storage.local.set({ [`nexus_active_research_${playerId}`]: activeRes });
  }

  const dataStr = JSON.stringify(data);
  if ((window as any)._lastScrapedDataHash === dataStr) {
    return;
  }
  (window as any)._lastScrapedDataHash = dataStr;

  safeSendMessage({
    type: "SYNC_SESSION",
    data
  });
}

function injectButton() {
  const menuTable = document.querySelector("#menuTable");
  if (!menuTable || document.querySelector("#og-nexus-button-container")) return;

  const li = document.createElement("li");
  li.id = "og-nexus-button-container";

  li.innerHTML = `
    <span class="menu_icon">
        <a id="og-nexus-icon-modal-btn" href="javascript:void(0);" class="tooltipRight js_hideTipOnMobile" target="_self" data-tooltip-title="OGame Nexus Terminal">
            <div class="menuImage" style="background-image: url('${chrome.runtime.getURL("icons/misc/menu-icon-background.png")}'); display: flex; justify-content: center; align-items: center; width: 27px; height: 27px; border-radius: 2px;">
                <img src="${chrome.runtime.getURL("icons/nexus.png")}" class="og-nexus-icon" style="width: 18px; height: 18px;" />
            </div>
        </a>
    </span>
    <a id="og-nexus-text-dashboard-btn" class="menubutton ipiHintable" href="javascript:void(0);" target="_self">
        <span class="textlabel">OGame Nexus</span>
    </a>
  `;

  const modalBtn = li.querySelector("#og-nexus-icon-modal-btn");
  modalBtn?.addEventListener("click", (e) => {
    e.preventDefault();
    toggleNexusModal();
  });

  const dashboardBtn = li.querySelector("#og-nexus-text-dashboard-btn");
  dashboardBtn?.addEventListener("click", (e) => {
    e.preventDefault();
    scrapeAndSync();
    const playerId = getMetaContent("ogame-player-id");
    const universe = getMetaContent("ogame-universe");
    safeSendMessage({
      type: "OPEN_DASHBOARD",
      playerId: playerId || undefined,
      universe: universe || undefined
    });
  });

  menuTable.appendChild(li);
}

async function toggleNexusModal() {
  const existing = document.getElementById('og-nexus-modal-overlay');
  if (existing) {
    existing.remove();
    document.body.classList.remove('og-nexus-modal-open');
    return;
  }

  document.body.classList.add('og-nexus-modal-open');
  safeSendMessage({ type: 'CLOUD_SYNC_ENTRY_CHECK', reason: 'terminal_open' });

  const overlay = document.createElement('div');
  overlay.id = 'og-nexus-modal-overlay';
  overlay.className = 'og-nexus-glass';
  overlay.style.cssText = `
    position: fixed;
    top: 0; left: 0; width: 100%; height: 100%;
    background: rgba(0, 0, 0, 0.4);
    backdrop-filter: blur(8px);
    z-index: 999999;
    display: flex;
    justify-content: center;
    align-items: center;
    animation: nexus-fade-in 0.3s ease-out;
  `;

  const modal = document.createElement('div');
  modal.className = 'og-nexus-modal';
  modal.style.cssText = `
    width: 1150px;
    height: 800px;
    background: linear-gradient(145deg, rgba(20, 25, 35, 0.95), rgba(10, 15, 20, 0.98));
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 20px;
    box-shadow: 0 0 0 1px rgba(0,0,0,0.6), inset 0 1px 0 rgba(255,255,255,0.1), 0 40px 80px -20px rgba(0,0,0,0.9), 0 0 40px rgba(56, 189, 248, 0.1);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    position: relative;
    backdrop-filter: blur(24px);
  `;

  // Particles background for modal
  const particleBg = document.createElement('div');
  particleBg.className = 'og-nexus-modal-particles';
  modal.appendChild(particleBg);

  const header = document.createElement('div');
  header.style.cssText = `
    padding: 24px 32px;
    background: linear-gradient(to bottom, rgba(255,255,255,0.03), transparent);
    border-bottom: 1px solid rgba(255, 255, 255, 0.05);
    display: flex;
    align-items: center;
    justify-content: space-between;
    z-index: 2;
  `;

  const titleGroup = document.createElement('div');
  titleGroup.style.display = 'flex';
  titleGroup.style.alignItems = 'center';
  titleGroup.style.gap = '12px';
  titleGroup.innerHTML = `
    <img src="${chrome.runtime.getURL("icons/nexus.png")}" style="width: 24px; height: 24px;" />
    <span style="font-size: 20px; font-weight: 800; letter-spacing: 1px; color: #f1f5f9; text-shadow: 0 0 10px rgba(255,255,255,0.2);">OGame Nexus Terminal</span>
  `;

  let activeTabId = 'at_a_glance';
  const tabs = document.createElement('div');
  tabs.style.cssText = `display: flex; gap: 12px; margin-left: 40px; flex-grow: 1;`;

  const tabItems = [
    { id: 'analytics', label: 'AT-A-GLANCE', active: true },
    { id: 'todo', label: 'AMORTIZATION TO-DO', active: false },
    { id: 'production_overview', label: 'PRODUCTION', active: false }
  ];

  const contentArea = document.createElement('div');
  contentArea.style.cssText = `flex-grow: 1; padding: 30px; overflow-y: auto; z-index: 2;`;

  tabItems.forEach(t => {
    const tab = document.createElement('div');
    tab.className = `nexus-modal-tab ${t.active ? 'active' : ''}`;
    tab.textContent = t.label;
    tab.style.cssText = `
      cursor: pointer;
      font-size: 12px;
      font-weight: 800;
      color: ${t.active ? '#38bdf8' : '#64748b'};
      padding: 8px 16px;
      border-radius: 8px;
      background: ${t.active ? 'rgba(56, 189, 248, 0.1)' : 'transparent'};
      border: 1px solid ${t.active ? 'rgba(56, 189, 248, 0.2)' : 'transparent'};
      transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
      letter-spacing: 0.5px;
      text-transform: uppercase;
      box-shadow: ${t.active ? '0 0 12px rgba(56, 189, 248, 0.15)' : 'none'};
      text-shadow: ${t.active ? '0 0 8px rgba(56, 189, 248, 0.4)' : 'none'};
    `;
    tab.addEventListener('mouseenter', () => { if (!tab.classList.contains('active')) tab.style.color = '#cbd5e1'; });
    tab.addEventListener('mouseleave', () => { if (!tab.classList.contains('active')) tab.style.color = '#64748b'; });
    tab.addEventListener('click', (ev) => {
      modal.querySelectorAll('.nexus-modal-tab').forEach(el => {
        const e = el as HTMLElement;
        e.classList.remove('active');
        e.style.color = '#64748b';
        e.style.background = 'transparent';
        e.style.border = '1px solid transparent';
        e.style.boxShadow = 'none';
        e.style.textShadow = 'none';
      });
      tab.classList.add('active');
      tab.style.color = '#38bdf8';
      tab.style.background = 'rgba(56, 189, 248, 0.1)';
      tab.style.border = '1px solid rgba(56, 189, 248, 0.2)';
      tab.style.boxShadow = '0 0 12px rgba(56, 189, 248, 0.15)';
      tab.style.textShadow = '0 0 8px rgba(56, 189, 248, 0.4)';
      activeTabId = t.id;
      let tabTicket: OGameRequestGuard.Ticket | undefined;
      try {
        tabTicket = createTicket(ev);
      } catch {}
      renderTabContent(t.id, contentArea, tabTicket);
    });
    tabs.appendChild(tab);
  });

  const rightGroup = document.createElement('div');
  rightGroup.style.cssText = `display: flex; align-items: center; gap: 16px; z-index: 3;`;

  const syncBadge = document.createElement('div');
  syncBadge.id = 'og-nexus-modal-sync-badge';
  syncBadge.className = 'nexus-terminal-sync-btn';
  syncBadge.textContent = 'Game Synced: ...';

  const closeBtn = document.createElement('div');
  closeBtn.innerHTML = '&#x2715;';
  closeBtn.style.cssText = `cursor: pointer; font-size: 20px; color: #94a3b8; transition: color 0.2s; display: flex; align-items: center; justify-content: center;`;
  closeBtn.addEventListener('mouseenter', () => closeBtn.style.color = '#f1f5f9');
  closeBtn.addEventListener('mouseleave', () => closeBtn.style.color = '#94a3b8');

  rightGroup.appendChild(syncBadge);
  rightGroup.appendChild(closeBtn);

  const updateHeaderBadge = async () => {
    if (syncBadge.classList.contains('is-syncing')) return;
    try {
      const res = await chrome.storage.local.get('last_empire_sync_time');
      const timestamp = res.last_empire_sync_time;
      if (timestamp) {
        const diffMin = Math.floor((Date.now() - timestamp) / 60000);
        let timeAgoStr = '';
        if (diffMin < 1) {
          timeAgoStr = 'Just now';
        } else if (diffMin === 1) {
          timeAgoStr = '1m ago';
        } else if (diffMin < 60) {
          timeAgoStr = `${diffMin}m ago`;
        } else {
          const diffHrs = Math.floor(diffMin / 60);
          timeAgoStr = diffHrs === 1 ? '1h ago' : `${diffHrs}h ago`;
        }
        syncBadge.textContent = `Game Synced: ${timeAgoStr}`;
      } else {
        syncBadge.textContent = 'Game Synced: Never';
      }
    } catch (e) {
      syncBadge.textContent = 'Game Synced: Unknown';
    }
  };

  updateHeaderBadge();
  const badgeTimer = setInterval(updateHeaderBadge, 15000);

  const cleanUpModal = () => {
    clearInterval(badgeTimer);
    overlay.remove();
    document.body.classList.remove('og-nexus-modal-open');
  };

  closeBtn.addEventListener('click', cleanUpModal);

  header.appendChild(titleGroup);
  header.appendChild(tabs);
  header.appendChild(rightGroup);
  modal.appendChild(header);
  modal.appendChild(contentArea);
  overlay.appendChild(modal);
  document.body.appendChild(overlay);

  renderTabContent('analytics', contentArea);

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) cleanUpModal();
  });
}

const renderItemColumnCell = (activeItems: any[] | undefined, resourceType: 'metal' | 'crystal' | 'deuterium', baseVal: number, rowColor: string) => {
  if (!activeItems || activeItems.length === 0) {
    return `<td style="padding: 12px 8px; text-align: center; color: #334155; font-weight: 700; border-right: 1px solid rgba(255, 255, 255, 0.015);">-</td>`;
  }

  const now = Date.now();
  const matchingItems: Array<{ item: any; bonusPct: number }> = [];
  let totalBonusPct = 0;

  activeItems.forEach(item => {
    if (item.expiryTimestamp && item.expiryTimestamp <= now) return;

    let affectsResource = false;
    let bonusPct = 0;

    const lookupRef = item.ref || item.itemUuid || (typeof item.id === 'string' ? item.id : undefined);
    let mappedItem: any = findItemByRef(lookupRef);
    if (!mappedItem && item.name) {
      mappedItem = itemsMapping.find(m => m.name.toLowerCase().trim() === item.name.toLowerCase().trim());
    }
    if (!mappedItem && item.name) {
      const cleanName = item.name.toLowerCase().trim();
      mappedItem = itemsMapping.find(m => m.name.toLowerCase().includes(cleanName) || cleanName.includes(m.name.toLowerCase()));
    }

    if (mappedItem) {
      (mappedItem.effects || []).forEach((eff: any) => {
        if (eff.type === 'production' && (eff.resource === resourceType || eff.resource === 'all')) {
          affectsResource = true;
          bonusPct += eff.value / 100;
        }
      });
    }

    if (!affectsResource) {
      const lowerName = (item.name || item.title || '').toLowerCase();
      if (item.type === resourceType || lowerName.includes(resourceType)) {
        let bPct = item.bonus || 0;
        if (bPct === 0) {
          if (lowerName.includes('platinum')) bPct = 0.40;
          else if (lowerName.includes('gold')) bPct = 0.30;
          else if (lowerName.includes('silver')) bPct = 0.20;
          else if (lowerName.includes('bronze')) bPct = 0.10;
        }
        if (bPct > 0) {
          affectsResource = true;
          bonusPct += bPct;
        }
      }
    }

    if (affectsResource) {
      matchingItems.push({
        item: mappedItem || item,
        bonusPct
      });
      totalBonusPct += bonusPct;
    }
  });

  if (matchingItems.length === 0) {
    return `<td style="padding: 12px 8px; text-align: center; color: #334155; font-weight: 700; border-right: 1px solid rgba(255, 255, 255, 0.015);">-</td>`;
  }

  const iconsHtml = matchingItems.map(mi => {
    const name = mi.item.name || mi.item.title || 'Booster';
    const imgPath = mi.item.iconUrl || mi.item.small_image || '';
    const rarityClass = mi.item.rarityClass || (mi.item.rarity ? `r_${mi.item.rarity}` : 'r_common');
    const formattedPct = `+${(mi.bonusPct * 100).toFixed(0)}%`;
    const tooltipText = `${name} (${formattedPct})`;

    if (imgPath) {
      return `
        <a href="javascript:void(0);" class="detail_button active_item ${rarityClass} border3px nexus-tooltip" data-nexus-tooltip="${tooltipText}" style="position: relative; width: 32px; height: 32px; display: inline-block; text-decoration: none; cursor: help; margin: 1px; vertical-align: middle;">
          <img src="${imgPath}" style="width: 100%; height: 100%; object-fit: cover; border-radius: 3px;" />
        </a>
      `;
    } else {
      return `
        <div class="nexus-tooltip" data-nexus-tooltip="${tooltipText}" style="padding: 2px 5px; border-radius: 4px; background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.1); font-size: 9px; font-weight: 800; color: ${rowColor}; cursor: help;">
          ${formattedPct}
        </div>
      `;
    }
  }).join('');

  const totalBonusVal = baseVal * totalBonusPct;

  return `
    <td style="padding: 12px 8px; text-align: center; line-height: 1.35; border-right: 1px solid rgba(255, 255, 255, 0.015); vertical-align: middle;">
      <div style="display: flex; gap: 4px; justify-content: center; align-items: center; margin-bottom: 4px; flex-wrap: wrap;">
        ${iconsHtml}
      </div>
      <div class="og-nexus-value" style="font-size: 9.5px; color: ${rowColor}bb; font-weight: 600; margin-top: 1px;">+${Math.round(totalBonusVal).toLocaleString()}</div>
    </td>
  `;
};

let todoLiveTimer: number | null = null;

function animateProductionTableNumbers(tableWrapper: HTMLElement): void {
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    return;
  }

  interface AnimatedTarget {
    el: HTMLElement;
    prefix: string;
    suffix: string;
    endVal: number;
    startVal: number;
    decimals: number;
    useLocale: boolean;
  }

  const targets: AnimatedTarget[] = [];
  const valueCells = tableWrapper.querySelectorAll<HTMLElement>('.og-nexus-value');

  const collectLeaf = (el: HTMLElement) => {
    const raw = (el.textContent || '').trim();
    if (!raw || raw === '-') return;

    const pctMatch = raw.match(/^(\+?)(\d+(?:\.\d+)?)%$/);
    if (pctMatch) {
      const endVal = parseFloat(pctMatch[2]);
      if (!isNaN(endVal) && endVal > 0) {
        const decimals = pctMatch[2].includes('.') ? pctMatch[2].split('.')[1].length : 0;
        targets.push({
          el,
          prefix: pctMatch[1],
          suffix: '%',
          endVal,
          startVal: endVal * 0.85,
          decimals,
          useLocale: false
        });
      }
      return;
    }

    const intMatch = raw.match(/^(\+?)(\d[\d,.\s\u00a0\u202f]*)$/);
    if (intMatch) {
      const endVal = parseInt(intMatch[2].replace(/[,.\s\u00a0\u202f]/g, ''), 10);
      if (!isNaN(endVal) && endVal > 0) {
        targets.push({
          el,
          prefix: intMatch[1],
          suffix: '',
          endVal,
          startVal: Math.floor(endVal * 0.88),
          decimals: 0,
          useLocale: true
        });
      }
    }
  };

  valueCells.forEach((cell) => {
    cell.classList.add('nexus-prod-sync-flash');
    if (cell.children.length === 0) {
      collectLeaf(cell);
    } else {
      cell.querySelectorAll<HTMLElement>('div, span').forEach((child) => {
        if (child.children.length === 0) {
          collectLeaf(child);
        }
      });
    }
  });

  if (targets.length === 0) return;

  targets.forEach((t) => {
    t.el.style.fontVariantNumeric = 'tabular-nums';
  });

  const durationMs = 650;
  const startTime = performance.now();

  const step = (now: number) => {
    if (!tableWrapper.isConnected) return;
    const rawT = Math.min(1, (now - startTime) / durationMs);
    const eased = 1 - Math.pow(1 - rawT, 3); // cubic ease-out

    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      const cur = rawT >= 1 ? t.endVal : t.startVal + (t.endVal - t.startVal) * eased;
      const formatted = t.useLocale
        ? Math.round(cur).toLocaleString()
        : cur.toFixed(t.decimals);
      t.el.textContent = `${t.prefix}${formatted}${t.suffix}`;
    }

    if (rawT < 1) {
      requestAnimationFrame(step);
    }
  };

  requestAnimationFrame(step);
}

async function renderTabContent(
  tabId: string,
  container: HTMLElement,
  ticket?: OGameRequestGuard.Ticket,
  options?: { animateNumbers?: boolean }
) {
  if (todoLiveTimer) {
    window.clearInterval(todoLiveTimer);
    todoLiveTimer = null;
  }
  container.innerHTML = '';
  container.style.animation = 'nexus-fade-in 0.2s ease-out';

  const metaElement = document.querySelector('meta[name="ogame-player-id"]');
  const playerId = metaElement ? metaElement.getAttribute('content') : "";

  if (tabId === 'analytics') {
    // Basic loading state
    container.innerHTML = `
      <div style="display: flex; justify-content: center; align-items: center; height: 100%;">
        <div class="og-nexus-loading-spinner" style="border: 4px solid rgba(255,255,255,0.1); border-top-color: #38bdf8; border-radius: 50%; width: 40px; height: 40px; animation: spin 1s linear infinite;"></div>
      </div>
    `;

    const universe = document.querySelector('meta[name="ogame-universe"]')?.getAttribute("content") || "unknown";
    chrome.runtime.sendMessage({ type: "GET_ALL_ANALYTICS", playerId, universe }, (response) => {
      if (response && response.success) {
        renderAnalyticsTab(
          container,
          response.expeditions,
          response.lifeforms || [],
          response.combats || [],
          response.debrisHarvests || [],
          response.anomalyMissions || [],
          {
            playerId: response.playerId || playerId || '',
            playerName: response.playerName || document.querySelector('meta[name="ogame-player-name"]')?.getAttribute('content')?.trim() || '',
            ownedPlanetCoords: response.ownedPlanetCoords || [],
            rates: response.rates
          }
        );
      } else {
        container.innerHTML = `<div style="color: #ef4444;">Failed to load analytics: ${response?.error || 'Unknown error'}</div>`;
      }
    });
  } else if (tabId === 'todo') {
    const heading = document.createElement('h2');
    heading.textContent = 'Amortization To-Do Queue';
    heading.style.cssText = `font-size: 24px; color: #fff; margin-bottom: 8px; font-weight: 800;`;
    container.appendChild(heading);

    const sub = document.createElement('p');
    sub.textContent = 'List of your personal, saved, to-do amortization projects.';
    sub.style.cssText = `color: #64748b; font-size: 14px; margin-bottom: 30px;`;
    container.appendChild(sub);

    // Fetch from background/DB
    chrome.runtime.sendMessage({ type: "GET_AMORTIZATION_TODOS", playerId }, async (response) => {
      const todos = response?.todos || [];

      if (todos.length === 0) {
        const empty = document.createElement('div');
        empty.style.cssText = `height: 300px; display: flex; flex-direction: column; justify-content: center; align-items: center; background: rgba(255,255,255,0.02); border: 2px dashed rgba(255,255,255,0.05); border-radius: 12px;`;
        empty.innerHTML = `
          <div style="font-size: 40px; margin-bottom: 10px; filter: grayscale(1) opacity(0.5);">📋</div>
          <div style="color: #475569; font-weight: 600;">No projects in your To-Do list yet.</div>
          <div style="color: #334155; font-size: 12px; margin-top: 4px;">Add projects from the Amortization menu to see them here.</div>
        `;
        container.appendChild(empty);
      } else {
        let queueData = await getStoredProductionQueue(playerId || undefined);
        if (!queueData || !queueData.lastUpdated) {
          const fresh = await fetchEmpireProductionQueue(playerId || undefined, true, ticket);
          if (fresh) queueData = fresh;
        }

        const queueItems = queueData?.items || [];
        const offset = queueData?.serverTimeOffset || 0;

        const formatCountdown = (ms: number): string => {
          if (ms <= 0) return '0s';
          const totalSec = Math.floor(ms / 1000);
          const d = Math.floor(totalSec / 86400);
          const h = Math.floor((totalSec % 86400) / 3600);
          const m = Math.floor((totalSec % 3600) / 60);
          const s = totalSec % 60;
          if (d > 0) return `${d}d ${h}h`;
          if (h > 0) return `${h}h ${m}m ${s}s`;
          if (m > 0) return `${m}m ${s}s`;
          return `${s}s`;
        };

        const list = document.createElement('div');
        list.style.cssText = `display: flex; flex-direction: column; gap: 16px;`;

        todos.forEach((item: any) => {
          const card = document.createElement('div');
          card.className = 'nexus-todo-card';
          const getBorderColor = (typeStr: string, name: string) => {
            const lowName = name.toLowerCase();
            if (typeStr === 'Mines' || lowName.includes('mine')) return '#E6953C';
            if (typeStr === 'LifeformExpeditionResearches' || lowName.includes('sensor')) return '#22C55E';
            if (typeStr === 'PlasmaTechnology') return '#33B6D3';
            return '#3498db'; // Default blue for other LF techs/buildings
          };

          const fallbackIconMapper = (item: any) => {
            if (item.icon) return item.icon;
            const lowName = (item.name || '').toLowerCase();
            if (lowName.includes('metal mine')) return 'icons/resources/metal_mine_large.jpg';
            if (lowName.includes('crystal mine')) return 'icons/resources/crystal_mine_large.jpg';
            if (lowName.includes('deuterium mine')) return 'icons/resources/deuterium_mine_large.jpg';
            if (lowName.includes('plasma technology')) return 'icons/research/plasma-tech-research-large.jpg';

            // Lifeform Techs
            if (lowName.includes('automated transport')) return 'icons/lifeforms/mechas-tech-t6-large.jpg';
            if (lowName.includes('enhanced sensor')) return 'icons/lifeforms/kaelesh-tech-t5-large.jpg';
            if (lowName.includes('high-performance extractors')) return 'icons/lifeforms/humans-tech-t2-large.jpg';
            if (lowName.includes('acoustic scanning')) return 'icons/lifeforms/rocktal-tech-t2-large.jpg';

            // Lifeform Buildings
            if (lowName.includes('metropolis')) return 'icons/lifeforms/humans-building-11-large.jpg';
            if (lowName.includes('chip mass production')) return 'icons/lifeforms/mechas-building-11-large.jpg';
            if (lowName.includes('high-performance transformer')) return 'icons/lifeforms/mechas-building-7-large.jpg';
            if (lowName.includes('mineral research centre')) return 'icons/lifeforms/rocktal-building-11-large.jpg';

            return 'icons/misc/technology.png';
          };

          const borderColor = getBorderColor(item.type, item.name);
          const iconUrl = fallbackIconMapper(item);

          const ongoingQueue = findMatchingQueueItem(item, queueItems, item.coords);
          const currentServerTime = Date.now() + offset;
          const remainingMs = ongoingQueue && ongoingQueue.endTimestamp > 0 ? Math.max(0, ongoingQueue.endTimestamp - currentServerTime) : 0;
          const remainingTimeStr = ongoingQueue && ongoingQueue.endTimestamp > 0 ? formatCountdown(remainingMs) : '';

          const ongoingBadgeHtml = ongoingQueue ? `
            <div class="todo-ongoing-badge" style="
              display: inline-flex;
              align-items: center;
              gap: 4px;
              background: linear-gradient(135deg, rgba(245, 158, 11, 0.22) 0%, rgba(217, 119, 6, 0.12) 100%);
              border: 1px solid rgba(245, 158, 11, 0.45);
              box-shadow: 0 0 8px rgba(245, 158, 11, 0.2);
              padding: 2px 7px;
              border-radius: 5px;
              font-size: 10px;
              font-weight: 800;
              color: #fbbf24;
              letter-spacing: 0.02em;
              vertical-align: middle;
            ">
              <span style="
                width: 5px;
                height: 5px;
                border-radius: 50%;
                background: #f59e0b;
                box-shadow: 0 0 5px #f59e0b;
                display: inline-block;
                animation: ogNexusPulse 1.5s infinite;
              "></span>
              <span>ONGOING</span>
              <span class="nexus-todo-countdown-timer" data-end-ts="${ongoingQueue.endTimestamp}" style="opacity: 0.9; font-size: 9.5px; font-family: monospace; margin-left: 2px;">
                (${remainingTimeStr})
              </span>
            </div>
          ` : '';

          card.style.cssText = `
            background: rgba(30, 41, 59, 0.4);
            border: 1px solid rgba(255, 255, 255, 0.06);
            border-left: 4px solid ${borderColor};
            border-radius: 8px;
            padding: 16px 20px;
            display: flex;
            align-items: center;
            gap: 20px;
            transition: all 0.2s ease;
          `;

          const planetInfo = document.createElement('div');
          planetInfo.style.cssText = `display: flex; flex-direction: column; align-items: center; width: 64px; gap: 6px; flex-shrink: 0;`;
          planetInfo.innerHTML = `
            <div style="position: relative; width: 44px; height: 44px;">
              <div style="width: 44px; height: 44px; background: rgba(0,0,0,0.3); border-radius: 10px; display: flex; align-items: center; justify-content: center; overflow: hidden; border: 1px solid rgba(255,255,255,0.1);">
                <img src="${chrome.runtime.getURL(iconUrl)}" style="width: 100%; height: 100%; object-fit: cover;" />
              </div>
              <div style="position: absolute; right: -2px; bottom: -2px; width: 18px; height: 18px; border-radius: 50%; border: 2px solid rgba(15, 23, 42, 1); overflow: hidden; background: #000; box-shadow: 0 4px 8px rgba(0,0,0,0.5); z-index: 5;">
                <img src="${item.planetImg || chrome.runtime.getURL('icons/misc/technology.png')}" style="width: 100%; height: 100%; object-fit: cover;" />
              </div>
            </div>
            <span style="font-size: 9px; color: #64748b; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; width: 64px; font-weight: 800; letter-spacing: 0.8px; text-transform: uppercase; margin-top: 10px; display: block;">${item.planetName || 'Empire'}</span>
          `;

          const info = document.createElement('div');
          info.style.cssText = `flex-grow: 1; min-width: 0;`;
          info.innerHTML = `
            <div style="font-size: 16px; font-weight: 800; color: #f1f5f9; margin-bottom: 4px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
              <span style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 300px;">${item.name}</span>
              <span style="font-size: 11px; background: rgba(52, 152, 219, 0.15); color: #3498db; padding: 2px 8px; border-radius: 99px; flex-shrink: 0;">Lv.${item.targetLevel}</span>
              ${ongoingBadgeHtml}
            </div>
            <div style="color: #64748b; font-size: 12px; display: flex; gap: 16px;">
              <span>Coords: <b style="color: #94a3b8">${item.coords || 'Empire'}</b></span>
              <span>Payback Time: <b style="color: #22c55e">${item.roiDays}d</b></span>
            </div>
          `;

          const costs = document.createElement('div');
          costs.style.cssText = `display: flex; gap: 12px;`;

          const formatAmount = (num: number) => {
            const abs = Math.abs(num);
            if (abs >= 1000000000) return (num / 1000000000).toFixed(2) + 'B';
            if (abs >= 1000000) return (num / 1000000).toFixed(1) + 'M';
            if (abs >= 1000) return (num / 1000).toFixed(1) + 'K';
            return Math.floor(num).toString();
          };

          const createCost = (val: number, icon: string, color: string) => {
            if (!val) return '';
            return `
              <div style="display: flex; align-items: center; gap: 6px; background: rgba(0,0,0,0.2); padding: 4px 10px; border-radius: 6px; border: 1px solid rgba(255,255,255,0.03);">
                <img src="${chrome.runtime.getURL(icon)}" style="width: 14px; height: 14px;" />
                <span style="font-size: 12px; font-weight: 700; color: ${color};">${formatAmount(val)}</span>
              </div>
            `;
          };

          costs.innerHTML =
            createCost(item.cost.metal, 'icons/resources/metal-icon-medium.jpg', '#E6953C') +
            createCost(item.cost.crystal, 'icons/resources/crystal-icon-medium.jpg', '#33B6D3') +
            createCost(item.cost.deuterium, 'icons/resources/deuterium-icon-medium.jpg', '#22C55E');

          const actions = document.createElement('div');
          const delBtn = document.createElement('div');
          delBtn.innerHTML = '&#x1F5D1;';
          delBtn.style.cssText = `cursor: pointer; filter: grayscale(1) invert(0.5); font-size: 18px; transition: all 0.2s;`;
          delBtn.addEventListener('click', () => {
            chrome.runtime.sendMessage({ type: "REMOVE_AMORTIZATION_TODO", id: item.id }, () => renderTabContent('todo', container));
          });
          actions.appendChild(delBtn);

          card.appendChild(planetInfo);
          card.appendChild(info);
          card.appendChild(costs);
          card.appendChild(actions);
          list.appendChild(card);
        });
        container.appendChild(list);

        // Start live ticking countdown (updates every second)
        todoLiveTimer = window.setInterval(() => {
          if (!document.contains(container)) {
            if (todoLiveTimer) {
              window.clearInterval(todoLiveTimer);
              todoLiveTimer = null;
            }
            return;
          }

          const now = Date.now() + offset;
          const timers = container.querySelectorAll<HTMLElement>('.nexus-todo-countdown-timer[data-end-ts]');
          timers.forEach(timerSpan => {
            const endTs = parseInt(timerSpan.getAttribute('data-end-ts') || '0', 10);
            if (endTs > 0) {
              const rem = Math.max(0, endTs - now);
              if (rem <= 0) {
                timerSpan.textContent = '(Completed)';
              } else {
                timerSpan.textContent = `(${formatCountdown(rem)})`;
              }
            }
          });
        }, 1000);
      }
    });

  } else if (tabId === 'production_overview') {
    const heading = document.createElement('h2');
    heading.textContent = 'Production';
    heading.style.cssText = `font-size: 24px; color: #fff; margin-bottom: 8px; font-weight: 800;`;
    container.appendChild(heading);

    const sub = document.createElement('p');
    sub.innerHTML = 'Detailed breakdown of daily base production and active bonuses across your empire.';
    sub.style.cssText = `color: #64748b; font-size: 14px; margin-bottom: 30px;`;
    container.appendChild(sub);

    const spinner = document.createElement('div');
    spinner.style.cssText = `display: flex; justify-content: center; align-items: center; height: 300px;`;
    spinner.innerHTML = `
      <div class="og-nexus-loading-spinner" style="border: 4px solid rgba(255,255,255,0.1); border-top-color: #38bdf8; border-radius: 50%; width: 40px; height: 40px; animation: spin 1s linear infinite;"></div>
    `;
    container.appendChild(spinner);

    chrome.runtime.sendMessage({ type: "GET_EMPIRE_PRODUCTION_DATA", playerId }, (response) => {
      spinner.remove();
      if (!response || !response.success) {
        const err = document.createElement('div');
        err.style.cssText = `color: #ef4444; padding: 20px; text-align: center;`;
        err.textContent = `Failed to retrieve empire production data: ${response?.error || 'Unknown error'}`;
        container.appendChild(err);
        return;
      }

      const { planets: allPlanets, account } = response;
      const planets = (allPlanets || []).filter((p: any) => p.type !== 'moon');
      if (planets.length === 0) {
        const empty = document.createElement('div');
        empty.style.cssText = `padding: 40px; text-align: center; color: #64748b;`;
        empty.textContent = 'No planets found. Please perform a game sync first.';
        container.appendChild(empty);
        return;
      }

      const universeSpeed = account?.universeSpeed || 1;
      const playerClass = account?.playerClass || 0;
      const geologistBonus = account?.hasGeologist ? 0.1 : 0;
      const staffBonus = (account?.hasCommander && account?.hasAdmiral && account?.hasEngineer && account?.hasGeologist && account?.hasTechnocrat) ? 0.02 : 0;
      const allyTraderBonus = account?.allianceClass === 2 ? 0.05 : 0;
      const plasmaLevel = account?.researches?.find((r: any) => r.id === 122)?.level || 0;

      const plasmaMetal = plasmaLevel * 0.01;
      const plasmaCrystal = plasmaLevel * (0.66 / 100);
      const plasmaDeut = plasmaLevel * (0.33 / 100);

      let globalEuroMetal = 0;
      let globalEuroCrystal = 0;
      let globalEuroDeut = 0;

      const collectorClassBoost = playerClass === 1 ? getCollectorClassBoost({ account, planets }) : 0;
      const effectiveCollectorFactor = playerClass === 1 ? (1.5 + 0.5 * collectorClassBoost) : 1.0;
      const crawlerCapacityMult = (playerClass === 1 && account?.hasGeologist) ? 8.8 : 8.0;

      planets.forEach((p: any) => {
        const techMult = getPlanetTechMultiplier(p, account);
        p.lifeformSetup?.forEach((t: any) => {
          const level = t.level || 0;
          const entry = getAmortizationEntry(t);
          if (entry && entry.effect && (entry.effect as any).target === 'global') {
            // Rock'tal Collector Enhancement (id 70) boosts class bonus specifically
            if (entry.id === 70) return;
            const val = (entry.effect as any).value * level * techMult;
            if ((entry.effect as any).type === 'metal') globalEuroMetal += val;
            if ((entry.effect as any).type === 'crystal') globalEuroCrystal += val;
            if ((entry.effect as any).type === 'deuterium') globalEuroDeut += val;
            if ((entry.effect as any).type === 'all') {
              globalEuroMetal += val;
              globalEuroCrystal += val;
              globalEuroDeut += val;
            }
          }
        });
      });

      const planetCount = planets.length || 1;
      const avgMetalMine = (planets.reduce((sum: number, p: any) => sum + (p.metalMine || 0), 0) / planetCount).toFixed(1).replace(/\.0$/, '');
      const avgCrystalMine = (planets.reduce((sum: number, p: any) => sum + (p.crystalMine || 0), 0) / planetCount).toFixed(1).replace(/\.0$/, '');
      const avgDeutMine = (planets.reduce((sum: number, p: any) => sum + (p.deuteriumMine || 0), 0) / planetCount).toFixed(1).replace(/\.0$/, '');

      const totals = {
        metal: { base: 0, lfb: 0, lfr: 0, plasma: 0, crawlers: 0, items: 0, staff: 0, class: 0, total: 0 },
        crystal: { base: 0, lfb: 0, lfr: 0, plasma: 0, crawlers: 0, items: 0, staff: 0, class: 0, total: 0 },
        deuterium: { base: 0, lfb: 0, lfr: 0, plasma: 0, crawlers: 0, items: 0, staff: 0, class: 0, total: 0 }
      };
      const tableWrapper = document.createElement('div');
      tableWrapper.className = 'nexus-prod-wrapper';

      let tableHtml = `
        <table class="nexus-prod-table">
          <thead class="nexus-prod-thead">
            <tr>
              <th class="nexus-prod-th" style="text-align: center; width: 165px;">Planet</th>
              <th class="nexus-prod-th nexus-tooltip" data-nexus-tooltip="Resource Mine Levels" style="width: 48px; text-align: center;">
                <div style="display: flex; align-items: center; justify-content: center; width: 100%;">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#cbd5e1" stroke-width="2.5"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path><polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline><line x1="12" y1="22.08" x2="12" y2="12"></line></svg>
                </div>
              </th>
              <th class="nexus-prod-th nexus-tooltip" data-nexus-tooltip="Base / Day" style="width: 100px; text-align: center;">
                <div style="display: flex; align-items: center; justify-content: center; width: 100%;">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#cbd5e1" stroke-width="2.5"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
                </div>
              </th>
              <th class="nexus-prod-th nexus-tooltip" data-nexus-tooltip="Lifeform Buildings" style="width: 110px; text-align: center;">
                <div style="display: flex; align-items: center; justify-content: center; width: 100%;">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2.5"><rect x="3" y="3" width="7" height="9"></rect><rect x="14" y="3" width="7" height="5"></rect><rect x="14" y="12" width="7" height="9"></rect><rect x="3" y="16" width="7" height="5"></rect></svg>
                </div>
              </th>
              <th class="nexus-prod-th nexus-tooltip" data-nexus-tooltip="Lifeform Research" style="width: 110px; text-align: center;">
                <div style="display: flex; align-items: center; justify-content: center; width: 100%;">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#c084fc" stroke-width="2.5"><path d="M6 3h12M12 3v11M9 11h6M4 21h16c0-2-3-8-4-8H8c-1 0-4 6-4 8z"></path></svg>
                </div>
              </th>
              <th class="nexus-prod-th nexus-tooltip" data-nexus-tooltip="Plasma Technology" style="width: 95px; text-align: center;">
                <div style="display: flex; align-items: center; justify-content: center; width: 100%;">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#f472b6" stroke-width="2.5"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg>
                </div>
              </th>
              <th class="nexus-prod-th nexus-tooltip" data-nexus-tooltip="Crawlers (Max 50% mine production bonus)" style="width: 115px; text-align: center;">
                <div style="display: flex; align-items: center; justify-content: center; width: 100%;">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#fbbf24" stroke-width="2.5"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06-.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06-.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
                </div>
              </th>
              <th class="nexus-prod-th nexus-tooltip" data-nexus-tooltip="Items" style="width: 95px; text-align: center;">
                <div style="display: flex; align-items: center; justify-content: center; width: 100%;">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#34d399" stroke-width="2.5"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
                </div>
              </th>
              <th class="nexus-prod-th nexus-tooltip" data-nexus-tooltip="Staff" style="width: 95px; text-align: center;">
                <div style="display: flex; align-items: center; justify-content: center; width: 100%;">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#22d3ee" stroke-width="2.5"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path></svg>
                </div>
              </th>
              <th class="nexus-prod-th nexus-tooltip" data-nexus-tooltip="Class" style="width: 95px; text-align: center;">
                <div style="display: flex; align-items: center; justify-content: center; width: 100%;">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#fb923c" stroke-width="2.5"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>
                </div>
              </th>
              <th class="nexus-prod-th nexus-tooltip" data-nexus-tooltip="Total / Day" style="width: 130px; color: #00e5ff; font-weight: 900; text-align: center;">
                <div style="display: flex; align-items: center; justify-content: center; width: 100%;">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#00e5ff" stroke-width="3" style="filter: drop-shadow(0 0 4px #00e5ff);"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
                </div>
              </th>
            </tr>
          </thead>
          <tbody>
      `;

      let planetRowsHtml = '';

      planets.forEach((p: any) => {
        const m = p.metalMine || 0;
        const c = p.crystalMine || 0;
        const d = p.deuteriumMine || 0;
        const temp = p.tempMax || 20;

        let slot = 0;
        try { slot = parseInt(p.coords.split(':')[2]); } catch (e) { }
        let metalPosFactor = 1;
        if (slot === 6 || slot === 10) metalPosFactor = 1.17;
        else if (slot === 7 || slot === 9) metalPosFactor = 1.23;
        else if (slot === 8) metalPosFactor = 1.35;

        let crystalPosFactor = 1;
        if (slot === 1) crystalPosFactor = 1.4;
        else if (slot === 2) crystalPosFactor = 1.3;
        else if (slot === 3) crystalPosFactor = 1.2;

        const prodSettings = p.productionSettings || {};
        const metalMineSettingsFactor = (prodSettings.metalMine !== undefined ? prodSettings.metalMine : 100) / 100;
        const crystalMineSettingsFactor = (prodSettings.crystalMine !== undefined ? prodSettings.crystalMine : 100) / 100;
        const deuteriumMineSettingsFactor = (prodSettings.deuteriumMine !== undefined ? prodSettings.deuteriumMine : 100) / 100;
        const fusionReactorSettingsFactor = (prodSettings.fusionReactor !== undefined ? prodSettings.fusionReactor : 100) / 100;
        const crawlersSettingsFactor = (prodSettings.crawlers !== undefined ? prodSettings.crawlers : (playerClass === 1 ? 150 : 100)) / 100;

        const baseMetalHourly = Math.floor(30 * m * Math.pow(1.1, m) * universeSpeed * metalPosFactor * metalMineSettingsFactor);
        const baseCrystalHourly = Math.floor(20 * c * Math.pow(1.1, c) * universeSpeed * crystalPosFactor * crystalMineSettingsFactor);
        const baseDeutHourly = Math.floor(10 * d * Math.pow(1.1, d) * (1.44 - 0.004 * temp) * universeSpeed * deuteriumMineSettingsFactor);

        // LF Buildings
        let lfbMetal = 0, lfbCrystal = 0, lfbDeut = 0;
        const activePrefix = p.lifeformId ? `1${p.lifeformId}` : null;
        p.lifeformBuildings?.forEach((b: any) => {
          if (activePrefix && !b.id.toString().startsWith(activePrefix)) return;
          if (b.id === 12106) lfbMetal += b.level * 0.02;
          if (b.id === 12109) lfbCrystal += b.level * 0.02;
          if (b.id === 12110) lfbDeut += b.level * 0.02;
          if (b.id === 13110) lfbDeut += b.level * 0.02;
          if (b.id === 11106) lfbMetal += b.level * 0.015;
          if (b.id === 11108) { lfbCrystal += b.level * 0.015; lfbDeut += b.level * 0.01; }
        });

        // Crawlers (canonical OGame formula + 50% hard cap)
        const bonusPerCrawler = 0.0002 * effectiveCollectorFactor * crawlersSettingsFactor;
        const mineCapacity = Math.floor((m + c + d) * crawlerCapacityMult);
        const capCrawlers = bonusPerCrawler > 0 ? Math.ceil(0.50 / bonusPerCrawler) : mineCapacity;
        const maxUsableCrawlers = Math.min(mineCapacity, capCrawlers);
        const currentCrawlers = p.ships?.[217] ?? (p.ships as any)?.[`217`] ?? p.crawlers ?? 0;
        const activeCrawlers = Math.min(currentCrawlers, maxUsableCrawlers);
        const crawlerBonus = Math.min(0.50, activeCrawlers * bonusPerCrawler);

        // Boosters/Items
        const dynamicBoosters = getProductionBoosters(p.activeItems);
        const boosterMetal = dynamicBoosters.metal;
        const boosterCrystal = dynamicBoosters.crystal;
        const boosterDeut = dynamicBoosters.deuterium;

        // Class
        let classMetal = 0, classCrystal = 0, classDeut = 0;
        if (playerClass === 1) {
          const classMineBonus = 0.25 * (1 + collectorClassBoost);
          classMetal = classMineBonus; classCrystal = classMineBonus; classDeut = classMineBonus;
        }

        // Flat Basic Income (includes planet slot position bonus)
        const flatMHourly = p.baseProduction?.metal ?? Math.floor(30 * universeSpeed * metalPosFactor);
        const flatCHourly = p.baseProduction?.crystal ?? Math.floor(15 * universeSpeed * crystalPosFactor);

        const fusionLevel = p.fusionReactor || 0;
        const fusionHourlyConsumption = Math.floor(10 * universeSpeed * fusionLevel * Math.pow(1.1, fusionLevel) * fusionReactorSettingsFactor);

        const multM = 1 + lfbMetal + globalEuroMetal + plasmaMetal + crawlerBonus + boosterMetal + geologistBonus + staffBonus + classMetal + allyTraderBonus;
        const multC = 1 + lfbCrystal + globalEuroCrystal + plasmaCrystal + crawlerBonus + boosterCrystal + geologistBonus + staffBonus + classCrystal + allyTraderBonus;
        const multD = 1 + lfbDeut + globalEuroDeut + plasmaDeut + crawlerBonus + boosterDeut + geologistBonus + staffBonus + classDeut + allyTraderBonus;

        const hasServerProd = Boolean(p.production && (Number(p.production.metal) > 0 || Number(p.production.crystal) > 0 || Number(p.production.deuterium) > 0));

        let baseM = baseMetalHourly * 24;
        let baseC = baseCrystalHourly * 24;
        let baseD = baseDeutHourly * 24;
        let totM = Math.floor((baseMetalHourly * multM) + flatMHourly) * 24;
        let totC = Math.floor((baseCrystalHourly * multC) + flatCHourly) * 24;
        let totD = Math.floor((baseDeutHourly * multD) - fusionHourlyConsumption) * 24;

        if (hasServerProd) {
          const srvM = Number(p.production.metal) || 0;
          const srvC = Number(p.production.crystal) || 0;
          const srvD = Number(p.production.deuterium) || 0;

          // Authoritative server daily totals (full float precision — matches OGame Complete Resource Package 1:1)
          totM = srvM * 24;
          totC = srvC * 24;
          totD = srvD * 24;

          // Auto-reconcile breakdown base when energy deficit, mine slider (<100%), or unvisited planet temperature applies
          const formMineM = baseMetalHourly * multM;
          const srvMineM = Math.max(0, srvM - flatMHourly);
          if (formMineM > 0 && srvMineM < formMineM * 0.995) {
            baseM = baseMetalHourly * Math.max(0, Math.min(1, srvMineM / formMineM)) * 24;
          }
          const formMineC = baseCrystalHourly * multC;
          const srvMineC = Math.max(0, srvC - flatCHourly);
          if (formMineC > 0 && srvMineC < formMineC * 0.995) {
            baseC = baseCrystalHourly * Math.max(0, Math.min(1, srvMineC / formMineC)) * 24;
          }
          const formGrossD = baseDeutHourly * multD;
          const srvGrossD = Math.max(0, srvD + fusionHourlyConsumption);
          if (multD > 0 && formGrossD > 0 && Math.abs(srvGrossD - formGrossD) / formGrossD > 0.005) {
            baseD = (srvGrossD / multD) * 24;
          }
        }

        // Accumulate empire totals
        totals.metal.base += baseM;
        totals.metal.lfb += baseM * lfbMetal;
        totals.metal.lfr += baseM * globalEuroMetal;
        totals.metal.plasma += baseM * plasmaMetal;
        totals.metal.crawlers += baseM * crawlerBonus;
        totals.metal.items += baseM * boosterMetal;
        totals.metal.staff += baseM * (geologistBonus + staffBonus);
        totals.metal.class += baseM * (classMetal + allyTraderBonus);
        totals.metal.total += totM;

        totals.crystal.base += baseC;
        totals.crystal.lfb += baseC * lfbCrystal;
        totals.crystal.lfr += baseC * globalEuroCrystal;
        totals.crystal.plasma += baseC * plasmaCrystal;
        totals.crystal.crawlers += baseC * crawlerBonus;
        totals.crystal.items += baseC * boosterCrystal;
        totals.crystal.staff += baseC * (geologistBonus + staffBonus);
        totals.crystal.class += baseC * (classCrystal + allyTraderBonus);
        totals.crystal.total += totC;

        totals.deuterium.base += baseD;
        totals.deuterium.lfb += baseD * lfbDeut;
        totals.deuterium.lfr += baseD * globalEuroDeut;
        totals.deuterium.plasma += baseD * plasmaDeut;
        totals.deuterium.crawlers += baseD * crawlerBonus;
        totals.deuterium.items += baseD * boosterDeut;
        totals.deuterium.staff += baseD * (geologistBonus + staffBonus);
        totals.deuterium.class += baseD * (classDeut + allyTraderBonus);
        totals.deuterium.total += totD;

        const renderBonusCell = (baseVal: number, pct: number, rowColor: string, badgeColor: string = "", extraText: string = "") => {
          if (pct <= 0) return `<td style="padding: 12px 8px; text-align: center; color: #334155; font-weight: 700; border-right: 1px solid rgba(255, 255, 255, 0.015);">-</td>`;
          const val = baseVal * pct;
          const formattedExtra = extraText ? `<div style="display: inline-block; font-size: 8.5px; color: ${badgeColor}; font-weight: 800; text-transform: uppercase; background: ${badgeColor}12; border: 1px solid ${badgeColor}40; padding: 1.5px 5.5px; border-radius: 4px; margin-top: 2.5px; text-shadow: 0 0 2px ${badgeColor}60;">${extraText}</div>` : "";
          return `
            <td style="padding: 12px 8px; text-align: center; line-height: 1.35; border-right: 1px solid rgba(255, 255, 255, 0.015);">
              <div style="color: ${rowColor}; font-weight: 800; font-size: 12px; text-shadow: 0 0 8px ${rowColor}20;">+${(pct * 100).toFixed(1)}%</div>
              ${formattedExtra}
              <div class="og-nexus-value" style="font-size: 10px; color: ${rowColor}bb; font-weight: 600; margin-top: 1px;">+${Math.round(val).toLocaleString()}</div>
            </td>
          `;
        };

        const crawlerSubtext = activeCrawlers > 0 ? (crawlerBonus >= 0.50 ? `${activeCrawlers} cr (MAX 50%)` : (crawlersSettingsFactor !== 1 ? `${activeCrawlers} cr (${Math.round(crawlersSettingsFactor * 100)}%)` : `${activeCrawlers} cr`)) : "";
        const pImgUrl = p.imgUrl || chrome.runtime.getURL('icons/resources/metal_mine_large.jpg');

        planetRowsHtml += `
          <!-- Metal Row -->
          <tr class="nexus-prod-row">
            <td rowspan="3" class="nexus-prod-planet-cell">
              <div class="nexus-prod-planet-bg" style="background-image: url('${pImgUrl}');"></div>
              <div class="nexus-prod-planet-overlay"></div>
              <div style="position: absolute; left: 0; top: 0; bottom: 0; width: 3px; background: #38bdf8; box-shadow: 0 0 8px #38bdf8; z-index: 3;"></div>
              <div style="position: relative; z-index: 3; padding: 22px 14px; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; gap: 6px;">
                <span style="font-weight: 900; color: #f8fafc; font-size: 12.5px; text-shadow: 0 2px 4px rgba(0,0,0,0.9); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 125px; letter-spacing: 0.2px;">${p.name || 'Planet'}</span>
                <span class="nexus-prod-coords-badge">${p.coords}</span>
              </div>
            </td>
            <td class="nexus-prod-resource-cell" title="Metal Mine Level: ${m}${metalMineSettingsFactor !== 1 ? ` (${Math.round(metalMineSettingsFactor * 100)}% production)` : ''}">
              <div class="nexus-prod-resource-bg" style="background-image: url('${chrome.runtime.getURL('icons/resources/metal-icon-medium.jpg')}');"></div>
              <div class="nexus-prod-resource-overlay nexus-prod-resource-overlay-metal"></div>
              <div class="nexus-prod-mine-level nexus-prod-mine-level-metal">${m}${metalMineSettingsFactor !== 1 ? `<span style="font-size: 8.5px; opacity: 0.85; margin-left: 2px;">(${Math.round(metalMineSettingsFactor * 100)}%)</span>` : ''}</div>
            </td>
            <td class="og-nexus-value" style="padding: 12px 8px; text-align: center; font-weight: 700; color: #ff8d33; border-right: 1px solid rgba(255, 255, 255, 0.015);">${Math.round(baseM).toLocaleString()}</td>
            ${renderBonusCell(baseM, lfbMetal, '#ff8d33', '#38bdf8')}
            ${renderBonusCell(baseM, globalEuroMetal, '#ff8d33', '#c084fc')}
            ${renderBonusCell(baseM, plasmaMetal, '#ff8d33', '#f472b6')}
            ${renderBonusCell(baseM, crawlerBonus, '#ff8d33', '#fbbf24', crawlerSubtext)}
            ${renderItemColumnCell(p.activeItems, 'metal', baseM, '#ff8d33')}
            ${renderBonusCell(baseM, geologistBonus + staffBonus, '#ff8d33', '#22d3ee')}
            ${renderBonusCell(baseM, classMetal + allyTraderBonus, '#ff8d33', '#fb923c')}
            <td class="og-nexus-value nexus-total-cell nexus-total-cell-metal">${Math.round(totM).toLocaleString()}</td>
          </tr>
          <!-- Crystal Row -->
          <tr class="nexus-prod-row">
            <td class="nexus-prod-resource-cell" title="Crystal Mine Level: ${c}${crystalMineSettingsFactor !== 1 ? ` (${Math.round(crystalMineSettingsFactor * 100)}% production)` : ''}">
              <div class="nexus-prod-resource-bg" style="background-image: url('${chrome.runtime.getURL('icons/resources/crystal-icon-medium.jpg')}');"></div>
              <div class="nexus-prod-resource-overlay nexus-prod-resource-overlay-crystal"></div>
              <div class="nexus-prod-mine-level nexus-prod-mine-level-crystal">${c}${crystalMineSettingsFactor !== 1 ? `<span style="font-size: 8.5px; opacity: 0.85; margin-left: 2px;">(${Math.round(crystalMineSettingsFactor * 100)}%)</span>` : ''}</div>
            </td>
            <td class="og-nexus-value" style="padding: 12px 8px; text-align: center; font-weight: 700; color: #33b2ff; border-right: 1px solid rgba(255, 255, 255, 0.015);">${Math.round(baseC).toLocaleString()}</td>
            ${renderBonusCell(baseC, lfbCrystal, '#33b2ff', '#38bdf8')}
            ${renderBonusCell(baseC, globalEuroCrystal, '#33b2ff', '#c084fc')}
            ${renderBonusCell(baseC, plasmaCrystal, '#33b2ff', '#f472b6')}
            ${renderBonusCell(baseC, crawlerBonus, '#33b2ff', '#fbbf24', crawlerSubtext)}
            ${renderItemColumnCell(p.activeItems, 'crystal', baseC, '#33b2ff')}
            ${renderBonusCell(baseC, geologistBonus + staffBonus, '#33b2ff', '#22d3ee')}
            ${renderBonusCell(baseC, classCrystal + allyTraderBonus, '#33b2ff', '#fb923c')}
            <td class="og-nexus-value nexus-total-cell nexus-total-cell-crystal">${Math.round(totC).toLocaleString()}</td>
          </tr>
          <!-- Deuterium Row -->
          <tr class="nexus-prod-row" style="border-bottom: 1px solid rgba(255, 255, 255, 0.08);">
            <td class="nexus-prod-resource-cell" title="Deuterium Synthesizer Level: ${d}${deuteriumMineSettingsFactor !== 1 ? ` (${Math.round(deuteriumMineSettingsFactor * 100)}% production)` : ''}">
              <div class="nexus-prod-resource-bg" style="background-image: url('${chrome.runtime.getURL('icons/resources/deuterium-icon-medium.jpg')}');"></div>
              <div class="nexus-prod-resource-overlay nexus-prod-resource-overlay-deuterium"></div>
              <div class="nexus-prod-mine-level nexus-prod-mine-level-deuterium">${d}${deuteriumMineSettingsFactor !== 1 ? `<span style="font-size: 8.5px; opacity: 0.85; margin-left: 2px;">(${Math.round(deuteriumMineSettingsFactor * 100)}%)</span>` : ''}</div>
            </td>
            <td class="og-nexus-value" style="padding: 12px 8px; text-align: center; font-weight: 700; color: #22c55e; border-right: 1px solid rgba(255, 255, 255, 0.015);">${Math.round(baseD).toLocaleString()}</td>
            ${renderBonusCell(baseD, lfbDeut, '#22c55e', '#38bdf8')}
            ${renderBonusCell(baseD, globalEuroDeut, '#22c55e', '#c084fc')}
            ${renderBonusCell(baseD, plasmaDeut, '#22c55e', '#f472b6')}
            ${renderBonusCell(baseD, crawlerBonus, '#22c55e', '#fbbf24', crawlerSubtext)}
            ${renderItemColumnCell(p.activeItems, 'deuterium', baseD, '#22c55e')}
            ${renderBonusCell(baseD, geologistBonus + staffBonus, '#22c55e', '#22d3ee')}
            ${renderBonusCell(baseD, classDeut + allyTraderBonus, '#22c55e', '#fb923c')}
            <td class="og-nexus-value nexus-total-cell nexus-total-cell-deuterium">${Math.round(totD).toLocaleString()}</td>
          </tr>
        `;
      });

      // RENDER TOTALS ROW AT BOTTOM
      const renderTotalBonusCell = (totalBase: number, totalBonusVal: number, themeColor: string) => {
        if (totalBase <= 0 || totalBonusVal <= 0) return `<td style="padding: 12px 8px; text-align: center; color: #334155; font-weight: 700; border-right: 1px solid rgba(255, 255, 255, 0.015);">-</td>`;
        const pct = totalBonusVal / totalBase;
        return `
          <td class="og-nexus-value" style="padding: 12px 8px; text-align: center; line-height: 1.35; border-right: 1px solid rgba(255, 255, 255, 0.015);">
            <div style="color: ${themeColor}; font-weight: 800; font-size: 12px; text-shadow: 0 0 8px ${themeColor}20;">+${(pct * 100).toFixed(1)}%</div>
            <div style="font-size: 10px; color: ${themeColor}bb; font-weight: 700; margin-top: 1px;">+${Math.round(totalBonusVal).toLocaleString()}</div>
          </td>
        `;
      };

      tableHtml += `
        <!-- Summary Metal -->
        <tr class="nexus-totals-row">
          <td rowspan="3" class="nexus-prod-planet-cell" style="border-right: 1px solid rgba(56, 189, 248, 0.15);">
            <div class="nexus-prod-planet-bg" style="background-image: url('${chrome.runtime.getURL('icons/misc/galactic_empire.jpg')}');"></div>
            <div class="nexus-prod-planet-overlay" style="background: linear-gradient(135deg, rgba(15, 23, 42, 0.8) 20%, rgba(56, 189, 248, 0.12) 100%);"></div>
            <div style="position: absolute; left: 0; top: 0; bottom: 0; width: 4px; background: #38bdf8; box-shadow: 0 0 12px #38bdf8; z-index: 3;"></div>
            <div style="position: relative; z-index: 3; padding: 24px 16px; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center;">
              <span style="font-weight: 1000; color: #38bdf8; font-size: 11.5px; text-transform: uppercase; letter-spacing: 1.5px; text-shadow: 0 2px 4px rgba(0,0,0,0.9);">Empire Totals</span>
            </div>
          </td>
          <td class="nexus-prod-resource-cell" title="Average Metal Mine Level: ${avgMetalMine}">
            <div class="nexus-prod-resource-bg" style="background-image: url('${chrome.runtime.getURL('icons/resources/metal-icon-medium.jpg')}');"></div>
            <div class="nexus-prod-resource-overlay nexus-prod-resource-overlay-metal"></div>
            <div class="nexus-prod-mine-level nexus-prod-mine-level-metal">${avgMetalMine}</div>
          </td>
          <td class="og-nexus-value" style="padding: 12px 8px; text-align: center; font-weight: 800; color: #ff8d33; font-size: 12.5px; border-right: 1px solid rgba(255, 255, 255, 0.015);">${Math.round(totals.metal.base).toLocaleString()}</td>
          ${renderTotalBonusCell(totals.metal.base, totals.metal.lfb, '#ff8d33')}
          ${renderTotalBonusCell(totals.metal.base, totals.metal.lfr, '#ff8d33')}
          ${renderTotalBonusCell(totals.metal.base, totals.metal.plasma, '#ff8d33')}
          ${renderTotalBonusCell(totals.metal.base, totals.metal.crawlers, '#ff8d33')}
          ${renderTotalBonusCell(totals.metal.base, totals.metal.items, '#ff8d33')}
          ${renderTotalBonusCell(totals.metal.base, totals.metal.staff, '#ff8d33')}
          ${renderTotalBonusCell(totals.metal.base, totals.metal.class, '#ff8d33')}
          <td class="og-nexus-value nexus-total-cell nexus-total-cell-metal" style="font-size: 14.5px; background: rgba(255, 141, 51, 0.04); text-shadow: 0 0 10px rgba(255, 141, 51, 0.25);">${Math.floor(totals.metal.total).toLocaleString()}</td>
        </tr>
        <!-- Summary Crystal -->
        <tr class="nexus-totals-row">
          <td class="nexus-prod-resource-cell" title="Average Crystal Mine Level: ${avgCrystalMine}">
            <div class="nexus-prod-resource-bg" style="background-image: url('${chrome.runtime.getURL('icons/resources/crystal-icon-medium.jpg')}');"></div>
            <div class="nexus-prod-resource-overlay nexus-prod-resource-overlay-crystal"></div>
            <div class="nexus-prod-mine-level nexus-prod-mine-level-crystal">${avgCrystalMine}</div>
          </td>
          <td class="og-nexus-value" style="padding: 12px 8px; text-align: center; font-weight: 800; color: #33b2ff; font-size: 12.5px; border-right: 1px solid rgba(255, 255, 255, 0.015);">${Math.round(totals.crystal.base).toLocaleString()}</td>
          ${renderTotalBonusCell(totals.crystal.base, totals.crystal.lfb, '#33b2ff')}
          ${renderTotalBonusCell(totals.crystal.base, totals.crystal.lfr, '#33b2ff')}
          ${renderTotalBonusCell(totals.crystal.base, totals.crystal.plasma, '#33b2ff')}
          ${renderTotalBonusCell(totals.crystal.base, totals.crystal.crawlers, '#33b2ff')}
          ${renderTotalBonusCell(totals.crystal.base, totals.crystal.items, '#33b2ff')}
          ${renderTotalBonusCell(totals.crystal.base, totals.crystal.staff, '#33b2ff')}
          ${renderTotalBonusCell(totals.crystal.base, totals.crystal.class, '#33b2ff')}
          <td class="og-nexus-value nexus-total-cell nexus-total-cell-crystal" style="font-size: 14.5px; background: rgba(51, 178, 255, 0.04); text-shadow: 0 0 10px rgba(51, 178, 255, 0.25);">${Math.floor(totals.crystal.total).toLocaleString()}</td>
        </tr>
        <!-- Summary Deuterium -->
        <tr class="nexus-totals-row" style="border-bottom: 2px solid rgba(56, 189, 248, 0.2);">
          <td class="nexus-prod-resource-cell" title="Average Deuterium Synthesizer Level: ${avgDeutMine}">
            <div class="nexus-prod-resource-bg" style="background-image: url('${chrome.runtime.getURL('icons/resources/deuterium-icon-medium.jpg')}');"></div>
            <div class="nexus-prod-resource-overlay nexus-prod-resource-overlay-deuterium"></div>
            <div class="nexus-prod-mine-level nexus-prod-mine-level-deuterium">${avgDeutMine}</div>
          </td>
          <td class="og-nexus-value" style="padding: 12px 8px; text-align: center; font-weight: 800; color: #22c55e; font-size: 12.5px; border-right: 1px solid rgba(255, 255, 255, 0.015);">${Math.round(totals.deuterium.base).toLocaleString()}</td>
          ${renderTotalBonusCell(totals.deuterium.base, totals.deuterium.lfb, '#22c55e')}
          ${renderTotalBonusCell(totals.deuterium.base, totals.deuterium.lfr, '#22c55e')}
          ${renderTotalBonusCell(totals.deuterium.base, totals.deuterium.plasma, '#22c55e')}
          ${renderTotalBonusCell(totals.deuterium.base, totals.deuterium.crawlers, '#22c55e')}
          ${renderTotalBonusCell(totals.deuterium.base, totals.deuterium.items, '#22c55e')}
          ${renderTotalBonusCell(totals.deuterium.base, totals.deuterium.staff, '#22c55e')}
          ${renderTotalBonusCell(totals.deuterium.base, totals.deuterium.class, '#22c55e')}
          <td class="og-nexus-value nexus-total-cell nexus-total-cell-deuterium" style="font-size: 14.5px; background: rgba(34, 197, 94, 0.04); text-shadow: 0 0 10px rgba(34, 197, 94, 0.25);">${Math.floor(totals.deuterium.total).toLocaleString()}</td>
        </tr>
      `;

      tableHtml += planetRowsHtml;

      tableHtml += `
          </tbody>
        </table>
      `;

      tableWrapper.innerHTML = tableHtml;
      container.appendChild(tableWrapper);
      if (options?.animateNumbers) {
        animateProductionTableNumbers(tableWrapper);
      }
    });
  }
}

let lastParsedFlyingShips = -1;
let lastParsedMissionCounts: Record<string, number> = {};
let cachedTotalShips = -1;
let cachedTotalShipsPlayerId = "";
let lastParsedFlyingResources: { metal: number; crystal: number; deuterium: number; food: number } | null = null;

const MISSION_COLORS: Record<string, string> = {
  "15": "rgba(56, 189, 248, 0.28)", // Expedition (blue)
  "7": "rgba(20, 184, 166, 0.28)",  // Colonisation (greenish teal)
  "8": "rgba(34, 197, 94, 0.28)",   // Recycle (bright green)
  "3": "rgba(74, 222, 128, 0.28)",   // Transport (pale green)
  "4": "rgba(22, 101, 52, 0.32)",    // Deployment (darker green)
  "6": "rgba(234, 179, 8, 0.28)",    // Espionage (yellow)
  "5": "rgba(249, 115, 22, 0.28)",   // ACS Defend (orange)
  "1": "rgba(239, 68, 68, 0.28)",    // Attack (red)
  "2": "rgba(244, 63, 94, 0.28)",    // ACS Attack (brighter red)
  "9": "rgba(239, 68, 68, 0.38)",    // Moon Destruction (flame)
  "18": "rgba(244, 143, 177, 0.28)", // Lifeform Expedition (pale pink)
};
const DEFAULT_MISSION_COLOR = "rgba(148, 163, 184, 0.28)";

function applyFleetOverlayStyling(ownFlying: number, total: number, missionCounts: Record<string, number>, totalMissions: number) {
  const messagesCollapsed = document.getElementById('messages_collapsed');
  const eventBox = document.getElementById('eventboxFilled');

  if (!messagesCollapsed || (ownFlying <= 0 && total <= 0)) return;

  const totalShipsAccounted = ownFlying + total;
  // Ensure percentage is at least 1% if there are own flying ships to show a visual segment
  const percentage = ownFlying > 0 ? Math.max(1, Math.min(100, Math.round((ownFlying / totalShipsAccounted) * 100))) : 0;

  // Determine the gradient segments based on mission type proportions
  let gradientStr = "";
  if (ownFlying > 0 && percentage > 0 && totalMissions > 0) {
    let currentStop = 0;
    const stops: string[] = [];

    // Sort active mission types by count ascending (least missions to most missions)
    const sortedActiveMissionTypes = Object.keys(missionCounts)
      .filter(type => missionCounts[type] > 0)
      .sort((a, b) => {
        const countA = missionCounts[a];
        const countB = missionCounts[b];
        if (countA !== countB) {
          return countA - countB;
        }
        return a.localeCompare(b); // stable fallback sort
      });

    let firstColor = "";
    let lastColor = "";

    // Find the first and last colors to anchor the gradient ends
    sortedActiveMissionTypes.forEach(type => {
      const color = MISSION_COLORS[type] || DEFAULT_MISSION_COLOR;
      if (!firstColor) firstColor = color;
      lastColor = color;
    });

    if (firstColor) {
      stops.push(`${firstColor} 0%`);
    }

    sortedActiveMissionTypes.forEach(type => {
      const count = missionCounts[type];
      const color = MISSION_COLORS[type] || DEFAULT_MISSION_COLOR;
      const segmentWidth = (count / totalMissions) * percentage;
      const nextStop = currentStop + segmentWidth;

      // Apply a soft gradient blend factor of 0.2 (20% transition zone on each side of segment)
      const blendOffset = segmentWidth * 0.2;
      stops.push(`${color} ${(currentStop + blendOffset).toFixed(2)}%`);
      stops.push(`${color} ${(nextStop - blendOffset).toFixed(2)}%`);

      currentStop = nextStop;
    });

    if (lastColor) {
      stops.push(`${lastColor} ${percentage.toFixed(2)}%`);
    }

    // Remainder of progress bar up to 100% is dark/transparent
    stops.push(`rgba(0, 0, 0, 0.15) ${percentage.toFixed(2)}%`);
    stops.push(`rgba(0, 0, 0, 0.15) 100%`);

    gradientStr = `linear-gradient(90deg, ${stops.join(', ')})`;
  } else {
    gradientStr = `linear-gradient(90deg, rgba(0, 0, 0, 0.15) 0%, rgba(0, 0, 0, 0.15) 100%)`;
  }

  // 1. Reset messagesCollapsed background to default
  messagesCollapsed.style.background = '';

  // 2. Add subtle cyan/blue border on the left side to mark the active Nexus status
  messagesCollapsed.style.borderLeft = '3px solid rgba(6, 182, 212, 0.6)';

  // 3. Manage the absolute progress bar element at the bottom
  messagesCollapsed.style.position = 'relative';
  let progressBar = document.getElementById('og-nexus-fleet-progress-bar');
  if (!progressBar) {
    progressBar = document.createElement('div');
    progressBar.id = 'og-nexus-fleet-progress-bar';
    progressBar.style.position = 'absolute';
    progressBar.style.bottom = '0';
    progressBar.style.left = '0';
    progressBar.style.width = '100%';
    progressBar.style.pointerEvents = 'none';
    progressBar.style.zIndex = '100'; // Make sure it sits on top of other backgrounds

    // Match the border radius of the parent to prevent bleeding
    const computedStyle = window.getComputedStyle(messagesCollapsed);
    progressBar.style.borderBottomLeftRadius = computedStyle.borderBottomLeftRadius;
    progressBar.style.borderBottomRightRadius = computedStyle.borderBottomRightRadius;

    messagesCollapsed.appendChild(progressBar);
  }

  progressBar.style.height = '4px';
  progressBar.style.background = gradientStr;
  progressBar.style.transition = 'background 0.4s ease';

  // 4. Make sure eventBox background is transparent
  if (eventBox) {
    eventBox.style.background = 'transparent';

    // 5. Update the text label in undermark to show percentage
    const undermark = eventBox.querySelector('.undermark');
    if (undermark) {
      const currentText = undermark.textContent || '';
      // Only append if it doesn't already contain percentage
      if (!currentText.includes('%')) {
        undermark.textContent = `${currentText} (${percentage}%)`;
      } else {
        // If it already has percentage, update it if the percentage has changed
        const updatedText = currentText.replace(/\s*\(\d+%\)/, ` (${percentage}%)`);
        if (currentText !== updatedText) {
          undermark.textContent = updatedText;
        }
      }
    }
  }
}

function updateFleetProgressOverlay() {
  const isOverviewPage = window.location.href.includes('component=overview');
  const playerId = getMetaContent("ogame-player-id");

  const eventBoxBlank = document.getElementById('eventboxBlank');
  if (isOverviewPage && eventBoxBlank && playerId) {
    if (!lastParsedFlyingResources || lastParsedFlyingResources.metal > 0 || lastParsedFlyingResources.crystal > 0 || lastParsedFlyingResources.deuterium > 0) {
      lastParsedFlyingResources = { metal: 0, crystal: 0, deuterium: 0, food: 0 };
      safeSendMessage({
        type: "UPDATE_FLYING_RESOURCES",
        playerId,
        flyingResources: { metal: 0, crystal: 0, deuterium: 0, food: 0, lastUpdated: Date.now() }
      });
    }
  }

  const messagesCollapsed = document.getElementById('messages_collapsed');
  const eventBox = document.getElementById('eventboxFilled');

  if (!messagesCollapsed && !eventBox) return;
  if (!playerId) return;

  const eventContent = document.getElementById('eventContent');
  if (eventContent) {
    const movementsData = parseEventListDom(eventContent);
    const universe = getMetaContent("ogame-universe");
    saveFleetMovements(movementsData, playerId, universe || undefined);

    const ownFlyingShips = movementsData.summary.totalOwnShips;
    const ownFleets = movementsData.fleets.filter(f => f.origin.isOwn);
    const totalMissions = ownFleets.length;
    const missionCounts: Record<string, number> = {};
    ownFleets.forEach(f => {
      const typeStr = String(f.missionType);
      missionCounts[typeStr] = (missionCounts[typeStr] || 0) + 1;
    });

    const flyingMetal = movementsData.summary.flyingResources.metal;
    const flyingCrystal = movementsData.summary.flyingResources.crystal;
    const flyingDeuterium = movementsData.summary.flyingResources.deuterium;
    const flyingFood = movementsData.summary.flyingResources.food;

    if (isOverviewPage) {
      const resourcesChanged = !lastParsedFlyingResources ||
        lastParsedFlyingResources.metal !== flyingMetal ||
        lastParsedFlyingResources.crystal !== flyingCrystal ||
        lastParsedFlyingResources.deuterium !== flyingDeuterium ||
        lastParsedFlyingResources.food !== flyingFood;

      if (resourcesChanged) {
        lastParsedFlyingResources = {
          metal: flyingMetal,
          crystal: flyingCrystal,
          deuterium: flyingDeuterium,
          food: flyingFood
        };

        safeSendMessage({
          type: "UPDATE_FLYING_RESOURCES",
          playerId,
          flyingResources: {
            ...lastParsedFlyingResources,
            lastUpdated: Date.now()
          }
        });
      }
    }

    const countsChanged = JSON.stringify(missionCounts) !== JSON.stringify(lastParsedMissionCounts);
    if (ownFlyingShips !== lastParsedFlyingShips || countsChanged || cachedTotalShipsPlayerId !== playerId) {
      lastParsedFlyingShips = ownFlyingShips;
      lastParsedMissionCounts = missionCounts;
      cachedTotalShipsPlayerId = playerId;

      chrome.runtime.sendMessage({ type: "GET_TOTAL_SHIPS", playerId }, (res) => {
        if (res && res.success) {
          cachedTotalShips = res.totalShips;
          applyFleetOverlayStyling(ownFlyingShips, cachedTotalShips, missionCounts, totalMissions);
        }
      });
    } else {
      applyFleetOverlayStyling(ownFlyingShips, cachedTotalShips, missionCounts, totalMissions);
    }
  } else if (lastParsedFlyingShips >= 0 && cachedTotalShips > 0) {
    const totalMissions = Object.values(lastParsedMissionCounts).reduce((a, b) => a + b, 0);
    applyFleetOverlayStyling(lastParsedFlyingShips, cachedTotalShips, lastParsedMissionCounts, totalMissions);
  }
}

let lastScrapedArtifactsCount: number | null = null;

function scrapeAndSyncArtifacts() {
  const slotEl = document.querySelector("#slot01") || document.querySelector(".slot") || document.querySelector("[id*='slot']");
  if (!slotEl) return;

  const text = slotEl.textContent || "";
  const match = text.match(/([\d,\.]+)\s*\/\s*([\d,\.]+)/);
  if (!match) return;

  const count = parseInt(match[1].replace(/[^0-9]/g, ''), 10);
  if (isNaN(count) || count < 0) return;

  if (lastScrapedArtifactsCount === count) return;
  lastScrapedArtifactsCount = count;

  const playerId = getMetaContent("ogame-player-id") || "";
  if (!playerId) return;

  chrome.storage.local.set({
    [`nexus_artifacts_${playerId}`]: count,
    [`nexus_artifacts_updated_${playerId}`]: Date.now()
  });

  safeSendMessage({
    type: "UPDATE_ARTIFACTS",
    playerId,
    artifacts: count
  });

  debouncedRefreshAssistantBar(playerId);
}

function throttle(func: (...args: any[]) => void, limit: number) {
  let inThrottle = false;
  return function (this: any, ...args: any[]) {
    if (!inThrottle) {
      func.apply(this, args);
      inThrottle = true;
      setTimeout(() => inThrottle = false, limit);
    }
  };
}

const throttledObserverLogic = throttle(() => {
  // Trigger scraping if the technology list or overview content changes (AJAX navigation)
  const isObservablePage = window.location.href.includes("component=lfresearch") ||
    window.location.href.includes("component=overview") ||
    window.location.href.includes("component=lfbuildings") ||
    window.location.href.includes("component=facilities") ||
    window.location.href.includes("component=supplies") ||
    window.location.href.includes("component=empire") ||
    window.location.href.includes("tab=controlcenter") ||
    window.location.href.toLowerCase().includes("resourcesettings");

  // Check if the URL has changed since last scrape to handle AJAX navigation
  const currentUrl = window.location.href;
  const urlChanged = (window as any)._lastScrapedUrl !== currentUrl;

  const syncUrlChanged = (window as any)._lastSyncUrl !== currentUrl;
  if (syncUrlChanged) {
    (window as any)._lastSyncUrl = currentUrl;
    // SPA navigation: do not fire network sync without a user trigger; passive DOM scrape handles this below.
  }

  if (isObservablePage) {
    const hasTechList = !!document.querySelector("#technologies li.technology");
    const hasProdTable = !!document.querySelector("tr.summaryHourly") ||
      !!document.querySelector("tr.summary.hourly") ||
      !!Array.from(document.querySelectorAll('tr')).find(r => r.textContent?.toLowerCase().includes('total hourly production'));
    const hasEmpire = !!document.querySelector("#empire .planet");

    // Only scrape if we have visible content and either the URL changed or we haven't scraped this page's content yet
    if (hasTechList || hasProdTable || hasEmpire) {
      if (urlChanged || !(window as any)._contentScraped) {
        (window as any)._lastScrapedUrl = currentUrl;
        (window as any)._contentScraped = true;

        // Debounce much shorter for snappier response, 
        // 300ms is usually enough for the DOM to be stable after a navigation
        if ((window as any)._ogNexusScrapeTimeout) clearTimeout((window as any)._ogNexusScrapeTimeout);
        (window as any)._ogNexusScrapeTimeout = setTimeout(() => {
          // Double check we still have content before scraping
          if (document.querySelector("#technologies li.technology") ||
            document.querySelector("tr.summaryHourly") ||
            document.querySelector("tr.summary.hourly") ||
            document.querySelector("#empire") ||
            Array.from(document.querySelectorAll('tr')).some(r => r.textContent?.toLowerCase().includes('total hourly production'))) {
            scrapeAndSync();
          }
        }, 300);
      }
    }
  } else {
    // Reset contentScraped flag when leaving LF pages so we scrape again when returning
    (window as any)._contentScraped = false;
  }

  // Fallback: If we're on the messages page and there are unprocessed raw messages or un-beautified cards, process them
  if (window.location.href.includes('page=ingame&component=messages')) {
    const hasUnprocessed = !!document.querySelector('.msg:not([data-og-nexus-processed="true"]) div.rawMessageData, .msg:not([data-og-nexus-visuals-applied="true"]) div.rawMessageData');
    if (hasUnprocessed) {
      processActiveMessages();
    }
  }

  updateFleetProgressOverlay();

  // OGame Galaxy View integration
  if (document.querySelector("#galaxycomponent")) {
    initGalaxyView();
  } else {
    cleanupGalaxyView();
  }

  // Passive Import/Export scraper when user is viewing Trader
  if (document.querySelector("#div_importexport, #trader_importexport, .import_export, #importexport, #div_traderImportExport")) {
    const playerId = getMetaContent("ogame-player-id") || undefined;
    const rawUni = getMetaContent("ogame-universe") || window.location.hostname;
    scrapeImportExportDom(document, playerId, rawUni);
  }

  // Passive Shop / Inventory DOM scraper when user visits Shop -> Inventory (0 requests)
  if (window.location.href.toLowerCase().includes("component=shop")) {
    const playerId = getMetaContent("ogame-player-id") || undefined;
    scrapeInventoryDom(document, playerId);
  }

  // Live Fleet Dispatch Slots & Stationed Fleet parser on fleetdispatch page
  if (document.querySelector("#slots")) {
    updateDispatchSlotsFromDom(document);
  }
  if (document.querySelector("#military, #civil, #technologies") && window.location.href.includes("component=fleetdispatch")) {
    scrapeAndSyncFleetDispatch(document);
  } else if (window.location.href.includes("component=shipyard") || document.querySelector('#technologies li.technology[data-technology="202"]')) {
    // Passive localized ship-name learning on Shipyard (0 network requests)
    learnShipNamesFromDom(document);
  }

  // Project Orion Anomaly & Mission Enhancer
  if (document.querySelector(".orionTabContent, .anomalyMission, #orionscanner, #scanner, #scannerResultHolder")) {
    initOrionMissionEnhancer().catch(() => {});
    try { initOrionScannerEnhancer(); } catch {}
  }

  // Project Orion Collect Rewards Modal Enhancer
  const collectOverlay = document.querySelector<HTMLElement>('.orionCollectRewards');
  if (collectOverlay) {
    try { enhanceCollectRewardsOverlay(collectOverlay); } catch {}
  }

  // Auto-fill fleet from Orion 1-click dispatch
  if (window.location.href.includes("component=fleetdispatch")) {
    handleOrionAutoFleetDispatch();
  } else {
    (window as any)._ogNexusOrionFleetDispatched = false;
    (window as any)._ogNexusOrionFleetDispatchInProgress = false;
  }

  // Passive Lifeform Artefacts scraper (#slot01) on lfresearch page
  if (document.querySelector("#slot01") || window.location.href.includes("component=lfresearch")) {
    scrapeAndSyncArtifacts();
  }

  // In-Game Messages Changelog & Support Tab
  if (document.querySelector('.mainTabs')) {
    injectChangelogTab();
  }

  // In-Game Alliance Overwatch Banner (Alliance Page)
  if (ALLY_OVERWATCH_ENABLED && document.querySelector('.alliance_wrapper, #alliance, #inhalt #planet[data-name="alliance"]')) {
    initAllianceOverwatchBanner();
  }

  // Live Production Queue Speedup Items (Kraken / Newtron / Detroid / LF speedups)
  updateProductionBoxSpeedups();

  // Passively keep active planet's production queues + global research fresh from #productionbox* DOM (0 requests)
  if (document.querySelector('[id^="productionbox"], .productionboxbuilding, .productionboxresearch, .productionboxshipyard')) {
    const playerId = getMetaContent("ogame-player-id") || undefined;
    scrapeActivePlanetQueuesFromDom(playerId);
  }

  // OGame Nexus Assistant Info Bar (Restricted strictly to Overview page)
  const isOverview = window.location.href.includes("component=overview") ||
                     window.location.href.includes("page=overview") ||
                     (window.location.href.includes("page=ingame") && !window.location.href.includes("component="));
  const existingBar = document.querySelector("#og-nexus-assistant-bar");

  if (!isOverview || isOverseerDisabled()) {
    if (existingBar) existingBar.remove();
  } else if (document.querySelector("#planet") && !existingBar) {
    const playerId = getMetaContent("ogame-player-id");
    if (playerId) {
      initAssistantBar(playerId);
    }
  }
}, 150);

function isNexusSelfMutation(mutations: MutationRecord[]): boolean {
  return mutations.length > 0 && mutations.every((m) => {
    const target = m.target as HTMLElement | null;
    if (target && typeof target.closest === 'function') {
      if (
        target.closest('.nexus-mission-intel-bar') ||
        target.closest('.nexus-mission-rewards-summary') ||
        target.closest('.nexus-advisory-section') ||
        target.closest('.nexus-floating-rewards-tooltip') ||
        target.closest('.nexus-scanner-advisor') ||
        target.closest('#og-nexus-assistant-bar') ||
        target.closest('.nexus-tag') ||
        target.closest('#nexus-scanner-ranking-card') ||
        target.closest('.nexus-scanner-ranking-card') ||
        target.closest('.nexus-native-tooltip-popup') ||
        target.id?.startsWith('nexus-') ||
        (typeof target.className === 'string' && target.className.includes('nexus-'))
      ) {
        return true;
      }
    }

    if (m.addedNodes.length > 0 || m.removedNodes.length > 0) {
      const checkNode = (node: Node) => {
        if (node.nodeType !== Node.ELEMENT_NODE) return true;
        const el = node as HTMLElement;
        return (
          el.classList?.contains('nexus-floating-rewards-tooltip') ||
          el.classList?.contains('nexus-mission-intel-bar') ||
          el.classList?.contains('nexus-mission-rewards-summary') ||
          el.classList?.contains('nexus-advisory-section') ||
          el.classList?.contains('nexus-scanner-advisor') ||
          el.id?.startsWith('nexus-') ||
          (typeof el.className === 'string' && el.className.includes('nexus-'))
        );
      };

      const addedNexus = Array.from(m.addedNodes).every(checkNode);
      const removedNexus = Array.from(m.removedNodes).every(checkNode);
      if (addedNexus && removedNexus) return true;
    }

    return false;
  });
}

const observer = new MutationObserver((mutations) => {
  if (isNexusSelfMutation(mutations)) {
    return;
  }
  if (document.querySelector("#menuTable")) {
    injectButton();
  }

  throttledObserverLogic();
});

if (!IS_EXTENSION_DISABLED) {
  observer.observe(document.body, { childList: true, subtree: true });
  throttledObserverLogic();

  // Initialize Flying Fleet Movements Tracker
  initFleetMovementListener();

  // Initialize Import/Export Passive Tracker
  initImportExportListener();

  // Initialize Production Queue Passive AJAX Tracker
  initProductionQueueListener();

  // Initialize Shop / Inventory Passive AJAX Tracker
  initInventoryListener();

  // Initialize Production Box Speedups Monitor
  initProductionBoxSpeedups();
}

function isFleetMessageTabActive(): boolean {
  // 1. Check marked main tab (has class 'marker')
  const markedTab = document.querySelector('div.singleTab.marker[data-category-id]');
  if (markedTab) {
    return markedTab.getAttribute('data-category-id') === '2';
  }

  // 2. Check active main tab if marker class is absent
  const activeTab = document.querySelector('div.singleTab.active[data-category-id]');
  if (activeTab) {
    return activeTab.getAttribute('data-category-id') === '2';
  }

  // 3. Check active subtab (must be under Fleets category: 20=All, 21=Combat, 22=Expeditions, 24=Other)
  const activeSubtab = document.querySelector('div.innerTabItem.active[data-subtab-id]');
  if (activeSubtab) {
    const subtabId = activeSubtab.getAttribute('data-subtab-id');
    if (subtabId && ['20', '21', '22', '24'].includes(subtabId)) {
      return true;
    }
    return false;
  }

  return false;
}

export function isMessagePageOne(knownPage?: number): boolean {
  if (typeof knownPage === 'number') {
    return knownPage === 1;
  }

  // 1. Check current page span in OGame's message paginator
  const currentSpan = document.querySelector('.messagePaginator .currentPage .current, .messagePaginator .current, .currentPage .current');
  if (currentSpan) {
    const text = currentSpan.textContent?.trim();
    if (text) {
      return text === '1';
    }
  }

  // 2. Check if previous / first buttons are disabled (indicating page 1)
  const prevBtn = document.querySelector('.messagePaginator .previousPage button, .messagePaginator button.previous, .messagePaginator .firstPage button, .messagePaginator button.first');
  if (prevBtn) {
    if (prevBtn.hasAttribute('disabled') || (prevBtn as HTMLButtonElement).disabled || prevBtn.classList.contains('disabled')) {
      return true;
    }
    // If previous button exists and is active/clickable, we are on page 2+
    return false;
  }

  // 3. If there is no .messagePaginator element at all:
  // If there are messages present in the DOM, they all fit on a single page (Page 1)
  const paginator = document.querySelector('.messagePaginator');
  if (!paginator) {
    const hasMessages = !!document.querySelector('.msg, div.rawMessageData');
    return hasMessages;
  }

  return false;
}

export function getActiveMessageSubtabId(): string {
  let subtab = 'unknown';
  const activeSubtab = document.querySelector('div.innerTabItem.active[data-subtab-id]');
  if (activeSubtab) {
    subtab = activeSubtab.getAttribute('data-subtab-id') || 'unknown';
  } else {
    const markedTab = document.querySelector('div.singleTab.marker[data-category-id], div.singleTab.active[data-category-id]');
    if (markedTab) {
      subtab = `cat_${markedTab.getAttribute('data-category-id')}`;
    }
  }
  if (subtab !== 'unknown' && document.documentElement) {
    document.documentElement.setAttribute('data-nexus-active-subtab', subtab);
  }
  return subtab;
}

const rawMessagesFetchedSubtabs = new Set<string>();

// Reset fetched tracking when user explicitly clicks an OGame subtab or category tab header
document.addEventListener('click', (e) => {
  const tab = (e.target as HTMLElement)?.closest('div.innerTabItem, div.singleTab');
  if (tab) {
    const subtabId = tab.getAttribute('data-subtab-id');
    if (subtabId) {
      if (document.documentElement) {
        document.documentElement.setAttribute('data-nexus-active-subtab', subtabId);
      }
      rawMessagesFetchedSubtabs.delete(subtabId);
    } else {
      rawMessagesFetchedSubtabs.clear();
    }
  }
});

let rawMessagesRequestTimeout: any = null;

function scheduleRawMessagesRequest(subtabId: string) {
  if (rawMessagesRequestTimeout) clearTimeout(rawMessagesRequestTimeout);
  rawMessagesRequestTimeout = setTimeout(() => {
    if (!isMessagePageOne()) return;
    const currentSubtab = getActiveMessageSubtabId();
    if (currentSubtab !== subtabId || rawMessagesFetchedSubtabs.has(currentSubtab)) return;

    rawMessagesFetchedSubtabs.add(currentSubtab);
    window.dispatchEvent(new CustomEvent('ogame-nexus-request-raw-messages', {
      detail: { subtabId: currentSubtab }
    }));
  }, 600);
}

function processActiveMessages(knownPage?: number) {
  if (!(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id)) return;

  if (window.location.href.includes('page=ingame&component=messages')) {
    const playerId = getMetaContent("ogame-player-id");
    if (playerId) {
      // 1. Conditionally show the summary card depending on the active subtab
      const isExpeditionsTabActive = !!document.querySelector('div.innerTabItem.active[data-subtab-id="22"]');
      const isCombatsTabActive = !!document.querySelector('div.innerTabItem.active[data-subtab-id="21"]');

      if (isExpeditionsTabActive) {
        injectTodaySummaryCard(playerId, false);
        updateExpeditionViewDisplay();
        const combatWrapper = document.querySelector('.og-nexus-combat-summary-wrapper') as HTMLElement;
        if (combatWrapper) combatWrapper.style.display = 'none';
      } else if (isCombatsTabActive) {
        injectTodayCombatSummaryCard(playerId, false);
        const expWrapper = document.querySelector('.og-nexus-summary-wrapper') as HTMLElement;
        if (expWrapper) expWrapper.style.display = 'none';
        updateExpeditionViewDisplay();
      } else {
        const expWrapper = document.querySelector('.og-nexus-summary-wrapper') as HTMLElement;
        if (expWrapper) expWrapper.style.display = 'none';
        const combatWrapper = document.querySelector('.og-nexus-combat-summary-wrapper') as HTMLElement;
        if (combatWrapper) combatWrapper.style.display = 'none';
        updateExpeditionViewDisplay();
      }

      // CRITICAL: Do NOT block or freeze tab opening with raw background message ingestion!
      // Visible messages on Page 1 are already rendered instantly by scrapeExpeditionMessages() / scrapeCombatMessages().
      // Defer raw message scanning to run in the background (600ms after tab switch) so the tab displays with 0ms delay.
      const isPageOne = isMessagePageOne(knownPage);
      const currentSubtab = getActiveMessageSubtabId();

      if (isPageOne && !rawMessagesFetchedSubtabs.has(currentSubtab)) {
        scheduleRawMessagesRequest(currentSubtab);
      }

      // Espionage reports tracking (runs on any tab except Communication)
      const isCommTabActive = !!document.querySelector('div.singleTab.marker[data-category-id="1"]') ||
                              !!document.querySelector('div.innerTabItem.active[data-subtab-id="10"]') ||
                              !!document.querySelector('div.innerTabItem.active[data-subtab-id="11"]') ||
                              !!document.querySelector('div.innerTabItem.active[data-subtab-id="12"]') ||
                              !!document.querySelector('div.innerTabItem.active[data-subtab-id="13"]') ||
                              !!document.querySelector('div.innerTabItem.active[data-subtab-id="14"]');

      if (!isCommTabActive) {
        const espionageMessages = document.querySelectorAll('.msg:not([data-og-nexus-processed="true"]) div.rawMessageData[data-raw-hashcode^="sr-"]');
        if (espionageMessages.length > 0) {
          trackEspionageReports(playerId);
        }

        const isEspionageSubtabActive = !!document.querySelector('div.innerTabItem.active[data-subtab-id="20"]');
        if (isEspionageSubtabActive) {
          const unstyledSpyCards = document.querySelectorAll('.msg:not([data-og-nexus-spy-visual="true"]) div.rawMessageData[data-raw-sourceplayerid][data-raw-counterespionagechance]');
          if (unstyledSpyCards.length > 0) {
            enhanceEspionageMessageCards(playerId);
          }
        }
      }

      // 2. Ensure we only track fleets/expeditions/combats if the "Fleets" tab (data-category-id="2") is active
      if (isFleetMessageTabActive()) {
        // 3. Specialized tracking for expedition messages (Type 41)
        const expeditionMessages = document.querySelectorAll('div.rawMessageData[data-raw-messagetype="41"]');
        if (expeditionMessages.length > 0) {
          trackExpeditions(playerId);
        }

        // 4. Specialized tracking for lifeform Discovery messages (Type 61)
        const lifeformMessages = document.querySelectorAll('div.rawMessageData[data-raw-messagetype="61"]');
        if (lifeformMessages.length > 0) {
          trackLifeformDiscoveries(playerId);
        }

        // 5. Specialized tracking for Debris harvests (Type 32) - Ensure we are on the "Other" tab
        const isOtherTabActive = !!document.querySelector('div.innerTabItem.active[data-subtab-id="24"]') ||
                                 !!document.querySelector('div.innerTabItem.active[data-subtab-id="20"]');
        if (isOtherTabActive) {
          const harvestMessages = document.querySelectorAll('div.rawMessageData[data-raw-messagetype="32"]');
          if (harvestMessages.length > 0) {
            trackDebrisHarvests(playerId);
          }
        }

        // 6. Specialized tracking for Combat reports (Type 25)
        const combatMessages = document.querySelectorAll('div.rawMessageData[data-raw-messagetype="25"]');
        if (combatMessages.length > 0) {
          trackCombatReports(playerId);
        }
      }
    }
  }
}

let messagesBackupTimeout: any = null;
let messageScrollThrottle: any = null;

if (!IS_EXTENSION_DISABLED) {
  window.addEventListener('ogame-nexus-ajax-messages-loaded', (event: any) => {
    const ajaxPage = event?.detail?.page;
    // 1. Immediately and synchronously process messages (0ms delay) to prevent any flicker/delay
    processActiveMessages(ajaxPage);
    injectChangelogTab();

    // 2. Backup trigger in case of delayed or split DOM insertions by game client
    if (messagesBackupTimeout) clearTimeout(messagesBackupTimeout);
    messagesBackupTimeout = setTimeout(() => {
      processActiveMessages(ajaxPage);
      injectChangelogTab();
    }, 200);
  });

  // Fast-scroll message listener: triggers immediate sync visual processing as new messages scroll into view
  window.addEventListener('scroll', () => {
    if (window.location.href.includes('page=ingame&component=messages')) {
      if (messageScrollThrottle) clearTimeout(messageScrollThrottle);
      messageScrollThrottle = setTimeout(() => {
        processActiveMessages();
      }, 20);
    }
  }, { passive: true });

  scrapeAndSync();
  injectButton();
  processActiveMessages();
  injectChangelogTab();
}


async function performBackgroundEmpireSync(ignoreDelay = false, trigger?: Event | OGameRequestGuard.Ticket) {
  const playerId = getMetaContent("ogame-player-id");
  const playerName = getMetaContent("ogame-player-name");

  if (!playerId || !playerName) {
    throw new Error("Player context not found");
  }

  // If no user trigger is available and start-up PAGE_LOAD window has lapsed, quietly exit
  if (!trigger && !isPageLoadValid()) {
    console.debug('[OGame Nexus Sync] Skipping network sync: PAGE_LOAD window lapsed and no user trigger provided.');
    refreshAssistantBar(playerId);
    return;
  }

  const doFetch = (url: string, init?: RequestInit) => {
    if (trigger) {
      return fetchGameOnUserAction(trigger, url, init);
    }
    return fetchGameOnLoad(url, init);
  };

  let planetsData: { planets: Partial<Planet>[], research: Record<number, number> } = { planets: [], research: {} };
  let moonsData: { planets: Partial<Planet>[], research: Record<number, number> } = { planets: [], research: {} };
  let lifeformExperienceData: any = {};
  let allianceClassFromApi: number | undefined = undefined;
  let playerClassFromApi: number | undefined = undefined;
  let syncedViaAccountInfo = false;
  let hasAnomaliesDetected: boolean | undefined = undefined;

  // Concurrently launch independent startup endpoints within the PAGE_LOAD window
  const accPromise = doFetch('/game/index.php?page=componentOnly&component=externaldataexport&action=accountInfo&asJson=1', {
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
    cache: 'no-store'
  }).catch((err) => {
    console.debug('[OGame Nexus Sync] accountInfo fetch skipped/error:', err?.message || err);
    return null;
  });

  const sbPromise = doFetch('/game/index.php?page=componentOnly&component=externaldataexport&action=speciesBonuses&asJson=1', {
    headers: { 'X-Requested-With': 'XMLHttpRequest' }
  }).catch((err) => {
    console.debug('[OGame Nexus Sync] speciesBonuses fetch skipped/error:', err?.message || err);
    return null;
  });

  const universe = getMetaContent("ogame-universe") || window.location.hostname;
  const needImportExport = ignoreDelay || Boolean(trigger) || await isImportExportRefreshNeeded(universe, playerId);

  const iePromise = needImportExport
    ? doFetch('/game/index.php?page=componentOnly&component=externaldataexport&action=importExportInfo&asJson=1', {
        headers: { 'X-Requested-With': 'XMLHttpRequest' }
      }).catch((err) => {
        console.debug('[OGame Nexus Sync] importExportInfo fetch skipped/error:', err?.message || err);
        return null;
      })
    : Promise.resolve(null);

  const invPromise = fetchPlayerInventory(playerId, trigger).catch(() => []);
  // Login bootstrap (or manual sync) owns gating — bypass the 60s queue throttle so active-planet
  // DOM scraping on page load never suppresses the full empire-wide productionqueue login pull.
  const pqPromise = fetchEmpireProductionQueue(playerId, true, trigger).catch(() => null);
  // Zero-call eventList: read passively from OGame's DOM instead of duplicating OGame's eventList call
  const fleetPromise = syncFleetMovementsFromDom(playerId).catch(() => null);

  // 1. Primary: Parse OGame v13+ externaldataexport accountInfo GET endpoint
  try {
    const accRes = await accPromise;
    if (accRes && accRes.ok && accRes.type !== 'opaqueredirect') {
      const accText = await accRes.text();
      const trimmed = accText ? accText.trim() : '';
      if (trimmed && !trimmed.startsWith('<') && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
        const accJson = JSON.parse(trimmed);
        const parsedExt = parseExternalDataExportJson(accJson);

        // Detect if universe supports Orion / Anomaly update (Tech 45 or 4001..4007)
        const rawPlanets = Object.values(accJson.planets || {});
        const hasAnomalies = rawPlanets.some((p: any) =>
          p.buildings && ('45' in p.buildings || '4001' in p.buildings || '4003' in p.buildings)
        ) || parsedExt.planets.some((p: any) =>
          p.iaScanner !== undefined || (Array.isArray(p.controlCenterBuildings) && p.controlCenterBuildings.length > 0)
        );
        hasAnomaliesDetected = hasAnomalies;
        const cleanUni = universe ? cleanUniverseId(universe) : '';
        const scopedAnomalyKey = cleanUni ? `ognexus_has_anomalies_${cleanUni}_${playerId}` : null;
        const anomalyKey = 'ognexus_has_anomalies_' + playerId;
        try {
          if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            chrome.storage.local.set({
              ...(scopedAnomalyKey ? { [scopedAnomalyKey]: hasAnomalies } : {}),
              [anomalyKey]: hasAnomalies,
              'ognexus_has_anomalies': hasAnomalies
            });
          }
        } catch (e) {}
        try {
          localStorage.setItem('ognexus_has_anomalies', hasAnomalies ? 'true' : 'false');
        } catch (e) {}
        planetsData = { planets: parsedExt.planets, research: parsedExt.research };
        moonsData = { planets: parsedExt.moons, research: parsedExt.research };
        if (parsedExt.speciesExperience) {
          lifeformExperienceData = parsedExt.speciesExperience;
        }
        if (parsedExt.allianceClass !== undefined) {
          allianceClassFromApi = Number(parsedExt.allianceClass);
        }
        if (parsedExt.playerClass !== undefined) {
          playerClassFromApi = Number(parsedExt.playerClass);
        }
        const isValidCoord = (c?: string) => Boolean(c && c !== '0:0:0' && /^\d+:\d+:\d+$/.test(String(c).trim()));
        const isValidAccountInfoPayload = Boolean(
          accJson && typeof accJson === 'object' && !Array.isArray(accJson) &&
          accJson.planets && typeof accJson.planets === 'object' &&
          parsedExt.planets.length >= 1 &&
          parsedExt.planets.every((p: any) => p && p.id && isValidCoord(p.coords))
        );
        if (isValidAccountInfoPayload) {
          syncedViaAccountInfo = true;
        }

        // Proactively cache full fleet breakdown to window and chrome.storage.local
        try {
          const allFleet = [...parsedExt.planets, ...parsedExt.moons];
          const byPId: Record<string, Record<number, number>> = {};
          const byCoord: Record<string, Record<number, number>> = {};
          const entitiesList: any[] = [];
          allFleet.forEach((ent) => {
            if (ent.id && ent.ships) byPId[String(ent.id)] = ent.ships;
            if (ent.coords && ent.type && ent.ships) byCoord[`${ent.coords}_${ent.type}`] = ent.ships;
            if (ent.id && ent.coords) {
              entitiesList.push({
                id: String(ent.id),
                name: ent.name,
                coords: ent.coords,
                type: ent.type,
                ships: ent.ships || {}
              });
            }
          });
          (window as any)._ognexus_cached_fleet = {
            timestamp: Date.now(),
            byPlanetId: byPId,
            byCoordsType: byCoord,
            entities: entitiesList
          };
          if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && playerId) {
            chrome.storage.local.set({
              [`ognexus_fleet_${playerId}`]: {
                timestamp: Date.now(),
                byPlanetId: byPId,
                byCoordsType: byCoord,
                entities: entitiesList
              }
            });
          }
        } catch (e) {}
      }
    }
  } catch (err) {
    // Quiet fallback if accountInfo is unavailable
  }

  // 2. Await Lifeform Bonuses (Experience & species data — fetched once on login bootstrap; maintained passively via discovery messages & component=lfbonuses DOM)
  try {
    const sbRes = await sbPromise;
    if (sbRes && sbRes.ok && sbRes.type !== 'opaqueredirect') {
      const sbText = await sbRes.text();
      const trimmed = sbText ? sbText.trim() : '';
      if (trimmed && !trimmed.startsWith('<') && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
        const sbJson = JSON.parse(trimmed);
        const rawSpecies = sbJson?.speciesInformation || sbJson?.species || sbJson?.data?.species;
        if (Array.isArray(rawSpecies) && rawSpecies.length > 0) {
          lifeformExperienceData = rawSpecies.map((s: any) => ({
            id: Number(s.id),
            lifeformId: Number(s.id > 700 ? s.id - 700 : s.id),
            level: Number(s.level || 0),
            bonus: Number(s.bonus || 0),
            currentExp: Number(s.xp !== undefined ? s.xp : (s.currentExp || 0)),
            nextLevelExp: Number(s.xpToNextLevel !== undefined ? s.xpToNextLevel : (s.nextLevelExp || 100)),
            xp: Number(s.xp !== undefined ? s.xp : (s.currentExp || 0)),
            xpToNextLevel: Number(s.xpToNextLevel !== undefined ? s.xpToNextLevel : (s.nextLevelExp || 100))
          }));
        } else if (rawSpecies && typeof rawSpecies === 'object') {
          lifeformExperienceData = rawSpecies;
        }
      }
    }
  } catch (e) {}

  // 3. Await Import/Export Info (tracks daily & 6x/day event mystery container status)
  try {
    const ieRes = await iePromise;
    if (ieRes && ieRes.ok && ieRes.type !== 'opaqueredirect') {
      const ieText = await ieRes.text();
      const trimmed = ieText ? ieText.trim() : '';
      if (trimmed && !trimmed.startsWith('<') && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
        const data = JSON.parse(trimmed);
        const info = {
          name: data.name || undefined,
          rarity: data.rarity || undefined,
          itemText: data.itemText || undefined,
          bargainText: data.bargainText || undefined,
          hasBought: data.hasBought === 'true' || data.hasBought === true,
          gotItem: data.gotItem === 'true' || data.gotItem === true,
          offersLeft: data.offersLeft !== undefined ? Number(data.offersLeft) : undefined,
          price: data.price !== undefined ? Number(data.price) : undefined,
          newAjaxToken: data.newAjaxToken || undefined,
          lastUpdated: Date.now()
        };
        await saveImportExportInfo(info, playerId, universe);
        refreshAssistantBar(playerId);
      }
    }
  } catch (e) {}

  // 4. Await Player Inventory & Production Queue (started concurrently at start-up)
  await invPromise;
  await pqPromise;

  // Count standard buildings, ships, defenses, and lifeform tech for logging
  let totalPlanets = [...planetsData.planets, ...moonsData.planets];
  let supplyCount = 0;
  let stationCount = 0;
  let shipCount = 0;
  let defenseCount = 0;
  let lfBuildingsCount = 0;
  let lfTechsCount = 0;

  totalPlanets.forEach(p => {
    // Standard buildings
    if (p.metalMine) supplyCount++;
    if (p.crystalMine) supplyCount++;
    if (p.deuteriumMine) supplyCount++;
    if (p.solarPlant) supplyCount++;
    if (p.fusionReactor) supplyCount++;
    if (p.metalStorage) supplyCount++;
    if (p.crystalStorage) supplyCount++;
    if (p.deuteriumStorage) supplyCount++;

    // Facilities
    if (p.roboticsFactory) stationCount++;
    if (p.naniteFactory) stationCount++;
    if (p.shipyard) stationCount++;
    if (p.researchLab) stationCount++;
    if (p.terraformer) stationCount++;
    if (p.missileSilo) stationCount++;
    if (p.spaceDock) stationCount++;
    if (p.lunarBase) stationCount++;
    if (p.sensorPhalanx) stationCount++;
    if (p.jumpGate) stationCount++;

    // Ships
    if (p.ships) {
      Object.values(p.ships).forEach((count: any) => { if (Number(count) > 0) shipCount += Number(count); });
    }

    // Defenses
    if (p.defenses) {
      Object.values(p.defenses).forEach((count: any) => { if (Number(count) > 0) defenseCount += Number(count); });
    }

    // Lifeforms
    if (p.lifeformBuildings) {
      p.lifeformBuildings.forEach((b: any) => { if (b.level > 0) lfBuildingsCount++; });
    }
    if (p.lifeformSetup) {
      p.lifeformSetup.forEach((t: any) => { if (t.level > 0) lfTechsCount++; });
    }
  });

  const researchCount = Object.keys(planetsData.research).length;


  // Scrape the active sidebar planet list to capture user-assigned planet names and images
  const planetsList = scrapePlanetList();
  const sidebarNameMap = new Map<string, string>();
  const sidebarImgMap = new Map<string, string>();
  const sidebarCoordsMap = new Map<string, string>();
  planetsList.forEach(sp => {
    if (sp.id) {
      const sId = String(sp.id);
      if (sp.name && sp.name !== 'Planet' && sp.name !== 'Moon') {
        sidebarNameMap.set(sId, sp.name);
      }
      if (sp.imgUrl) {
        sidebarImgMap.set(sId, sp.imgUrl);
      }
      if (sp.coords && sp.coords !== '0:0:0' && !sp.coords.includes('0:0:0')) {
        sidebarCoordsMap.set(sId, sp.coords);
      }
    }
  });

  // Fallback to planetsList from sidebar if API returned 0 entities
  if (totalPlanets.length === 0 && planetsList.length > 0) {
    totalPlanets = planetsList.map(sp => ({
      id: String(sp.id),
      name: sp.name,
      coords: sp.coords,
      type: sp.type || 'planet',
      imgUrl: sp.imgUrl,
      ships: {},
      defenses: {},
      lastUpdated: Date.now()
    }));
  }

  // Enrich any missing/invalid coordinates on totalPlanets from sidebar
  totalPlanets.forEach(p => {
    if (!p.coords || p.coords === '0:0:0' || p.coords.includes('0:0:0') || !/^\d+:\d+:\d+$/.test(String(p.coords).trim())) {
      const sbCoords = sidebarCoordsMap.get(String(p.id));
      if (sbCoords) p.coords = sbCoords;
    }
  });

  // Coordinate integrity validator
  const isValidCoord = (c?: string) => Boolean(c && c !== "0:0:0" && !c.includes("0:0:0") && /^\d+:\d+:\d+$/.test(String(c).trim()));

  // FAILSAFE 1: Verify incoming sync data validity before touching IndexedDB
  let isSyncDataValid = (totalPlanets.length >= 1 || planetsList.length >= 1);

  if (isSyncDataValid && !totalPlanets.some(p => p.id && isValidCoord(p.coords)) && planetsList.length > 0) {
    totalPlanets = planetsList.map(sp => ({
      id: String(sp.id),
      name: sp.name,
      coords: sp.coords,
      type: sp.type || 'planet',
      imgUrl: sp.imgUrl,
      ships: {},
      defenses: {},
      lastUpdated: Date.now()
    }));
  }

  isSyncDataValid = isSyncDataValid && totalPlanets.length >= 1;

  let authoritativePlanets: any[] = [];

  if (isSyncDataValid) {
    // Read existing planets from db.planets to ensure non-destructive monotonic merge
    let existingMap = new Map<string, any>();
    try {
      const pidVariants = [playerId, String(playerId), Number(playerId)].filter(v => v !== undefined && v !== null && !isNaN(v as any));
      const existingPlanets = await db.planets.where('playerId').anyOf(pidVariants).toArray();
      existingMap = new Map<string, any>(existingPlanets.map(ep => [String(ep.id), ep]));
    } catch (e) {
      console.debug('OGame Nexus: Could not read existing planets from IndexedDB:', e);
    }

    // FAILSAFE 2: Mass Drop Protection (more than 50% entities dropped unexpectedly)
    // Bypass when syncedViaAccountInfo is true: valid accountInfo is the authoritative source of truth for planets & moons.
    const isDropSuspicious = !syncedViaAccountInfo && existingMap.size > 2 && totalPlanets.length < Math.floor(existingMap.size * 0.5);

    if (isDropSuspicious) {
      console.warn(`[OGame Nexus Sync] Mass drop protection triggered: incoming entities (${totalPlanets.length}) dropped >50% compared to existing (${existingMap.size}). Aborting database overwrite to protect empire data.`);
    } else {
      // Source of Truth: totalPlanets from background sync (externaldataexport & empire AJAX)
      // Contains the full 32 entities (all planets & moons) with true, real-time server coordinates,
      // storage levels, mine levels, tech setups, ships, defenses, and resources.
      authoritativePlanets = totalPlanets.map(p => {
        const sId = String(p.id);
        const existing = existingMap.get(sId);
        const customName = sidebarNameMap.get(sId);

        // Authoritative server data (accountInfo / empire AJAX) provides exact per-planet building levels.
        // Trust server values directly when present so demolished or previously smeared levels self-heal cleanly.
        const hasAuthBuildings = syncedViaAccountInfo || planetsData.planets.length > 0;
        const pickLvl = (serverVal: number | undefined, existingVal: number | undefined) => {
          if (hasAuthBuildings && serverVal !== undefined) return Math.max(0, Number(serverVal) || 0);
          return Math.max(existingVal || 0, serverVal || 0);
        };

        const resolvedMetalMine = pickLvl(p.metalMine, existing?.metalMine);
        const resolvedCrystalMine = pickLvl(p.crystalMine, existing?.crystalMine);
        const resolvedDeutMine = pickLvl(p.deuteriumMine, existing?.deuteriumMine);
        const resolvedSolarPlant = pickLvl(p.solarPlant, existing?.solarPlant);
        const resolvedFusionReactor = pickLvl(p.fusionReactor, existing?.fusionReactor);
        const resolvedSolarSatellites = pickLvl(p.solarSatellites, existing?.solarSatellites);

        const resolvedMetalStorage = pickLvl(p.metalStorage, existing?.metalStorage);
        const resolvedCrystalStorage = pickLvl(p.crystalStorage, existing?.crystalStorage);
        const resolvedDeuteriumStorage = pickLvl(p.deuteriumStorage, existing?.deuteriumStorage);

        // Storage capacity calculation
        const isTraderAlliance = allianceClassFromApi === 2;
        const calcCap = (lvl: number) => {
          const l = Math.max(0, lvl || 0);
          const base = 5000 * Math.floor(2.5 * Math.exp((20 / 33) * l));
          return isTraderAlliance && l > 0 ? Math.floor(base * 1.10) : base;
        };

        // Coordinate integrity: Server API is authoritative! If p.coords is valid, prioritize it (reflects relocations)
        const isValidCoord = (c?: string) => Boolean(c && c !== "0:0:0" && !c.includes("0:0:0") && /^\d+:\d+:\d+$/.test(String(c).trim()));
        const validCoords = isValidCoord(p.coords)
          ? String(p.coords).trim()
          : (isValidCoord(existing?.coords) ? String(existing!.coords).trim() : "0:0:0");

        return {
          ...(existing || {}),
          ...p,
          id: sId,
          playerId: String(playerId),
          coords: validCoords,
          name: (customName && customName !== 'Planet' && customName !== 'Moon')
            ? customName
            : (existing?.name && existing.name !== 'Planet' && existing.name !== 'Moon'
                ? existing.name
                : (p.name || (p.type === 'moon' ? 'Moon' : 'Planet'))),
          imgUrl: sidebarImgMap.get(sId) || p.imgUrl || existing?.imgUrl,
          metalMine: resolvedMetalMine,
          crystalMine: resolvedCrystalMine,
          deuteriumMine: resolvedDeutMine,
          solarPlant: resolvedSolarPlant,
          fusionReactor: resolvedFusionReactor,
          solarSatellites: resolvedSolarSatellites,
          metalStorage: resolvedMetalStorage,
          crystalStorage: resolvedCrystalStorage,
          deuteriumStorage: resolvedDeuteriumStorage,
          metalCapacity: calcCap(resolvedMetalStorage),
          crystalCapacity: calcCap(resolvedCrystalStorage),
          deuteriumCapacity: calcCap(resolvedDeuteriumStorage),
          roboticsFactory: pickLvl(p.roboticsFactory, existing?.roboticsFactory),
          shipyard: pickLvl(p.shipyard, existing?.shipyard),
          researchLab: pickLvl(p.researchLab, existing?.researchLab),
          allianceDepot: pickLvl(p.allianceDepot, existing?.allianceDepot),
          missileSilo: pickLvl(p.missileSilo, existing?.missileSilo),
          naniteFactory: pickLvl(p.naniteFactory, existing?.naniteFactory),
          terraformer: pickLvl(p.terraformer, existing?.terraformer),
          spaceDock: pickLvl(p.spaceDock, existing?.spaceDock),
          lunarBase: pickLvl(p.lunarBase, existing?.lunarBase),
          sensorPhalanx: pickLvl(p.sensorPhalanx, existing?.sensorPhalanx),
          jumpGate: pickLvl(p.jumpGate, existing?.jumpGate),
          iaScanner: pickLvl(p.iaScanner, existing?.iaScanner),
          lastUpdated: Date.now()
        };
      });

      // Directly update Dexie IndexedDB with authoritative server data as source of truth
      try {
        if (authoritativePlanets.length > 0) {
          await db.planets.bulkPut(authoritativePlanets as any);
        }
      } catch (directDbErr) {
        console.debug('OGame Nexus: Direct db.planets bulkPut error:', directDbErr);
      }
    }
  } else {
    console.warn('[OGame Nexus Sync] Background sync returned invalid or empty entity list. Aborting database update to protect existing empire data.');
  }

  // Get active planet ID
  const activePlanetId = getActivePlanetId();

  // Fallback check if hasAnomaliesDetected is still undefined
  if (hasAnomaliesDetected === undefined) {
    const domHasOrion = Boolean(document.querySelector('a[href*="component=orion"], [data-technology="45"], #technology_45, .orionTabContent, #orionscanner, #scanner, #scannerResultHolder'));
    if (domHasOrion) {
      hasAnomaliesDetected = true;
    } else {
      try {
        const stored = localStorage.getItem('ognexus_has_anomalies');
        if (stored !== null) hasAnomaliesDetected = stored === 'true';
      } catch (e) {}
    }
  }

  // Send SYNC_SESSION to the background script and await DB write completion (3s safety cap)
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => { if (!settled) { settled = true; resolve(); } };
    const timer = setTimeout(finish, 3000);
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) {
        chrome.runtime.sendMessage({
          type: "SYNC_SESSION",
          data: {
            isFullPlanetList: isSyncDataValid && authoritativePlanets.length > 0,
            isAuthoritativeServerSync: syncedViaAccountInfo || planetsData.planets.length > 0,
            account: {
              playerId,
              playerName,
              universe: getMetaContent("ogame-universe") || "unknown",
              universeName: getMetaContent("ogame-universe-name") || "unknown",
              allianceId: getMetaContent("ogame-alliance-id") || undefined,
              allianceName: getMetaContent("ogame-alliance-name") || undefined,
              allianceTag: getMetaContent("ogame-alliance-tag") || undefined,
              serverUrl: window.location.origin,
              playerClass: playerClassFromApi !== undefined ? playerClassFromApi : scrapePlayerClass(),
              allianceClass: allianceClassFromApi !== undefined ? allianceClassFromApi : scrapeAllianceClass(),
              hasAnomalies: hasAnomaliesDetected,
              ...scrapeOfficers()
            },
            planets: authoritativePlanets.length > 0 ? authoritativePlanets : totalPlanets,
            activePlanetId,
            lifeformId: scrapeLifeformId(),
            researches: Object.entries(planetsData.research).map(([id, level]) => ({ id: parseInt(id), level })),
            lifeformExperience: lifeformExperienceData || undefined,
            empire: {
              planets: authoritativePlanets.length > 0 ? authoritativePlanets : totalPlanets,
              research: planetsData.research
            }
          }
        }, () => {
          void chrome.runtime.lastError;
          clearTimeout(timer);
          finish();
        });
      } else {
        clearTimeout(timer);
        finish();
      }
    } catch {
      clearTimeout(timer);
      finish();
    }
  });

  // Refresh Nexus Overseer with latest synced data
  refreshAssistantBar(playerId);

  // Await proactive flying fleet movements sync (started concurrently at start-up)
  try {
    await fleetPromise;
  } catch (fleetErr) {
    console.debug('OGame Nexus: Error syncing flying fleets during empire sync', fleetErr);
  }

  console.log(
    `%c[OGame Nexus Sync] Background Sync Complete:`,
    'color: #00f2ff; font-weight: bold; font-size: 12px;',
    {
      playerId,
      playerName,
      playerClass: playerClassFromApi !== undefined ? playerClassFromApi : scrapePlayerClass(),
      allianceClass: allianceClassFromApi !== undefined ? allianceClassFromApi : scrapeAllianceClass(),
      officers: scrapeOfficers(),
      syncedVia: syncedViaAccountInfo ? (moonsData.planets.length > 0 ? 'externaldataexport + moon AJAX' : 'externaldataexport') : 'empire AJAX',
      planetsCount: planetsData.planets.length,
      moonsCount: moonsData.planets.length,
      totalEntities: totalPlanets.length,
      researchesCount: researchCount,
      lifeformTechsCount: lfTechsCount,
      lifeformBuildingsCount: lfBuildingsCount,
      planets: totalPlanets.map(p => ({
        id: p.id,
        name: p.name,
        type: p.type || 'planet',
        coords: p.coords,
        lifeformId: p.lifeformId,
        mines: {
          metal: p.metalMine,
          crystal: p.crystalMine,
          deuterium: p.deuteriumMine
        },
        storage: {
          metal: p.metalStorage,
          crystal: p.crystalStorage,
          deuterium: p.deuteriumStorage,
          deuteriumCap: p.deuteriumCapacity
        },
        activeItems: p.activeItems || [],
        lifeformSetup: p.lifeformSetup,
        lifeformBuildings: p.lifeformBuildings,
        resources: p.resources,
        ships: p.ships,
        defenses: p.defenses
      }))
    }
  );
}


async function initLowAnimationMode() {
  try {
    const localData = await chrome.storage.local.get('globalSettings');
    const enabled = localData?.globalSettings?.lowAnimationMode || false;
    if (enabled) {
      document.body.classList.add('low-animation');
    } else {
      document.body.classList.remove('low-animation');
    }
  } catch (e) {
    console.error("OGame Nexus: Error loading low animation setting", e);
  }

  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'local' && changes.globalSettings) {
        const newSettings = changes.globalSettings.newValue;
        if (newSettings && newSettings.lowAnimationMode !== undefined) {
          if (newSettings.lowAnimationMode) {
            document.body.classList.add('low-animation');
          } else {
            document.body.classList.remove('low-animation');
          }
        }
      }
    });
  }
}

if (!IS_EXTENSION_DISABLED) {
  initLowAnimationMode();

  // Listen for raw messages response from MAIN world pageContext.ts
  window.addEventListener('ogame-nexus-response-raw-messages', (event: any) => {
    // CRITICAL: NEVER process raw messages if user is not on page 1 of the section
    if (!isMessagePageOne()) {
      return;
    }

    const content = event.detail?.content;
    if (Array.isArray(content) && content.length > 0) {
      const playerId = getMetaContent("ogame-player-id");
      if (playerId) {
        const activeSubtab = getActiveMessageSubtabId();
        const isExpeditionsTabActive = activeSubtab === '22';
        const isCombatsTabActive = activeSubtab === '21';
        const isAllFleetsTabActive = activeSubtab === '20';

        const isCommTab = !!document.querySelector('div.singleTab.marker[data-category-id="1"]') ||
                          !!document.querySelector('div.innerTabItem.active[data-subtab-id="10"]') ||
                          !!document.querySelector('div.innerTabItem.active[data-subtab-id="11"]') ||
                          !!document.querySelector('div.innerTabItem.active[data-subtab-id="12"]') ||
                          !!document.querySelector('div.innerTabItem.active[data-subtab-id="13"]') ||
                          !!document.querySelector('div.innerTabItem.active[data-subtab-id="14"]');

        // Only run raw espionage tracking if we are NOT on a fleet-specific tab (Expeditions/Combats) and not Comm
        if (!isCommTab && !isExpeditionsTabActive && !isCombatsTabActive) {
          trackRawEspionageReports(playerId, content);
        }

        if (isFleetMessageTabActive()) {
          // Only run expeditions tracker if on Expeditions tab or All Fleets tab
          if (isExpeditionsTabActive || isAllFleetsTabActive) {
            trackRawExpeditions(playerId, content);
            trackRawLifeformDiscoveries(playerId, content);
          }

          // Only run combat tracker if on Combats tab or All Fleets tab
          if (isCombatsTabActive || isAllFleetsTabActive) {
            trackRawCombatReports(playerId, content);
          }
        }
      }
    }
  });
}

// Login-once bootstrap sync (v1.3.3): runs core endpoints ONCE on fresh login / browser start /
// empty cache, then relies on passive DOM scraping, passive AJAX observation, and client-side timers
// (0 repeated /game/ endpoint calls during normal navigation).
async function checkLoginBootstrapSync() {
  try {
    const playerId = getMetaContent("ogame-player-id");
    const playerName = getMetaContent("ogame-player-name");
    const universe = getMetaContent("ogame-universe") || window.location.hostname;
    // Only attempt bootstrap if player has an active in-game session loaded
    if (!playerId || !playerName) return;

    const decision = await shouldRunLoginBootstrap(universe, playerId);
    if (!decision.shouldRun) {
      return;
    }

    const now = Date.now();
    // Atomically mark bootstrapped BEFORE launching network calls to prevent multi-tab race bursts
    await markLoginBootstrapped(universe, playerId, now);
    await chrome.storage.local.set({ 'last_empire_sync_time': now });

    try {
      console.debug(`[OGame Nexus Sync] Running login bootstrap (${decision.reason}) for ${universe} / ${playerId}`);
      await performBackgroundEmpireSync(false);

      // Update badge if modal is open
      const badge = document.getElementById('og-nexus-modal-sync-badge');
      if (badge) {
        badge.textContent = 'Game Synced: Just now';
      }
      safeSendMessage({ type: 'CLOUD_SYNC_ENTRY_CHECK', reason: 'login_bootstrap' });
    } catch (syncErr) {
      // Revert bootstrap flag so the next active page navigation can retry once
      await clearAccountBootstrapFlag(universe, playerId);
    }
  } catch (err: any) {
    // Quietly ignore context invalidation on extension reload
  }
}

if (!IS_EXTENSION_DISABLED) {
  // Register shared user-click Empire Sync handler (used by both Overseer Sync & Nexus Terminal Game Synced)
  registerOverseerSyncHandler(async (event: MouseEvent) => {
    // Take OGameRequestGuard ticket synchronously while click event is being dispatched
    const ticket = createTicket(event);
    await performBackgroundEmpireSync(true, ticket);

    const now = Date.now();
    const currentPlayerId = getMetaContent("ogame-player-id");
    const currentUniverse = getMetaContent("ogame-universe") || window.location.hostname;
    if (currentPlayerId) {
      await markLoginBootstrapped(currentUniverse, currentPlayerId, now);
    }
    try {
      await chrome.storage.local.set({ 'last_empire_sync_time': now });
    } catch { }

    if (currentPlayerId) {
      await refreshAssistantBar(currentPlayerId);
    }
  });

  // Check login bootstrap ONCE immediately on page load, safely inside the 3.0s PAGE_LOAD window
  setTimeout(checkLoginBootstrapSync, 50);

  // NOTE: BANNED BY GAMEFORGE - NEVER ADD A REPETITIVE TIMER / INTERVAL HERE!
  // Standing periodic polling on a timer (e.g. setInterval) is strictly forbidden under
  // Gameforge Forbidden Features Category 5. Sync must ONLY be triggered by active player navigation.

  document.addEventListener('change', (e) => {
    const target = e.target as HTMLElement;
    if (target && (target.tagName === 'SELECT' || target.tagName === 'INPUT')) {
      if (window.location.href.toLowerCase().includes("resourcesettings")) {
        scrapeAndSync();
      }
    }
  });

  document.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const logoutLink = target?.closest?.('a[href*="logout"]');
    if (logoutLink) {
      const pId = getMetaContent("ogame-player-id");
      const uni = getMetaContent("ogame-universe") || window.location.hostname;
      if (pId) {
        clearAccountBootstrapFlag(uni, pId);
      }
      return;
    }

    const isCalcBtn = target && (
      target.id === 'recalculate' || 
      target.classList.contains('button') || 
      target.classList.contains('btn_blue') ||
      target.textContent?.toLowerCase().includes('recalculate') ||
      target.textContent?.toLowerCase().includes('calculate') ||
      target.textContent?.toLowerCase().includes('berechnen')
    );
    if (isCalcBtn) {
      if (window.location.href.toLowerCase().includes("resourcesettings")) {
        setTimeout(scrapeAndSync, 500);
      }
    }
  });

  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (msg?.type === "GET_PAGE_PLAYER_INFO") {
        const playerId = getMetaContent("ogame-player-id");
        const universe = getMetaContent("ogame-universe");
        sendResponse({ playerId, universe });
        return true;
      }
    });
  }
}


