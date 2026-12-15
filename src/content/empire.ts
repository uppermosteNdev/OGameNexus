import { Planet, ActiveItem } from '../db';
import { LIFEFORM_TECH_DATA, getLfTech, isLifeformBuilding, isLifeformResearch } from '../db/lifeformTechData';
import { findItemByRef, findItemByStyle, findItemByName, getLegacyTypeAndBonus, getItemIconUrl, sanitizeItemTitle } from '../utils/items';

function getEntityLevel(el: Element): number {
    const link = el.querySelector('a');
    // If there's an upgrade in progress, there are multiple links/texts. 
    // The first link contains the current level.
    const text = link ? link.textContent : el.textContent;
    return parseInt(text?.replace(/,/g, '').replace(/\./g, '') || '0');
}

function getEmpireResourceAmount(el: Element | null): number | undefined {
    if (!el) return undefined;
    const rawAttr = el.getAttribute('data-raw') ?? el.querySelector('[data-raw]')?.getAttribute('data-raw');
    if (rawAttr !== null && rawAttr !== undefined && rawAttr.trim() !== '') {
        const n = Number(rawAttr.trim());
        if (Number.isFinite(n) && n >= 0) return Math.floor(n);
    }
    const link = el.querySelector('a');
    const text = ((link ? link.textContent : el.textContent) || '').replace(/\u00A0/g, ' ').trim();
    if (!text) return undefined;

    const match = text.match(/^([\d.,\s]+)\s*([a-zA-Z\u0400-\u04FF]+)?$/);
    if (!match) return undefined;

    const numPart = match[1].replace(/\s+/g, '');
    const suffix = (match[2] || '').toLowerCase();
    if (suffix) {
        let mult = 1;
        if (suffix === 't' || suffix === 'tr' || suffix === 'tn' || suffix === 'tril') mult = 1e12;
        else if (suffix === 'bn' || suffix === 'b' || suffix === 'g' || suffix === 'mrd' || suffix === 'млрд') mult = 1e9;
        else if (suffix === 'm' || suffix === 'mn' || suffix === 'mio' || suffix === 'млн') mult = 1e6;
        else if (suffix === 'k' || suffix === 'tsd' || suffix === 'тыс') mult = 1e3;
        else return undefined;

        const lastComma = numPart.lastIndexOf(',');
        const lastDot = numPart.lastIndexOf('.');
        const normalized = lastComma > lastDot
            ? numPart.replace(/\./g, '').replace(',', '.')
            : numPart.replace(/,/g, '');
        const val = parseFloat(normalized);
        return Number.isFinite(val) && val >= 0 ? Math.floor(val * mult) : undefined;
    }

    const intVal = parseInt(numPart.replace(/[.,]/g, ''), 10);
    return Number.isFinite(intVal) && intVal >= 0 ? intVal : undefined;
}

export function scrapeEmpireData(): { planets: Partial<Planet>[], research: Record<number, number> } | null {
    // The empire page ships its full data as JSON: exact levels and production, whatever the language
    if (window.location.href.includes('component=empire')) {
        const fromPage = parseEmpirePageHtml(
            document.documentElement.innerHTML,
            window.location.href.includes('planetType=1')
        );
        if (fromPage) return fromPage;
    }

    // Try multiple possible containers
    const empire = document.querySelector('#empire') ||
        document.querySelector('#empireView') ||
        document.querySelector('.empireView') ||
        (document.querySelector('.planet') ? document.body : null);

    if (!empire || !empire.querySelector('.planet')) {
        return null;
    }

    const url = window.location.href;
    const isMoonView = url.includes('planetType=1');
    const planetType = isMoonView ? 'moon' : 'planet';

    const planetDivs = Array.from(empire.querySelectorAll('.planet:not(.summary)'));
    const planets: Partial<Planet>[] = [];
    const research: Record<number, number> = {};

    planetDivs.forEach((planetDiv) => {
        const planetId = planetDiv.id.replace('planet', '');
        if (!planetId) return;

        const planet: Partial<Planet> = {
            id: planetId,
            type: planetType,
            ships: {},
            defenses: {},
            lastUpdated: Date.now()
        };

        // Scrape Names and Coords
        const nameEl = planetDiv.querySelector('.planetname');
        if (nameEl) planet.name = nameEl.textContent?.trim();

        const coordsEl = planetDiv.querySelector('.coords a');
        if (coordsEl) {
            const coordsText = coordsEl.textContent?.trim();
            if (coordsText) planet.coords = coordsText.replace(/[\[\]]/g, '');
        }

        // Scrape current resources (handles data-raw and K/M/Bn/G/T abbreviations)
        const metalVal = getEmpireResourceAmount(planetDiv.querySelector('.values.metal'));
        const crystalVal = getEmpireResourceAmount(planetDiv.querySelector('.values.crystal'));
        const deutVal = getEmpireResourceAmount(planetDiv.querySelector('.values.deuterium'));
        if (metalVal !== undefined) planet.metal = metalVal;
        if (crystalVal !== undefined) planet.crystal = crystalVal;
        if (deutVal !== undefined) planet.deuterium = deutVal;
        if (metalVal !== undefined || crystalVal !== undefined || deutVal !== undefined) {
            planet.resources = {
                metal: metalVal ?? 0,
                crystal: crystalVal ?? 0,
                deuterium: deutVal ?? 0,
                energy: planet.energy ?? 0
            };
        }

        // Scrape Buildings and Facilities
        const supplyValues = planetDiv.querySelectorAll('.values.supply div');
        supplyValues.forEach(val => {
            const techId = Array.from(val.classList).find(c => !isNaN(parseInt(c)));
            if (techId) {
                const level = getEntityLevel(val);
                mapTechToPlanet(planet, parseInt(techId), level);
            }
        });

        const stationValues = planetDiv.querySelectorAll('.values.station div');
        stationValues.forEach(val => {
            const techId = Array.from(val.classList).find(c => !isNaN(parseInt(c)));
            if (techId) {
                const level = getEntityLevel(val);
                mapTechToPlanet(planet, parseInt(techId), level);
            }
        });

        // Scrape Ships
        const shipValues = planetDiv.querySelectorAll('.values.ships div');
        shipValues.forEach(val => {
            const techId = Array.from(val.classList).find(c => !isNaN(parseInt(c)));
            if (techId && planet.ships) {
                const count = getEntityLevel(val);
                planet.ships[parseInt(techId)] = count;
                if (parseInt(techId) === 217) {
                    planet.crawlers = count;
                }
            }
        });

        // Scrape Defense
        const defenseValues = planetDiv.querySelectorAll('.values.defence div');
        defenseValues.forEach(val => {
            const techId = Array.from(val.classList).find(c => !isNaN(parseInt(c)));
            if (techId && planet.defenses) {
                const count = getEntityLevel(val);
                planet.defenses[parseInt(techId)] = count;
            }
        });

        // Scrape Research (Global, but we take it from each planet or sum)
        const researchValues = planetDiv.querySelectorAll('.values.research div');
        researchValues.forEach(val => {
            const techId = Array.from(val.classList).find(c => !isNaN(parseInt(c)));
            if (techId) {
                const level = getEntityLevel(val);
                research[parseInt(techId)] = level;
            }
        });

        // Scrape Lifeform Buildings and Research
        const lfBuildings: { id: number, name?: string, level: number }[] = [];
        const lfSetup: { slotNumber: number, selectedTechId: number | null, level: number }[] = [];

        const lfBuildingGroups = ['lifeform1buildings', 'lifeform2buildings', 'lifeform3buildings', 'lifeform4buildings'];
        lfBuildingGroups.forEach(group => {
            const vals = planetDiv.querySelectorAll(`.values.${group} div`);
            vals.forEach(val => {
                const techId = Array.from(val.classList).find(c => !isNaN(parseInt(c)));
                if (techId) {
                    const level = getEntityLevel(val);
                    if (level > 0) {
                        lfBuildings.push({ id: parseInt(techId), level });
                    }
                }
            });
        });

        const lfResearchGroups = ['lifeform1research', 'lifeform2research', 'lifeform3research', 'lifeform4research'];
        lfResearchGroups.forEach(group => {
            const vals = planetDiv.querySelectorAll(`.values.${group} div`);
            vals.forEach(val => {
                const techIdClass = Array.from(val.classList).find(c => !isNaN(parseInt(c)));
                if (techIdClass) {
                    const techId = parseInt(techIdClass);
                    const level = getEntityLevel(val);
                    if (level > 0) {
                        // Infer slot number from tech ID if possible (internal ID structure)
                        // techId = (slotNumber-1)*4 + lfId + some_offset?
                        // Actually, tech IDs are 11201 (slot 1, species 1), 11202 (slot 2, species 1)...
                        // Structure is 1 [Species] 2 [Slot01-18]
                        // e.g. 11216 -> Species 1, Type 2, Slot 16.
                        const techStr = techIdClass.toString();
                        let slotNumber = 0;
                        if (techStr.length === 5 && techStr.startsWith('1')) {
                            slotNumber = parseInt(techStr.substring(3, 5), 10);
                        }

                        // Look up the exact internal ID using the new gkId
                        const techData = LIFEFORM_TECH_DATA.find(t => t.gkId === techId);
                        const normalizedTechId = techData ? techData.id : techId;

                        lfSetup.push({ slotNumber, selectedTechId: normalizedTechId, level });
                    }
                }
            });
        });

        if (lfBuildings.length > 0) planet.lifeformBuildings = lfBuildings;
        if (lfSetup.length > 0) planet.lifeformSetup = lfSetup;



        // Scrape Active Boosters / Items
        const activeItems: ActiveItem[] = [];
        
        const itemEls = planetDiv.querySelectorAll('.empireItems .item_img');
        itemEls.forEach(itemEl => {
            const tooltipTitle = itemEl.getAttribute('data-tooltip-title') || itemEl.getAttribute('title') || '';
            const titleParts = tooltipTitle.split('|');
            const title = titleParts[0].trim();
            const bodyHtml = titleParts.slice(1).join('|');
            
            const style = itemEl.getAttribute('style');
            const mappedItem = findItemByStyle(style) || findItemByName(title);
            
            const ref = mappedItem?.ref || '';
            let type: ActiveItem['type'] = 'other';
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
            const parentClass = itemEl.parentElement?.className || '';
            const rarityMatch = parentClass.match(/r_(\w+)/);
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
            
            const restTime = extractItemRestTime(decodedHtml);
            if (restTime) {
                timeRemaining = restTime;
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
        
        if (activeItems.length > 0) {
            planet.activeItems = activeItems;
        }

        planets.push(planet);
    });

    return { planets, research };
}

/** Remaining time text of an active item, whatever the language of its label. */
export function extractItemRestTime(html: string): string | null {
    const match = html.match(/class=["'][^"']*restTime[^"']*["'][^>]*>([\s\S]*?)(?:<br|<\/(?:span|div|p)>|$)/i) ||
        html.match(/(?:Time remaining|Temps restant|Durée restante)\s*:\s*((?:<[^>]+>\s*)*[^<]+)/i);
    if (!match) return null;
    const text = match[1].replace(/<[^>]*>/g, ' ').replace(/^[^:]*:/, '').trim();
    return /\d/.test(text) ? text : null;
}

const TIME_UNIT_SECONDS: Record<string, number> = {
    w: 604800, sem: 604800, d: 86400, j: 86400, h: 3600, m: 60, min: 60, s: 1
};

export function parseOgameTime(timeStr: string): number {
    let total = 0;
    for (const [, amount, unit] of timeStr.toLowerCase().matchAll(/(\d+)\s*([a-z]+)/g)) {
        total += parseInt(amount, 10) * (TIME_UNIT_SECONDS[unit] || 0);
    }
    return total;
}

function mapTechToPlanet(planet: Partial<Planet>, techId: number, level: number) {
    switch (techId) {
        case 1: planet.metalMine = level; break;
        case 2: planet.crystalMine = level; break;
        case 3: planet.deuteriumMine = level; break;
        case 4: planet.solarPlant = level; break;
        case 12: planet.fusionReactor = level; break;
        case 22: planet.metalStorage = level; break;
        case 23: planet.crystalStorage = level; break;
        case 24: planet.deuteriumStorage = level; break;
        case 212: planet.solarSatellites = level; break;
        case 14: planet.roboticsFactory = level; break;
        case 15: planet.naniteFactory = level; break;
        case 21: planet.shipyard = level; break;
        case 31: planet.researchLab = level; break;
        case 33: planet.terraformer = level; break;
        case 34: planet.allianceDepot = level; break;
        case 44: planet.missileSilo = level; break;
        case 36: planet.spaceDock = level; break;
        case 41: planet.lunarBase = level; break;
        case 42: planet.sensorPhalanx = level; break;
        case 43: planet.jumpGate = level; break;
        case 45: planet.iaScanner = level; break;
    }
}

export function parseExternalDataExportJson(data: any): {
    planets: Partial<Planet>[],
    moons: Partial<Planet>[],
    research: Record<number, number>,
    officers?: any,
    playerClass?: number,
    allianceClass?: number,
    speciesExperience?: Record<string, any>
} {
    const planets: Partial<Planet>[] = [];
    const moons: Partial<Planet>[] = [];
    const research: Record<number, number> = {};

    if (!data) return { planets, moons, research };

    // 1. Global Researches
    if (data.researches && typeof data.researches === 'object') {
        Object.entries(data.researches).forEach(([techIdStr, lvl]) => {
            const techId = parseInt(techIdStr);
            const level = Number(lvl);
            if (!isNaN(techId)) {
                research[techId] = level;
            }
        });
    }

    // 2. Space Objects map (type 1 = planet, type 3 = moon, name, and coordinates)
    const spaceObjectMap = new Map<string, { type: 'planet' | 'moon'; coords?: string; name?: string }>();
    const rawSoList: any[] = Array.isArray(data.spaceObjects)
        ? data.spaceObjects
        : (data.static?.spaceObjects && Array.isArray(data.static.spaceObjects) ? data.static.spaceObjects : []);
    rawSoList.forEach((so: any) => {
        if (so && so.id !== undefined) {
            let coords: string | undefined = undefined;
            if (so.coordinates) {
                coords = String(so.coordinates).replace(/[\[\]]/g, '').trim();
            } else if (so.coordinate && typeof so.coordinate === 'object') {
                coords = `${so.coordinate.galaxy}:${so.coordinate.system}:${so.coordinate.position}`;
            } else if (so.galaxy !== undefined && so.system !== undefined && so.position !== undefined) {
                coords = `${so.galaxy}:${so.system}:${so.position}`;
            }
            const isMoon = so.type === 3 || so.type === 'moon';
            spaceObjectMap.set(String(so.id), {
                type: isMoon ? 'moon' : 'planet',
                coords: (coords && /^\d+:\d+:\d+$/.test(coords)) ? coords : undefined,
                name: so.name
            });
        }
    });

    // 3. Species Experience
    const speciesExp: Record<string, any> = {};
    if (data.species && data.species.values && typeof data.species.values === 'object') {
        Object.entries(data.species.values).forEach(([spId, info]: [string, any]) => {
            speciesExp[spId] = info;
        });
    }

    // 4. Planets & Moons - gather all and deduplicate by ID
    const entityMap = new Map<string, { rawP: any; defaultType?: 'planet' | 'moon' }>();
    if (data.planets && typeof data.planets === 'object') {
        const list = Array.isArray(data.planets) ? data.planets : Object.values(data.planets);
        list.forEach((rawP: any) => {
            if (rawP && rawP.id !== undefined) entityMap.set(String(rawP.id), { rawP, defaultType: 'planet' });
        });
    }
    if (data.moons && typeof data.moons === 'object') {
        const list = Array.isArray(data.moons) ? data.moons : Object.values(data.moons);
        list.forEach((rawP: any) => {
            if (rawP && rawP.id !== undefined) entityMap.set(String(rawP.id), { rawP, defaultType: 'moon' });
        });
    }
    if (data.celestialObjects && typeof data.celestialObjects === 'object') {
        const list = Array.isArray(data.celestialObjects) ? data.celestialObjects : Object.values(data.celestialObjects);
        list.forEach((rawP: any) => {
            if (rawP && rawP.id !== undefined && !entityMap.has(String(rawP.id))) {
                entityMap.set(String(rawP.id), { rawP });
            }
        });
    }
    // Also include any spaceObjects that might not be in data.planets yet
    rawSoList.forEach((so: any) => {
        if (so && so.id !== undefined && !entityMap.has(String(so.id))) {
            entityMap.set(String(so.id), { rawP: so, defaultType: (so.type === 3 || so.type === 'moon') ? 'moon' : 'planet' });
        }
    });

    entityMap.forEach(({ rawP, defaultType }) => {
        if (!rawP || rawP.id === undefined) return;

        const idStr = String(rawP.id);
        const soInfo = spaceObjectMap.get(idStr);
        const isMoon = soInfo?.type === 'moon' || defaultType === 'moon' || rawP.type === 3 || rawP.type === 'moon';

        // Extract coordinates from all possible representations (including spaceObjects map)
        let resolvedCoords: string | undefined = undefined;
        if (rawP.coords) {
            resolvedCoords = String(rawP.coords).replace(/[\[\]]/g, '').trim();
        } else if (rawP.coordinates) {
            resolvedCoords = String(rawP.coordinates).replace(/[\[\]]/g, '').trim();
        } else if (rawP.coordinate && typeof rawP.coordinate === 'object') {
            resolvedCoords = `${rawP.coordinate.galaxy}:${rawP.coordinate.system}:${rawP.coordinate.position}`;
        } else if (rawP.galaxy !== undefined && rawP.system !== undefined && rawP.position !== undefined) {
            resolvedCoords = `${rawP.galaxy}:${rawP.system}:${rawP.position}`;
        } else if (soInfo?.coords) {
            resolvedCoords = soInfo.coords;
        }

        const planet: Partial<Planet> = {
            id: idStr,
            name: rawP.name || soInfo?.name || (isMoon ? "Moon" : "Planet"),
            coords: resolvedCoords || "0:0:0",
            type: isMoon ? 'moon' : 'planet',
            parentPlanetId: rawP.siblingId ? String(rawP.siblingId) : undefined,
            ships: {},
            defenses: {},
            lifeformBuildings: [],
            lifeformSetup: [],
            lastUpdated: Date.now()
        };

            // Resources (from externaldataexport)
            if (rawP.resources) {
                planet.metal = Number(rawP.resources.metal || 0);
                planet.crystal = Number(rawP.resources.crystal || 0);
                planet.deuterium = Number(rawP.resources.deuterium || 0);
                planet.energy = Number(rawP.resources.energy || 0);
                planet.population = Number(rawP.resources.population || 0);
                planet.food = Number(rawP.resources.food || 0);
                planet.resources = {
                    metal: Number(rawP.resources.metal || 0),
                    crystal: Number(rawP.resources.crystal || 0),
                    deuterium: Number(rawP.resources.deuterium || 0),
                    energy: Number(rawP.resources.energy || 0),
                    population: Number(rawP.resources.population || 0),
                    food: Number(rawP.resources.food || 0)
                };
            }

            // Production rates (authoritative server hourly production from accountInfo)
            if (rawP.production) {
                planet.production = {
                    metal: Number(rawP.production.metal || 0),
                    crystal: Number(rawP.production.crystal || 0),
                    deuterium: Number(rawP.production.deuterium || 0),
                    lastUpdated: Date.now()
                };
            }
            if (rawP.baseProduction) {
                planet.baseProduction = {
                    metal: Number(rawP.baseProduction.metal || 0),
                    crystal: Number(rawP.baseProduction.crystal || 0),
                    deuterium: Number(rawP.baseProduction.deuterium || 0)
                };
            }

            // Buildings
            if (rawP.buildings && typeof rawP.buildings === 'object') {
                const ccBuildings: { id: number; level: number }[] = [];
                const facilitiesList: { id: number; level: number }[] = [];
                const FACILITY_IDS = [14, 15, 21, 31, 33, 34, 36, 41, 42, 43, 44, 45];
                Object.entries(rawP.buildings).forEach(([techIdStr, lvl]) => {
                    const techId = parseInt(techIdStr);
                    const level = Number(lvl);
                    if (!isNaN(techId)) {
                        mapTechToPlanet(planet, techId, level);
                        if (techId >= 4001 && techId <= 4007) {
                            ccBuildings.push({ id: techId, level });
                        }
                        if (FACILITY_IDS.includes(techId) && level > 0) {
                            facilitiesList.push({ id: techId, level });
                        }
                    }
                });
                if (ccBuildings.length > 0) {
                    planet.controlCenterBuildings = ccBuildings;
                }
                if (facilitiesList.length > 0) {
                    planet.facilities = facilitiesList;
                }

                // Calculate storage capacities from storage building levels (Alliance Class 2 = Trader)
                const isTraderAlliance = Number(data.allianceClassId) === 2;
                const calcStorageCap = (level: number) => {
                    const lvl = Math.max(0, level || 0);
                    const base = 5000 * Math.floor(2.5 * Math.exp((20 / 33) * lvl));
                    return isTraderAlliance && lvl > 0 ? Math.floor(base * 1.10) : base;
                };
                if (planet.metalStorage !== undefined) planet.metalCapacity = calcStorageCap(planet.metalStorage);
                if (planet.crystalStorage !== undefined) planet.crystalCapacity = calcStorageCap(planet.crystalStorage);
                if (planet.deuteriumStorage !== undefined) planet.deuteriumCapacity = calcStorageCap(planet.deuteriumStorage);
            }

            // Ships (accountInfo includes 212 Solar Satellites and 217 Crawlers)
            if (rawP.ships && typeof rawP.ships === 'object') {
                Object.entries(rawP.ships).forEach(([shipIdStr, count]) => {
                    const shipId = parseInt(shipIdStr);
                    const cnt = Number(count);
                    if (!isNaN(shipId) && cnt > 0) {
                        planet.ships![shipId] = cnt;
                    }
                });
                if (rawP.ships['217'] !== undefined) {
                    planet.crawlers = Number(rawP.ships['217']) || 0;
                }
                if (rawP.ships['212'] !== undefined) {
                    planet.solarSatellites = Number(rawP.ships['212']) || 0;
                }
            }

            // Defenses
            if (rawP.defenses && typeof rawP.defenses === 'object') {
                Object.entries(rawP.defenses).forEach(([defIdStr, count]) => {
                    const defId = parseInt(defIdStr);
                    const cnt = Number(count);
                    if (!isNaN(defId) && cnt > 0) {
                        planet.defenses![defId] = cnt;
                    }
                });
            }

            // Active Lifeform Species (701 -> 1, 702 -> 2, 703 -> 3, 704 -> 4)
            if (rawP.selectedSpeciesId) {
                const spId = Number(rawP.selectedSpeciesId);
                planet.lifeformId = spId > 700 ? spId - 700 : spId;
            }

            // Lifeform Buildings & Techs from selectedSpeciesTechnologyIds
            const selectedTechIds = Array.isArray(rawP.selectedSpeciesTechnologyIds) ? rawP.selectedSpeciesTechnologyIds : [];
            const activeBuildingIds = selectedTechIds.filter((id: number) => isLifeformBuilding(id));
            const activeTechIds = selectedTechIds.filter((id: number) => isLifeformResearch(id));

            // Lifeform Buildings
            if (activeBuildingIds.length > 0 && rawP.speciesBuildings) {
                planet.lifeformBuildings = activeBuildingIds
                    .map((bId: number) => {
                        const level = Number(rawP.speciesBuildings[bId] ?? rawP.speciesBuildings[String(bId)] ?? 0);
                        return { id: bId, level };
                    })
                    .filter((b: { id: number; level: number }) => b.level > 0);
            } else if (rawP.speciesBuildings && typeof rawP.speciesBuildings === 'object') {
                Object.entries(rawP.speciesBuildings).forEach(([bIdStr, lvl]) => {
                    const bId = parseInt(bIdStr);
                    const level = Number(lvl);
                    if (isLifeformBuilding(bId) && level > 0) {
                        planet.lifeformBuildings!.push({ id: bId, level });
                    }
                });
            }

            // Lifeform Techs
            if (activeTechIds.length > 0 && rawP.speciesResearches) {
                const rawSetup = activeTechIds.map((techId: number) => {
                    const techObj = getLfTech(techId);
                    const mappedId = techObj ? techObj.id : techId;
                    const slotNumber = techObj ? Math.floor((techObj.id - 1) / 4) + 1 : (techId % 100);
                    const level = Number(rawP.speciesResearches[techId] ?? rawP.speciesResearches[String(techId)] ?? 0);
                    return { slotNumber, selectedTechId: mappedId, level };
                });

                const slotMap = new Map<number, { slotNumber: number; selectedTechId: number | null; level: number }>();
                rawSetup.forEach((item: { slotNumber: number; selectedTechId: number | null; level: number }) => {
                    if (!item || !item.selectedTechId) return;
                    const existing = slotMap.get(item.slotNumber);
                    if (existing && existing.level > 0 && item.level === 0) return;
                    slotMap.set(item.slotNumber, item);
                });
                planet.lifeformSetup = Array.from(slotMap.values()).sort((a, b) => a.slotNumber - b.slotNumber);
            } else if (rawP.speciesResearches && typeof rawP.speciesResearches === 'object') {
                const rawSetup: { slotNumber: number; selectedTechId: number | null; level: number }[] = [];
                Object.entries(rawP.speciesResearches).forEach(([techIdStr, lvl]) => {
                    const techId = parseInt(techIdStr);
                    const level = Number(lvl);
                    const techObj = getLfTech(techId);
                    if (techObj) {
                        const slotNumber = Math.floor((techObj.id - 1) / 4) + 1;
                        rawSetup.push({ slotNumber, selectedTechId: techObj.id, level });
                    }
                });
                const slotMap = new Map<number, { slotNumber: number; selectedTechId: number | null; level: number }>();
                rawSetup.forEach((item: { slotNumber: number; selectedTechId: number | null; level: number }) => {
                    if (!item || !item.selectedTechId) return;
                    const existing = slotMap.get(item.slotNumber);
                    if (existing && existing.level > 0 && item.level === 0) return;
                    slotMap.set(item.slotNumber, item);
                });
                planet.lifeformSetup = Array.from(slotMap.values()).sort((a, b) => a.slotNumber - b.slotNumber);
            }

            // Active Item Buffs
            const rawBuffs = rawP.buffs || rawP.activeItems || rawP.items;
            if (Array.isArray(rawBuffs) && rawBuffs.length > 0) {
                planet.activeItems = [];
                const now = Date.now();

                rawBuffs.forEach((buff: any) => {
                    if (!buff) return;
                    const name = buff.name || buff.title || buff.nameSlug || '';
                    if (!name) return;

                    const isPermanent = buff.buffEnd === null || buff.effectEnd === null || buff.isPermanent === true;
                    let expiryTimestamp: number | undefined = undefined;
                    
                    const rawEnd = buff.effectEnd ?? buff.buffEnd ?? buff.expiryTimestamp ?? buff.expiry;
                    if (rawEnd !== undefined && rawEnd !== null) {
                        const numEnd = Number(rawEnd);
                        if (!isNaN(numEnd) && numEnd > 0) {
                            expiryTimestamp = numEnd > 1e11 ? numEnd : numEnd * 1000;
                        }
                    }

                    // Skip if expired
                    if (expiryTimestamp && expiryTimestamp <= now) return;

                    const itemId = buff.itemUuid || buff.uuid || buff.id || buff.itemId || buff.ref;
                    const itemRef = buff.ref || buff.itemUuid || buff.uuid;
                    // Look up by universal itemUuid/ref FIRST so all OGame languages resolve identically
                    const mappedItem = findItemByRef(itemRef || itemId) || findItemByName(name);
                    let type: ActiveItem['type'] = 'other';
                    let bonus = 0;

                    if (mappedItem) {
                        const legacyInfo = getLegacyTypeAndBonus(mappedItem);
                        type = legacyInfo.type;
                        bonus = legacyInfo.bonus;
                    } else {
                        const lowerName = name.toLowerCase();
                        if (lowerName.includes('expedition resource booster')) type = 'expedition_res';
                        else if (lowerName.includes('resource booster')) type = 'resource';
                        else if (lowerName.includes('metal')) type = 'metal';
                        else if (lowerName.includes('crystal') || lowerName.includes('kristall') || lowerName.includes('cristal') || lowerName.includes('kryszta')) type = 'crystal';
                        else if (lowerName.includes('deuter')) type = 'deuterium';
                        else if (lowerName.includes('expedition slot') || lowerName.includes('expedition computer')) type = 'expedition_slots';
                        else if (lowerName.includes('fleet slot')) type = 'fleet_slots';
                        else if (lowerName.includes('fields')) type = 'fields';

                        // Try parsing percentage bonus from name or title
                        const bonusMatch = (buff.title || name).match(/(\d+)\s*%/);
                        if (bonusMatch) {
                            bonus = Number(bonusMatch[1]) / 100;
                        } else if (buff.amount || buff.value) {
                            bonus = Number(buff.amount || buff.value);
                        }

                        if (bonus === 0) {
                            const lower = (buff.title || name).toLowerCase();
                            if (lower.includes('platin')) bonus = 0.40;
                            else if (lower.includes('gold') || lower.includes('aur') || lower.includes('złot')) bonus = 0.30;
                            else if (lower.includes('silver') || lower.includes('silber') || lower.includes('argint') || lower.includes('srebr')) bonus = 0.20;
                            else if (lower.includes('bronz')) bonus = 0.10;
                        }
                    }

                    const iconUrl = getItemIconUrl({ name: mappedItem?.name || name, ref: itemRef, itemUuid: buff.itemUuid || buff.uuid, id: itemId }, window.location.origin);

                    const cleanItemTitle = sanitizeItemTitle(mappedItem?.name || buff.title || name, bonus);
                    planet.activeItems!.push({
                        id: itemId,
                        itemUuid: buff.itemUuid || buff.uuid,
                        ref: itemRef,
                        iconUrl: iconUrl || undefined,
                        name: cleanItemTitle,
                        title: cleanItemTitle,
                        rarity: buff.rarity || 'common',
                        isPermanent,
                        expiryTimestamp,
                        type,
                        bonus
                    });
                });
            }

            if (isMoon) {
                moons.push(planet);
            } else {
                planets.push(planet);
            }
        });

    return {
        planets,
        moons,
        research,
        officers: data.officers,
        playerClass: data.characterClassId,
        allianceClass: data.allianceClassId,
        speciesExperience: speciesExp
    };
}

/** Returns the JSON object that starts at the first "{" after `from`, or null. */
function extractJsonObject(text: string, from: number): any {
    const start = text.indexOf('{', from);
    if (start === -1) return null;
    let depth = 0;
    let inString = false;
    for (let i = start; i < text.length; i++) {
        const char = text[i];
        if (inString) {
            if (char === '\\') i++;
            else if (char === '"') inString = false;
        } else if (char === '"') inString = true;
        else if (char === '{') depth++;
        else if (char === '}' && --depth === 0) {
            try {
                return JSON.parse(text.slice(start, i + 1));
            } catch {
                return null;
            }
        }
    }
    return null;
}

/**
 * Reads the empire page (page=standalone&component=empire), which passes its data to createImperiumHtml().
 * Same source as OGame Infinity.
 */
export function parseEmpirePageHtml(
    html: string,
    isMoonView: boolean
): { planets: Partial<Planet>[], research: Record<number, number> } | null {
    const marker = 'createImperiumHtml';
    for (let at = html.indexOf(marker); at !== -1; at = html.indexOf(marker, at + marker.length)) {
        const data = extractJsonObject(html, at);
        if (!Array.isArray(data?.planets) || data.planets.length === 0 || !data.groups) continue;

        const result = parseAjaxEmpireJson(data, isMoonView);
        // The page lists every researched lifeform tech, not only the selected ones: keep the known setup
        result.planets.forEach(planet => { delete planet.lifeformSetup; });
        return result;
    }
    return null;
}

export function parseAjaxEmpireJson(
    ajaxData: any,
    isMoonView: boolean
): { planets: Partial<Planet>[], research: Record<number, number> } {
    const planets: Partial<Planet>[] = [];
    const research: Record<number, number> = {};

    let data = ajaxData;
    if (ajaxData && typeof ajaxData.mergedArray === 'string') {
        try {
            data = JSON.parse(ajaxData.mergedArray);
        } catch (e) {
            console.error("OGame Nexus: Failed to parse mergedArray from AJAX response", e);
        }
    }

    if (data && data.planets && !Array.isArray(data.planets) && typeof data.planets === 'object') {
        const extResult = parseExternalDataExportJson(data);
        return {
            planets: isMoonView ? extResult.moons : extResult.planets,
            research: extResult.research
        };
    }

    const rawPlanets = data?.planets || [];
    const groups = data?.groups || {};

    // 1. Extract global standard research from the first planet
    if (rawPlanets.length > 0 && groups.research) {
        const firstPlanet = rawPlanets[0];
        groups.research.forEach((techId: number) => {
            const val = firstPlanet[techId];
            if (val !== undefined) {
                research[techId] = typeof val === 'number' ? val : parseInt(val);
            }
        });
    }

    // 2. Parse planet/moon details
    rawPlanets.forEach((p: any) => {
        const planet: Partial<Planet> = {
            id: String(p.id),
            type: isMoonView ? 'moon' : 'planet',
            name: p.name,
            coords: p.coordinates ? p.coordinates.replace(/[\[\]]/g, '') : undefined,
            diameter: p.diameter ? parseInt(String(p.diameter).replace(/\D/g, '')) : undefined,
            fieldsUsed: p.fieldUsed ? parseInt(p.fieldUsed) : undefined,
            fieldsTotal: p.fieldMax ? parseInt(p.fieldMax) : undefined,
            ships: {},
            defenses: {},
            lastUpdated: Date.now()
        };

        // Parse hourly production rates
        if (p.production && p.production.hourly) {
            planet.production = {
                metal: p.production.hourly["0"] !== undefined ? (typeof p.production.hourly["0"] === 'number' ? p.production.hourly["0"] : parseInt(p.production.hourly["0"])) : 0,
                crystal: p.production.hourly["1"] !== undefined ? (typeof p.production.hourly["1"] === 'number' ? p.production.hourly["1"] : parseInt(p.production.hourly["1"])) : 0,
                deuterium: p.production.hourly["2"] !== undefined ? (typeof p.production.hourly["2"] === 'number' ? p.production.hourly["2"] : parseInt(p.production.hourly["2"])) : 0,
                lastUpdated: Date.now()
            };
        }

        // Parse current resources
        if (p.metal !== undefined) {
            planet.metal = typeof p.metal === 'number' ? p.metal : parseInt(p.metal);
        }
        if (p.crystal !== undefined) {
            planet.crystal = typeof p.crystal === 'number' ? p.crystal : parseInt(p.crystal);
        }
        if (p.deuterium !== undefined) {
            planet.deuterium = typeof p.deuterium === 'number' ? p.deuterium : parseInt(p.deuterium);
        }

        // Parse storage capacities
        if (p.metalStorage !== undefined) {
            planet.metalCapacity = typeof p.metalStorage === 'number' ? p.metalStorage : parseInt(p.metalStorage);
        }
        if (p.crystalStorage !== undefined) {
            planet.crystalCapacity = typeof p.crystalStorage === 'number' ? p.crystalStorage : parseInt(p.crystalStorage);
        }
        if (p.deuteriumStorage !== undefined) {
            planet.deuteriumCapacity = typeof p.deuteriumStorage === 'number' ? p.deuteriumStorage : parseInt(p.deuteriumStorage);
        }

        // Parse temperature (e.g., "-7°C to 33°C")
        if (p.temperature) {
            const temps = String(p.temperature).match(/(-?\d+)/g);
            if (temps && temps.length >= 2) {
                planet.tempMin = parseInt(temps[0]);
                planet.tempMax = parseInt(temps[1]);
            }
        }
        if (planet.tempMax === undefined && !isMoonView && p.db_par2 !== undefined && !isNaN(Number(p.db_par2))) {
            planet.tempMin = Number(p.db_par2);
            planet.tempMax = planet.tempMin + 40;
        }

        // Map supply levels (Mine levels, storages)
        if (groups.supply) {
            groups.supply.forEach((techId: number) => {
                const level = p[techId] !== undefined ? parseInt(p[techId]) : 0;
                mapTechToPlanet(planet, techId, level);
            });
        }

        // Map station levels (Robotics, Shipyard, Research Lab, Space Dock, Silo, etc.)
        if (groups.station) {
            groups.station.forEach((techId: number) => {
                const level = p[techId] !== undefined ? parseInt(p[techId]) : 0;
                mapTechToPlanet(planet, techId, level);
            });
        }

        // Map ship counts
        if (groups.ships) {
            groups.ships.forEach((techId: number) => {
                const count = p[techId] !== undefined ? parseInt(p[techId]) : 0;
                if (planet.ships) planet.ships[techId] = count;
            });
        }

        if (p["217"] !== undefined) {
            planet.crawlers = typeof p["217"] === 'number' ? p["217"] : parseInt(p["217"]);
        } else if (planet.ships && planet.ships[217] !== undefined) {
            planet.crawlers = planet.ships[217];
        }

        // Map defense counts
        if (groups.defence) {
            groups.defence.forEach((techId: number) => {
                const count = p[techId] !== undefined ? parseInt(p[techId]) : 0;
                if (planet.defenses) planet.defenses[techId] = count;
            });
        }

        // Map all lifeform building levels
        const lfBuildings: { id: number, name?: string, level: number }[] = [];
        const lfBuildingGroups = ['lifeform1buildings', 'lifeform2buildings', 'lifeform3buildings', 'lifeform4buildings'];
        lfBuildingGroups.forEach((groupName) => {
            const buildingIds = groups[groupName] || [];
            buildingIds.forEach((techId: number) => {
                const level = p[techId] !== undefined ? parseInt(p[techId]) : 0;
                if (level > 0) {
                    lfBuildings.push({ id: techId, level });
                }
            });
        });
        if (lfBuildings.length > 0) planet.lifeformBuildings = lfBuildings;

        // Map all lifeform tech levels (active slots check handled during DB write)
        const lfSetup: { slotNumber: number, selectedTechId: number | null, level: number }[] = [];
        const lfResearchGroups = ['lifeform1research', 'lifeform2research', 'lifeform3research', 'lifeform4research'];
        lfResearchGroups.forEach((groupName) => {
            const researchIds = groups[groupName] || [];
            researchIds.forEach((techId: number) => {
                const level = p[techId] !== undefined ? parseInt(p[techId]) : 0;
                if (level > 0) {
                    const techStr = techId.toString();
                    let slotNumber = 0;
                    if (techStr.length === 5 && techStr.startsWith('1')) {
                        slotNumber = parseInt(techStr.substring(3, 5), 10);
                    }
                    const techData = LIFEFORM_TECH_DATA.find(t => t.gkId === techId);
                    const normalizedTechId = techData ? techData.id : techId;
                    lfSetup.push({ slotNumber, selectedTechId: normalizedTechId, level });
                }
            });
        });
        if (lfSetup.length > 0) planet.lifeformSetup = lfSetup;



        // Parse Active Items / Boosters from equipment_html
        if (p.equipment_html) {
            const parser = new DOMParser();
            const doc = parser.parseFromString(p.equipment_html, 'text/html');
            const itemEls = doc.querySelectorAll('.item_img');
            
            const activeItems: ActiveItem[] = [];
            
            itemEls.forEach(itemEl => {
                const tooltipTitle = itemEl.getAttribute('data-tooltip-title') || itemEl.getAttribute('title') || '';
                const titleParts = tooltipTitle.split('|');
                const title = titleParts[0].trim();
                const bodyHtml = titleParts.slice(1).join('|');
                
                const style = itemEl.getAttribute('style');
                const mappedItem = findItemByStyle(style) || findItemByName(title);
                
                const ref = mappedItem?.ref || '';
                let type: ActiveItem['type'] = 'other';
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
                const parentClass = itemEl.parentElement?.className || '';
                const rarityMatch = parentClass.match(/r_(\w+)/);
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
                
                const restTime = extractItemRestTime(decodedHtml);
                if (restTime) {
                    timeRemaining = restTime;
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
                
                activeItems.push({
                    ref,
                    name: title,
                    title,
                    rarity,
                    timeRemaining,
                    expiryTimestamp,
                    duration,
                    isPermanent,
                    bonus,
                    type
                });
            });
            
            if (activeItems.length > 0) {
                planet.activeItems = activeItems;
            }
        }

        planets.push(planet);
    });

    return { planets, research };
}
