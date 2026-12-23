/**
 * Parsing utilities for OGame HTML content.
 * These rely on Regex for Service Worker compatibility (no DOM available).
 */

export interface ScrapedProduction {
    metal: number;
    crystal: number;
    deuterium: number;
    metalCapacity?: number;
    crystalCapacity?: number;
    deuteriumCapacity?: number;
    productionSettings?: {
        metalMine?: number;
        crystalMine?: number;
        deuteriumMine?: number;
        solarPlant?: number;
        fusionReactor?: number;
        solarSatellites?: number;
        crawlers?: number;
    };
    lastUpdated: number;
}

export interface ScrapedOverview {
    diameter?: number;
    fieldsUsed?: number;
    fieldsTotal?: number;
    tempMin?: number;
    tempMax?: number;
    coords?: string;
    score?: number;
    rank?: number;
    totalPlayers?: number;
    honorPoints?: number;
    lifeformId?: number;
    activeItemsMap?: { [uuid: string]: { iconUrl: string, rarityClass: string, name: string } };
}

export function parseProduction(html: string): ScrapedProduction | null {
    const summaryMatch = html.match(/<tr[^>]*class="[^"]*summaryHourly[^"]*"[^>]*>([\s\S]*?)<\/tr>/);
    if (!summaryMatch) return null;

    const rowContent = summaryMatch[1];

    const getVal = (idx: number) => {
        const tdRegex = new RegExp(`<td[^>]*data-resourceidx=["']${idx}["'][^>]*>([\\s\\S]*?)<\\/td>`, 'i');
        const tdMatch = rowContent.match(tdRegex);
        if (!tdMatch) return 0;

        const tdContent = tdMatch[1];
        const valueMatch = tdContent.match(/(?:data-tooltip-title|title)=["']([^"']+)["']/i);

        if (valueMatch) {
            const titleContent = valueMatch[1];
            const numberMatches = titleContent.match(/[\d,.]+/g);
            if (numberMatches) {
                const rawValue = numberMatches[numberMatches.length - 1];
                const cleaned = rawValue.replace(/,/g, '');
                const val = parseFloat(cleaned);
                if (!isNaN(val)) return val;
            }
        }
        return 0;
    };

    const data: ScrapedProduction = {
        metal: getVal(0),
        crystal: getVal(1),
        deuterium: getVal(2),
        lastUpdated: Date.now()
    };

    // Extract Storage Capacity
    // Try to find the row by class first (usually 'alt' right after summaryHourly)
    // Or look for any row containing a cell that looks like "Storage capacity" or has 3+ numeric value cells
    let storageRow = null;
    const rows = html.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];
    const summaryIdx = rows.findIndex(r => r.includes('summaryHourly'));

    if (summaryIdx !== -1 && rows.length > summaryIdx + 1) {
        // Usually it's the next 'alt' row
        for (let i = summaryIdx + 1; i < summaryIdx + 4 && i < rows.length; i++) {
            if (rows[i].includes('class="alt"') || rows[i].toLowerCase().includes('storage')) {
                storageRow = rows[i];
                break;
            }
        }
    }

    if (storageRow) {
        // console.log('Background: Found potential storage row');
        // Look for td elements - being generous with classes
        const tdPattern = /<td[^>]*>([\s\S]*?)<\/td>/gi;
        const tdMatches = [...storageRow.matchAll(tdPattern)];

        // OGame production table has: Resource Name | Metal | Crystal | Deuterium | (sometimes Energy)
        // We want indices 1, 2, 3 (skipping the label)
        if (tdMatches.length >= 4) {
            for (let i = 1; i <= 3; i++) {
                const tdContent = tdMatches[i][1];
                // Check tooltip for exact value
                const valMatch = tdContent.match(/(?:data-tooltip-title|title)=["']([\d,.]+)["']/i);
                if (valMatch) {
                    const val = parseInt(valMatch[1].replace(/[,.]/g, ''));
                    if (i === 1) data.metalCapacity = val;
                    else if (i === 2) data.crystalCapacity = val;
                    else if (i === 3) data.deuteriumCapacity = val;
                    // console.log(`Background: Extracted capacity ${i}: ${val}`);
                } else {
                    // Fallback: parse text content (remove tags and non-numeric chars)
                    const text = tdContent.replace(/<[^>]*>/g, '').trim();
                    const numMatch = text.match(/[\d,.]+/);
                    if (numMatch) {
                        let val = parseFloat(numMatch[0].replace(/,/g, ''));
                        // Handle shorthand like 1.4M or 252M
                        if (text.toUpperCase().includes('M')) val *= 1000000;
                        else if (text.toUpperCase().includes('K')) val *= 1000;
                        else if (text.toUpperCase().includes('G') || text.toUpperCase().includes('B')) val *= 1000000000;

                        if (i === 1 && !data.metalCapacity) data.metalCapacity = Math.floor(val);
                        else if (i === 2 && !data.crystalCapacity) data.crystalCapacity = Math.floor(val);
                        else if (i === 3 && !data.deuteriumCapacity) data.deuteriumCapacity = Math.floor(val);
                    }
                }
            }
        } else {
            console.warn('Background: Storage row found but not enough cells');
        }
    } else {
        console.warn('Background: Storage capacity row not found in HTML');
    }

    // Extract production settings percentages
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

    const settings: Record<string, number> = {};
    const selectRegex = /<select[^>]*?name=["'](?:productionFactor\[(\d+)\]|last(\d+))["'][^>]*>([\s\S]*?)<\/select>/gi;
    let sMatch;
    while ((sMatch = selectRegex.exec(html)) !== null) {
        const techId = parseInt(sMatch[1] || sMatch[2], 10);
        const optionsHtml = sMatch[3];
        const selectedMatch = optionsHtml.match(/<option[^>]*?value=["'](\d+)["'][^>]*?selected/i) || 
                              optionsHtml.match(/<option[^>]*?selected[^>]*?value=["'](\d+)["']/i);
        const key = mapTechIdToSettingKey(techId);
        if (key && selectedMatch) {
            settings[key] = parseInt(selectedMatch[1], 10);
        }
    }

    const rowRegex = /<tr[^>]*?data-techid=["'](\d+)["'][^>]*>[\s\S]*?<a[^>]*?data-value=["'](\d+)["']/gi;
    let rMatch;
    while ((rMatch = rowRegex.exec(html)) !== null) {
        const techId = parseInt(rMatch[1], 10);
        const val = parseInt(rMatch[2], 10);
        const key = mapTechIdToSettingKey(techId);
        if (key && !isNaN(val) && settings[key] === undefined) {
            settings[key] = val;
        }
    }

    if (Object.keys(settings).length > 0) {
        data.productionSettings = settings;
    }

    return data;
}

export function parseOverview(html: string): ScrapedOverview {
    const data: ScrapedOverview = {};

    // 1. Diameter & Fields: <span id="diameterContentField">12,800km (<span>244</span> / <span>245</span>)</span>
    const diameterMatch = html.match(/id=["']diameterContentField["'][^>]*>([\s\S]*?)<\/span>/i);
    if (diameterMatch) {
        const content = diameterMatch[1];
        // Diameter
        const dMatch = content.match(/([\d,.]+)\s*km/i);
        if (dMatch) data.diameter = parseInt(dMatch[1].replace(/[,.]/g, ''));

        // Fields: More robust, look for numbers separated by slash
        const fMatch = content.match(/(\d+)\s*\/\s*(\d+)/);
        if (fMatch) {
            data.fieldsUsed = parseInt(fMatch[1]);
            data.fieldsTotal = parseInt(fMatch[2]);
        }
    }

    // 2. Temperature: <span id="temperatureContentField">-19°C to 21°C</span>
    const tempMatch = html.match(/id=["']temperatureContentField["'][^>]*>([\s\S]*?)<\/span>/i);
    if (tempMatch) {
        const content = tempMatch[1];
        const temps = content.match(/(-?\d+)/g);
        if (temps && temps.length >= 2) {
            data.tempMin = parseInt(temps[0]);
            data.tempMax = parseInt(temps[1]);
        }
    }

    // 3. Position: <span id="positionContentField">...>[5:160:6]</a></span>
    const posMatch = html.match(/id=["']positionContentField["'][^>]*>[\s\S]*?\[(\d+:\d+:\d+)\][\s\S]*?<\/span>/i);
    if (posMatch) {
        data.coords = posMatch[1];
    }

    // 4. Score & Rank: <span id="scoreContentField">...>235,214,806 (Place 16 of 615)</a></span>
    const scoreBlockMatch = html.match(/id=["']scoreContentField["'][^>]*>([\s\S]*?)<\/span>/i);
    if (scoreBlockMatch) {
        const textInside = scoreBlockMatch[1].replace(/<[^>]+>/g, '').trim();
        const beforeParen = textInside.split('(')[0]?.trim();
        if (beforeParen) {
            const digits = beforeParen.replace(/[^\d]/g, '');
            if (digits) {
                data.score = parseInt(digits, 10);
            }
        }
        const parenSection = textInside.match(/\(([^)]+)\)/);
        if (parenSection) {
            const nums = parenSection[1].match(/\d+(?:[.,\s\u00A0]\d+)*/g);
            if (nums && nums.length >= 2) {
                data.rank = parseInt(nums[0].replace(/[^\d]/g, ''), 10);
                data.totalPlayers = parseInt(nums[1].replace(/[^\d]/g, ''), 10);
            }
        }
    }

    // 5. Honour: <span id="honorContentField">135,551</span> or <span id="honorContentField">-131,222</span>
    const honorMatch = html.match(/id=["']honorContentField["'][^>]*>(-?[\d.,\s\u00A0]+)<\/span>/i);
    if (honorMatch) {
        data.honorPoints = parseInt(honorMatch[1].replace(/[.,\s\u00A0]/g, ''), 10);
    }

    // 6. Lifeform Species: <div class="lifeform-item-icon small lifeform3"></div>
    const lfMatch = html.match(/class=["']lifeform-item-icon\s+small\s+lifeform(\d+)["']/i);
    if (lfMatch) {
        data.lifeformId = parseInt(lfMatch[1]);
    }

    // 7. Active Items Bar HTML (Pairs itemUuid directly with img src and rarity class)
    const activeItemsMap: { [uuid: string]: { iconUrl: string, rarityClass: string, name: string } } = {};
    const itemRegex = /data-uuid=["']([^"']+)["'][\s\S]*?class=["']([^"']*active_item[^"']*)["'][\s\S]*?<img[^>]+src=["']([^"']+)["'][^>]*alt=["']([^"']*)["']/gi;
    let itemMatch;
    while ((itemMatch = itemRegex.exec(html)) !== null) {
        const uuid = itemMatch[1];
        const classStr = itemMatch[2];
        const src = itemMatch[3];
        const alt = itemMatch[4];

        const rarityMatch = classStr.match(/r_\w+/);
        const rarityClass = rarityMatch ? rarityMatch[0] : '';

        activeItemsMap[uuid] = {
            iconUrl: src,
            rarityClass,
            name: alt
        };
    }
    if (Object.keys(activeItemsMap).length > 0) {
        data.activeItemsMap = activeItemsMap;
    }

    return data;
}

export interface ScrapedPlayerData {
    positions: { [type: string]: { score: number, rank: number, ships?: number } };
    planets: Array<{ id: string, name: string, coords: string, size?: number, moon?: { id: string, name: string, size?: number } }>;
    alliance?: { id: string, name: string, tag: string };
}

export function parsePlayerDataXml(xml: string): ScrapedPlayerData {
    const data: ScrapedPlayerData = {
        positions: {},
        planets: []
    };

    // 1. Parse Positions
    const posMatches = xml.matchAll(/<position type=["'](\d+)["'] score=["']([\d.-]+)["'](?: ships=["'](\d+)["'])?>(\d+)<\/position>/g);
    for (const match of posMatches) {
        data.positions[match[1]] = {
            score: parseFloat(match[2]),
            ships: match[3] ? parseInt(match[3]) : undefined,
            rank: parseInt(match[4])
        };
    }

    // 2. Parse Planets and Moons
    // We match planet blocks and then moons inside them
    const planetBlocks = xml.matchAll(/<planet id=["'](\d+)["'] name=["']([^"']+)["'] coords=["']([^"']+)["'](?: size=["'](\d+)["'])?>([\s\S]*?)<\/planet>/g);
    for (const pMatch of planetBlocks) {
        const planetId = pMatch[1];
        const planetName = pMatch[2];
        const coords = pMatch[3];
        const planetSize = pMatch[4] ? parseInt(pMatch[4]) : undefined;
        const innerContent = pMatch[5];

        let moonData;
        const moonMatch = innerContent.match(/<moon id=["'](\d+)["'] name=["']([^"']+)["'] size=["'](\d+)["']\/>/);
        if (moonMatch) {
            moonData = {
                id: moonMatch[1],
                name: moonMatch[2],
                size: parseInt(moonMatch[3])
            };
        }

        data.planets.push({
            id: planetId,
            name: planetName,
            coords: coords,
            size: planetSize,
            moon: moonData
        });
    }

    // 3. Alliance
    const allianceMatch = xml.match(/<alliance id=["'](\d+)["']>[\s\S]*?<name>([^<]+)<\/name>[\s\S]*?<tag>([^<]+)<\/tag>[\s\S]*?<\/alliance>/);
    if (allianceMatch) {
        data.alliance = {
            id: allianceMatch[1],
            name: allianceMatch[2],
            tag: allianceMatch[3]
        };
    }

    return data;
}

export interface ScrapedSupplies {
    metalMine?: number;
    crystalMine?: number;
    deuteriumMine?: number;
    solarPlant?: number;
    fusionReactor?: number;
    solarSatellites?: number;
    metalStorage?: number;
    crystalStorage?: number;
    deuteriumStorage?: number;
    crawlers?: number;
}

export function parseSupplies(html: string): ScrapedSupplies {
    const data: ScrapedSupplies = {};

    const getLevelByTechId = (techId: number) => {
        const regex = new RegExp(`(<li[^>]*data-technology=["']${techId}["'][^>]*>)([\\s\\S]*?)class=["']level["'][^>]*data-value=["'](\\d+)["']`, "i");
        const match = html.match(regex);
        if (match) {
            const liTag = match[1];
            const innerContent = match[2];
            let level = parseInt(match[3], 10);
            const isUpgrading = liTag.includes('active') && (innerContent.includes('countdown') || innerContent.includes('data-end') || innerContent.includes('timer'));
            if (isUpgrading && level > 0) {
                level--;
            }
            return level;
        }
        return undefined;
    };

    data.metalMine = getLevelByTechId(1);
    data.crystalMine = getLevelByTechId(2);
    data.deuteriumMine = getLevelByTechId(3);
    data.solarPlant = getLevelByTechId(4);
    data.fusionReactor = getLevelByTechId(12);
    data.solarSatellites = getLevelByTechId(212);
    data.crawlers = getLevelByTechId(217);
    data.metalStorage = getLevelByTechId(22);
    data.crystalStorage = getLevelByTechId(23);
    data.deuteriumStorage = getLevelByTechId(24);

    return data;
}
export function parseResearches(html: string): { id: number, level: number }[] | null {
    const researches: { id: number, level: number }[] = [];
    const liRegex = /<li[^>]*class=["'][^"']*technology[^"']*["'][^>]*data-technology=["'](\d+)["'][^>]*>([\s\S]*?)<\/li>/gi;
    const levelRegex = /class=["']level["'][^>]*data-value=["'](\d+)["']/i;

    let match;
    while ((match = liRegex.exec(html)) !== null) {
        const id = parseInt(match[1]);
        const innerContent = match[2];
        const levelMatch = innerContent.match(levelRegex);
        if (levelMatch) {
            let level = parseInt(levelMatch[1]);
            const liTag = match[0].split('>')[0];
            const isResearching = liTag.includes('active') && (innerContent.includes('countdown') || innerContent.includes('data-end') || innerContent.includes('timer'));
            if (isResearching && level > 0) {
                level--;
            }
            researches.push({ id, level });
        }
    }

    return researches.length > 0 ? researches : null;
}

export function parseLifeformResearch(html: string): { slotNumber: number, selectedTechId: number, level: number }[] | null {
    const techSetup: { slotNumber: number, selectedTechId: number, level: number }[] = [];
    const liRegex = /<li[^>]*class=["'][^"']*technology[^"']*["'][^>]*data-technology=["'](\d+)["'][^>]*>([\s\S]*?)<\/li>/gi;
    const levelRegex = /class=["']level["'][^>]*data-value=["'](\d+)["']/i;

    let match;
    while ((match = liRegex.exec(html)) !== null) {
        const ogTechId = match[1];
        if (ogTechId.length === 5) {
            const lfId = parseInt(ogTechId[1]);
            const slotNumber = parseInt(ogTechId.substring(3, 5), 10);
            if (isNaN(lfId) || isNaN(slotNumber)) continue;

            const internalTechId = (slotNumber - 1) * 4 + lfId;
            const innerContent = match[2];
            const levelMatch = innerContent.match(levelRegex);

            if (levelMatch) {
                let level = parseInt(levelMatch[1], 10);
                techSetup.push({
                    slotNumber,
                    selectedTechId: internalTechId,
                    level
                });
            }
        }
    }

    if (techSetup.length === 0) return null;
    return techSetup.sort((a, b) => a.slotNumber - b.slotNumber);
}

export function parseLifeformBuildings(html: string): { id: number, name: string, level: number }[] | null {
    const buildings: { id: number, name: string, level: number }[] = [];
    const liRegex = /<li[^>]*class=["'][^"']*technology[^"']*["'][^>]*data-technology=["'](\d+)["'][^>]*aria-label=["']([^"']+)["'][^>]*>([\s\S]*?)<\/li>/gi;
    const levelRegex = /class=["']level["'][^>]*data-value=["'](\d+)["']/i;

    let match;
    while ((match = liRegex.exec(html)) !== null) {
        const id = parseInt(match[1], 10);
        const name = match[2];
        const innerContent = match[3];
        const levelMatch = innerContent.match(levelRegex);

        if (levelMatch) {
            let level = parseInt(levelMatch[1], 10);
            const liTag = match[0].split('>')[0];
            const isUpgrading = liTag.includes('active') && (innerContent.includes('countdown') || innerContent.includes('data-end') || innerContent.includes('timer'));
            if (isUpgrading && level > 0) {
                level--;
            }
            buildings.push({
                id,
                name,
                level
            });
        }
    }

    return buildings.length > 0 ? buildings : null;
}

export function parseLifeformBonuses(html: string): { experience: any[], currentLifeformId: number | null } {
    const experience: any[] = [];
    let currentLifeformId: number | null = null;

    // Detect active lifeform on the bonuses page
    const lfMatch = html.match(/class=["']lifeform-item-icon[^"']*lifeform(\d+)[^"']*["']/i);
    if (lfMatch) currentLifeformId = parseInt(lfMatch[1], 10);

    // Extract experience data for all lifeforms
    const itemRegex = /<lifeform-item[^>]*>([\s\S]*?)<\/lifeform-item>/gi;
    const iconRegex = /class=["']lifeform-item-icon[^"']*lifeform(\d+)[^"']*["']/i;

    const langLvlPattern = "(?:Level|Stufe|Nivel|Nível|Niveau|Nivå|Livello|Poziom|Stupeň|Seviye|Уровень|Ур\\.?|Szint|Taso|Επίπεδο|Razina|Nivo|Lvl|Lv\\.?)";
    const xpRegex = new RegExp(`(?:data-tooltip-title|title)=["']${langLvlPattern}\\s+(\\d+):\\s*(\\d+)\\s*\\/\\s*(\\d+)`, "i");
    const fallbackXpRegex = new RegExp(`(?:data-tooltip-title|title)=["']${langLvlPattern}\\s*(\\d+)`, "i");
    const textXpRegex = new RegExp(`${langLvlPattern}\\s+(\\d+):\\s*(\\d+)\\s*\\/\\s*(\\d+)`, "i");
    const textLvlRegex = new RegExp(`${langLvlPattern}\\s*(\\d+)`, "i");

    let match;
    while ((match = itemRegex.exec(html)) !== null) {
        const content = match[1];
        const lfMatch = content.match(iconRegex);

        if (lfMatch) {
            const lifeformId = parseInt(lfMatch[1], 10);
            let level = 0;
            let currentExp = 0;
            let nextLevelExp = 100;
            let found = false;

            // Primary Source: Try matching inside the currentlevel class element
            const currentLevelMatch = content.match(/class=["']currentlevel["'][^>]*>([\s\S]*?)<\/div>/i);
            if (currentLevelMatch) {
                const text = currentLevelMatch[1].replace(/<[^>]*>/g, ' '); // remove inner tags like <strong>
                const match = text.match(textLvlRegex);
                if (match) {
                    level = parseInt(match[1], 10);
                    found = true;

                    // Now try to get the XP details if possible
                    const xpMatch = content.match(xpRegex);
                    if (xpMatch) {
                        currentExp = parseInt(xpMatch[2], 10);
                        nextLevelExp = parseInt(xpMatch[3], 10);
                    }
                    if (level >= 100) {
                        currentExp = 100;
                        nextLevelExp = 100;
                    }
                }
            }

            // Fallback 1: Try to find level and experience from xpbar / tooltips first if primary failed
            if (!found) {
                const xpMatch = content.match(xpRegex);
                if (xpMatch) {
                    level = parseInt(xpMatch[1], 10);
                    currentExp = parseInt(xpMatch[2], 10);
                    nextLevelExp = parseInt(xpMatch[3], 10);
                    found = true;
                } else {
                    const fallbackMatch = content.match(fallbackXpRegex);
                    if (fallbackMatch) {
                        level = parseInt(fallbackMatch[1], 10);
                        currentExp = level >= 100 ? 100 : 0;
                        nextLevelExp = level >= 100 ? 100 : 100;
                        found = true;
                    }
                }
            }

            // Fallback 2: Try checking text content of the item itself
            if (!found) {
                // Try searching for any level text in the item body, removing HTML tags
                const cleanText = content.replace(/<[^>]*>/g, ' ');
                const xpMatch = cleanText.match(textXpRegex);
                if (xpMatch) {
                    level = parseInt(xpMatch[1], 10);
                    currentExp = parseInt(xpMatch[2], 10);
                    nextLevelExp = parseInt(xpMatch[3], 10);
                    found = true;
                } else {
                    const textMatch = cleanText.match(textLvlRegex);
                    if (textMatch) {
                        level = parseInt(textMatch[1], 10);
                        currentExp = level >= 100 ? 100 : 0;
                        nextLevelExp = level >= 100 ? 100 : 100;
                        found = true;
                    }
                }
            }

            if (found || lifeformId > 0) {
                experience.push({
                    lifeformId,
                    level,
                    currentExp,
                    nextLevelExp
                });
            }
        }
    }

    return { experience, currentLifeformId };
}

export interface ScrapedServerData {
    universeSpeed: number;
    topScore: number;
    speedFleetPeaceful: number;
    speedFleetWar: number;
    speedFleetHolding: number;
    donutGalaxy: number;
    donutSystem: number;
    galaxies: number;
    systems: number;
    bonusFields: number;
    cargoHyperspaceTechMultiplier: number;
    researchDurationDivisor?: number;
    explorerBonusIncreasedResearchSpeed?: number;
    debrisFactor?: number;
    debrisInDeuterium?: boolean;
    globalDeuteriumSaveFactor?: number;
}

export function parseServerDataXml(xml: string): ScrapedServerData {
    const getVal = (tag: string) => {
        const regex = new RegExp(`<${tag}>([^<]+)<\\/${tag}>`, 'i');
        const match = xml.match(regex);
        return match ? parseFloat(match[1]) : 0;
    };

    return {
        universeSpeed: getVal('speed'),
        topScore: getVal('topScore'),
        speedFleetPeaceful: getVal('speedFleetPeaceful'),
        speedFleetWar: getVal('speedFleetWar'),
        speedFleetHolding: getVal('speedFleetHolding'),
        donutGalaxy: getVal('donutGalaxy'),
        donutSystem: getVal('donutSystem'),
        galaxies: getVal('galaxies'),
        systems: getVal('systems'),
        bonusFields: getVal('bonusFields'),
        cargoHyperspaceTechMultiplier: getVal('cargoHyperspaceTechMultiplier'),
        researchDurationDivisor: getVal('researchDurationDivisor') || 1,
        explorerBonusIncreasedResearchSpeed: getVal('explorerBonusIncreasedResearchSpeed') || 0.25,
        debrisFactor: (() => {
            const match = xml.match(/<debrisFactor>\s*([0-9.]+)\s*<\/debrisFactor>/i);
            const v = match ? parseFloat(match[1]) : NaN;
            return !isNaN(v) && v >= 0 && v <= 1 ? v : 0.3;
        })(),
        debrisInDeuterium: (() => {
            const match = xml.match(/<debrisInDeuterium>\s*([01]|true|false)\s*<\/debrisInDeuterium>/i);
            return match ? (match[1] === '1' || match[1].toLowerCase() === 'true') : true;
        })(),
        globalDeuteriumSaveFactor: (() => {
            const match = xml.match(/<globalDeuteriumSaveFactor>\s*([0-9.]+)\s*<\/globalDeuteriumSaveFactor>/i);
            const v = match ? parseFloat(match[1]) : NaN;
            return !isNaN(v) && v > 0 && v <= 1 ? v : 1;
        })()
    };
}

