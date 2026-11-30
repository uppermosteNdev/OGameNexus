import { isSharedMessage } from './expeditions';

function isExtensionStillValid() {
    return !!(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
}

export interface ScrapedEspionage {
    messageId: string;
    playerId: string;
    playerName: string;
    planetId: string;
    coords: string;
    timestamp: number;
    metal: number;
    crystal: number;
    deuterium: number;
    playerStatus: string[];
    hashcode: string;
    lootPercentage?: number;
    metalStorageLevel?: number;
    crystalStorageLevel?: number;
    deuteriumStorageLevel?: number;
    hasTraderClass?: boolean;
}

function extractStorageAndAllianceDetails(msg: Element, msgContainer: Element | null) {
    const hiddenBuildings = msg.getAttribute('data-raw-hiddenbuildings');
    const buildingsRaw = msg.getAttribute('data-raw-buildings');
    
    let metalStorageLevel: number | undefined;
    let crystalStorageLevel: number | undefined;
    let deuteriumStorageLevel: number | undefined;
    
    if (buildingsRaw && !hiddenBuildings) {
        try {
            const buildings = JSON.parse(buildingsRaw);
            if (buildings['22'] !== undefined) metalStorageLevel = parseInt(buildings['22'], 10);
            if (buildings['23'] !== undefined) crystalStorageLevel = parseInt(buildings['23'], 10);
            if (buildings['24'] !== undefined) deuteriumStorageLevel = parseInt(buildings['24'], 10);
        } catch (e) {
            console.error("OGame Nexus: Error parsing data-raw-buildings JSON", e);
        }
    }

    const allianceClassRaw = msg.getAttribute('data-raw-allianceclass');
    let hasTraderClass = false;
    if (allianceClassRaw) {
        try {
            const allianceClass = JSON.parse(allianceClassRaw);
            if (allianceClass.icon === 'trader' || allianceClass.id === 3) {
                hasTraderClass = true;
            }
        } catch (e) {
            if (allianceClassRaw.includes('trader') || allianceClassRaw.includes('3')) {
                hasTraderClass = true;
            }
        }
    } else {
        const filtersAllianceClass = msgContainer?.getAttribute('data-messages-filters-allianceclass');
        if (filtersAllianceClass) {
            try {
                const allianceClass = JSON.parse(filtersAllianceClass);
                if (allianceClass.icon === 'trader' || allianceClass.id === 3) {
                    hasTraderClass = true;
                }
            } catch (e) {}
        }
    }

    return { metalStorageLevel, crystalStorageLevel, deuteriumStorageLevel, hasTraderClass };
}

export function scrapeEspionageMessages(): ScrapedEspionage[] {
    // Select all rawMessageData divs where the hashcode starts with "sr-" (Spy Report)
    const espionageMessages = document.querySelectorAll('div.rawMessageData[data-raw-hashcode^="sr-"]');
    const results: ScrapedEspionage[] = [];

    for (const msg of espionageMessages) {
        // Strip legacy attribute from rawMessageData if present
        if (msg.hasAttribute('data-og-nexus-processed')) {
            msg.removeAttribute('data-og-nexus-processed');
        }

        const msgContainer = msg.closest('.msg') as HTMLElement | null;
        const messageId = msgContainer?.getAttribute('data-msg-id');
        if (!messageId || isSharedMessage(msgContainer || msg)) continue;

        if (msgContainer && msgContainer.hasAttribute('data-og-nexus-processed')) {
            continue;
        }

        // Only track planets (planet type 1), skip moons (planet type 3)
        const targetPlanetType = msg.getAttribute('data-raw-targetplanettype');
        if (targetPlanetType !== '1') {
            if (msgContainer) msgContainer.setAttribute('data-og-nexus-processed', 'true');
            continue;
        }

        const timestampRaw = msg.getAttribute('data-raw-timestamp');
        const coordsRaw = msg.getAttribute('data-raw-coordinates') || msg.getAttribute('data-raw-coords');
        const playerName = msg.getAttribute('data-raw-playername');
        const playerId = msg.getAttribute('data-raw-targetplayerid');
        const planetId = msg.getAttribute('data-raw-targetplanetid');
        const playerStatusRaw = msg.getAttribute('data-raw-playerstatus');
        const hashcode = msg.getAttribute('data-raw-hashcode');

        const metal = parseInt(msg.getAttribute('data-raw-metal') || '0', 10);
        const crystal = parseInt(msg.getAttribute('data-raw-crystal') || '0', 10);
        const deuterium = parseInt(msg.getAttribute('data-raw-deuterium') || '0', 10);
        
        // Extract loot percentage from msgContainer's 'data-messages-filters-loot' (e.g. "75%") or fallback to 'data-raw-loot'
        let lootPercentage = 50;
        const filtersLootAttr = msgContainer?.getAttribute('data-messages-filters-loot');
        if (filtersLootAttr) {
            const parsed = parseInt(filtersLootAttr.replace('%', ''), 10);
            if (!isNaN(parsed)) {
                lootPercentage = parsed;
            }
        } else {
            const rawLoot = msg.getAttribute('data-raw-loot');
            if (rawLoot) {
                const parsed = parseInt(rawLoot, 10);
                if (!isNaN(parsed)) {
                    lootPercentage = parsed;
                }
            }
        }

        if (timestampRaw && coordsRaw && playerId && planetId && hashcode) {
            const coords = coordsRaw.replace(/[\[\]]/g, '');
            let playerStatus: string[] = [];
            try {
                if (playerStatusRaw) {
                    playerStatus = JSON.parse(playerStatusRaw);
                }
            } catch (e) {
                // If it's a string representation but not valid JSON array
                if (playerStatusRaw && typeof playerStatusRaw === 'string') {
                    playerStatus = playerStatusRaw.replace(/[\[\]"']/g, '').split(',').map(s => s.trim()).filter(Boolean);
                }
            }

            // Only track inactive and longinactive players
            const isInactive = playerStatus.includes('inactive') || playerStatus.includes('longinactive');
            if (isInactive) {
                const details = extractStorageAndAllianceDetails(msg, msgContainer || null);
                results.push({
                    messageId,
                    playerId,
                    playerName: playerName || 'Unknown',
                    planetId,
                    coords,
                    timestamp: parseInt(timestampRaw, 10),
                    metal,
                    crystal,
                    deuterium,
                    playerStatus,
                    hashcode,
                    lootPercentage,
                    ...details
                });
            }

            // Mark as processed so we don't scrape it again in subsequent observer cycles
            if (msgContainer) msgContainer.setAttribute('data-og-nexus-processed', 'true');
        }
    }

    return results;
}

const processedRawMessageIds = new Set<string>();

export async function trackEspionageReports(playerId: string) {
    if (!isExtensionStillValid()) return;

    const espionageData = scrapeEspionageMessages();
    if (espionageData.length === 0) return;

    updateScrapedSpyCount(espionageData.length);

    const universe = document.querySelector('meta[name="ogame-universe"]')?.getAttribute("content") || "unknown";
    const effectivePlayerId = playerId || document.querySelector('meta[name="ogame-player-id"]')?.getAttribute("content") || "";

    chrome.runtime.sendMessage({
        type: "TRACK_ESPIONAGE",
        data: { espionageReports: espionageData, userPlayerId: effectivePlayerId, universe }
    }, (response) => {
        if (response?.success) {
            response.data.forEach((report: any) => {
                const msgElement = document.querySelector(`.msg[data-msg-id="${report.messageId}"]`) as HTMLElement;
                if (msgElement) {
                    updateEspionageVisuals(msgElement, report);
                }
            });
            triggerSiteTooltips();
        }
    });
}

export function scrapeRawEspionageHTML(htmls: string[]): ScrapedEspionage[] {
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmls.join(''), 'text/html');
    const espionageMessages = doc.querySelectorAll('div.rawMessageData[data-raw-hashcode^="sr-"]');
    const results: ScrapedEspionage[] = [];

    for (const msg of espionageMessages) {
        const msgContainer = msg.closest('.msg');
        const messageId = msgContainer?.getAttribute('data-msg-id');
        if (!messageId || isSharedMessage(msgContainer || msg)) continue;

        // Only track planets (planet type 1), skip moons (planet type 3)
        const targetPlanetType = msg.getAttribute('data-raw-targetplanettype');
        if (targetPlanetType !== '1') {
            continue;
        }

        const timestampRaw = msg.getAttribute('data-raw-timestamp');
        const coordsRaw = msg.getAttribute('data-raw-coordinates') || msg.getAttribute('data-raw-coords');
        const playerName = msg.getAttribute('data-raw-playername');
        const playerId = msg.getAttribute('data-raw-targetplayerid');
        const planetId = msg.getAttribute('data-raw-targetplanetid');
        const playerStatusRaw = msg.getAttribute('data-raw-playerstatus');
        const hashcode = msg.getAttribute('data-raw-hashcode');

        const metal = parseInt(msg.getAttribute('data-raw-metal') || '0', 10);
        const crystal = parseInt(msg.getAttribute('data-raw-crystal') || '0', 10);
        const deuterium = parseInt(msg.getAttribute('data-raw-deuterium') || '0', 10);
        
        // Extract loot percentage from msgContainer's 'data-messages-filters-loot' (e.g. "75%") or fallback to 'data-raw-loot'
        let lootPercentage = 50;
        const filtersLootAttr = msgContainer?.getAttribute('data-messages-filters-loot');
        if (filtersLootAttr) {
            const parsed = parseInt(filtersLootAttr.replace('%', ''), 10);
            if (!isNaN(parsed)) {
                lootPercentage = parsed;
            }
        } else {
            const rawLoot = msg.getAttribute('data-raw-loot');
            if (rawLoot) {
                const parsed = parseInt(rawLoot, 10);
                if (!isNaN(parsed)) {
                    lootPercentage = parsed;
                }
            }
        }

        if (timestampRaw && coordsRaw && playerId && planetId && hashcode) {
            const coords = coordsRaw.replace(/[\[\]]/g, '');
            let playerStatus: string[] = [];
            try {
                if (playerStatusRaw) {
                    playerStatus = JSON.parse(playerStatusRaw);
                }
            } catch (e) {
                // If it's a string representation but not valid JSON array
                if (playerStatusRaw && typeof playerStatusRaw === 'string') {
                    playerStatus = playerStatusRaw.replace(/[\[\]"']/g, '').split(',').map(s => s.trim()).filter(Boolean);
                }
            }

            // Only track inactive and longinactive players
            const isInactive = playerStatus.includes('inactive') || playerStatus.includes('longinactive');
            if (isInactive) {
                const details = extractStorageAndAllianceDetails(msg, msgContainer || null);
                results.push({
                    messageId,
                    playerId,
                    playerName: playerName || 'Unknown',
                    planetId,
                    coords,
                    timestamp: parseInt(timestampRaw, 10),
                    metal,
                    crystal,
                    deuterium,
                    playerStatus,
                    hashcode,
                    lootPercentage,
                    ...details
                });
            }
        }
    }

    return results;
}

export async function trackRawEspionageReports(playerId: string, htmls: string[]) {
    if (!isExtensionStillValid()) return;

    const espionageData = scrapeRawEspionageHTML(htmls);
    if (espionageData.length === 0) return;

    updateScrapedSpyCount(espionageData.length);

    // Filter out reports we've already parsed in this session
    const unprocessedReports = espionageData.filter(report => !processedRawMessageIds.has(report.messageId));
    if (unprocessedReports.length === 0) return;

    // Mark as processed immediately to prevent duplicate sends
    unprocessedReports.forEach(report => processedRawMessageIds.add(report.messageId));

    const universe = document.querySelector('meta[name="ogame-universe"]')?.getAttribute("content") || "unknown";
    const effectivePlayerId = playerId || document.querySelector('meta[name="ogame-player-id"]')?.getAttribute("content") || "";

    chrome.runtime.sendMessage({
        type: "TRACK_ESPIONAGE",
        data: { espionageReports: unprocessedReports, userPlayerId: effectivePlayerId, universe }
    }, (response) => {
        if (response?.success) {
            response.data.forEach((report: any) => {
                const msgElement = document.querySelector(`.msg[data-msg-id="${report.messageId}"]`) as HTMLElement;
                if (msgElement) {
                    updateEspionageVisuals(msgElement, report);
                }
            });
            triggerSiteTooltips();
        }
    });
}

export function updateEspionageVisuals(msgElement: HTMLElement, report: any) {
    if (!isExtensionStillValid()) return;

    // Add tracked checkmark icon in footer actions if not already present
    const footerActions = msgElement.querySelector('message-footer-actions') || msgElement.querySelector('.msg_actions');
    if (footerActions && !footerActions.querySelector('.og-nexus-tracked-btn')) {
        const trackedWrapper = document.createElement('gradient-button');
        trackedWrapper.setAttribute('sq28', '');

        const trackedBtn = document.createElement('button');
        trackedBtn.className = 'custom_btn nexus-tooltip og-nexus-tracked-btn';
        trackedBtn.setAttribute('data-nexus-tooltip', 'OGame Nexus: Espionage Tracked');

        trackedBtn.innerHTML = `
            <svg width="20" height="20" viewBox="0 0 20 20" style="margin: 4px;">
                <circle cx="10" cy="10" r="9" fill="none" stroke="#22c55e" stroke-width="1.5" />
                <path d="M6 10 L9 13 L14 7" stroke="#22c55e" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
        `;

        trackedWrapper.appendChild(trackedBtn);
        footerActions.appendChild(trackedWrapper);
    }
}

function triggerSiteTooltips() {
    window.dispatchEvent(new CustomEvent('ogame-nexus-trigger-tooltips'));
}

export function updateScrapedSpyCount(count: number) {
    const container = document.getElementById('og-nexus-scraping-status');
    const badge = document.getElementById('og-nexus-spy-count-badge');
    if (container && badge) {
        badge.innerText = count.toString();
        container.style.display = 'flex';
        // Give it a brief, beautiful highlight effect
        container.style.transition = 'all 0.3s ease';
        container.style.textShadow = '0 0 8px #22d3ee';
        setTimeout(() => {
            container.style.textShadow = 'none';
        }, 1000);
    }
}

export type EspionageDirection = 'incoming' | 'outgoing_enemy' | 'outgoing_deepspace';

export interface ClassifiedEspionage {
    direction: EspionageDirection;
    sourcePlayerId: string | null;
    sourcePlayerName: string | null;
    sourceCoords: string | null;
    sourcePlanetType: '1' | '3';
    targetPlayerId: string | null;
    targetPlayerName: string | null;
    targetCoords: string | null;
    targetPlanetType: '1' | '3';
    counterEspionage: number;
    timestamp: number;
}

/**
 * Deterministic, language-independent classification of an OGame espionage message.
 * - Incoming (enemy spied you): data-raw-sourceplayerid is present and targetplayerid === currentPlayerId
 * - Outgoing Deep Space: targetplayerid === "99999" or coords end with ":16"
 * - Outgoing Enemy: you spied another player's planet/moon
 */
export function classifyEspionageMessage(rawEl: Element, currentPlayerId?: string): ClassifiedEspionage {
    const myId = currentPlayerId || document.querySelector('meta[name="ogame-player-id"]')?.getAttribute('content') || '';
    const sourcePlayerId = rawEl.getAttribute('data-raw-sourceplayerid');
    const sourcePlayerName = rawEl.getAttribute('data-raw-sourceplayername');
    const sourceCoords = rawEl.getAttribute('data-raw-sourceplanetcoordinates');
    const sourcePlanetType = (rawEl.getAttribute('data-raw-sourceplanettype') === '3' ? '3' : '1') as '1' | '3';

    const targetPlayerId = rawEl.getAttribute('data-raw-targetplayerid');
    const targetPlayerName = rawEl.getAttribute('data-raw-playername');
    const targetCoordsRaw = rawEl.getAttribute('data-raw-coordinates') || rawEl.getAttribute('data-raw-coords');
    const targetCoords = targetCoordsRaw ? targetCoordsRaw.replace(/[\[\]]/g, '') : null;
    const targetPlanetType = (rawEl.getAttribute('data-raw-targetplanettype') === '3' ? '3' : '1') as '1' | '3';

    const ceRaw = parseInt(rawEl.getAttribute('data-raw-counterespionagechance') || '0', 10);
    const counterEspionage = isNaN(ceRaw) ? 0 : Math.max(0, Math.min(100, ceRaw));
    const timestamp = parseInt(rawEl.getAttribute('data-raw-timestamp') || '0', 10) || 0;

    let direction: EspionageDirection;
    const isForeignSource = !!sourcePlayerId && (!myId || sourcePlayerId !== myId);
    if (isForeignSource && rawEl.hasAttribute('data-raw-counterespionagechance') && (!myId || targetPlayerId === myId)) {
        direction = 'incoming';
    } else if (targetPlayerId === '99999' || (targetCoords && targetCoords.endsWith(':16'))) {
        direction = 'outgoing_deepspace';
    } else {
        direction = 'outgoing_enemy';
    }

    return {
        direction,
        sourcePlayerId,
        sourcePlayerName,
        sourceCoords,
        sourcePlanetType,
        targetPlayerId,
        targetPlayerName,
        targetCoords,
        targetPlanetType,
        counterEspionage,
        timestamp,
    };
}

function escapeHtml(str: string): string {
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function buildGalaxyHref(coords: string | null): string {
    if (!coords) return '#';
    const parts = coords.replace(/[\[\]]/g, '').split(':');
    if (parts.length !== 3) return '#';
    return `${window.location.origin}/game/index.php?page=ingame&component=galaxy&galaxy=${encodeURIComponent(parts[0])}&system=${encodeURIComponent(parts[1])}&position=${encodeURIComponent(parts[2])}`;
}

const SVG_MOON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;
const SVG_PLANET = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="7"/><ellipse cx="12" cy="12" rx="11" ry="4" transform="rotate(-22 12 12)"/></svg>`;
const SVG_ARROW = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg>`;
const SVG_INFO = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>`;

let spyPopoverPortal: HTMLElement | null = null;

function getSpyPopoverPortal(): HTMLElement {
    if (spyPopoverPortal && document.body.contains(spyPopoverPortal)) {
        return spyPopoverPortal;
    }
    const el = document.createElement('div');
    el.className = 'og-nexus-spy-popover-portal';
    el.setAttribute('role', 'tooltip');
    document.body.appendChild(el);
    spyPopoverPortal = el;
    return el;
}

function showSpyPopover(anchor: HTMLElement, originalText: string, dateText: string, apiKey: string | null) {
    const portal = getSpyPopoverPortal();
    const metaParts: string[] = [];
    if (dateText) metaParts.push(`<span>${escapeHtml(dateText)}</span>`);
    if (apiKey) metaParts.push(`<span>Key: ${escapeHtml(apiKey)}</span>`);

    portal.innerHTML = `
        <div class="og-nexus-spy-popover-title">Original Espionage Message</div>
        <div class="og-nexus-spy-popover-text">${escapeHtml(originalText || 'No original message text available.')}</div>
        ${metaParts.length ? `<div class="og-nexus-spy-popover-meta">${metaParts.join('')}</div>` : ''}
    `;

    // Measure and position cleanly within viewport bounds (flip upward if near bottom)
    portal.style.left = '-9999px';
    portal.style.top = '-9999px';
    portal.classList.add('is-open');

    const anchorRect = anchor.getBoundingClientRect();
    const popRect = portal.getBoundingClientRect();
    const margin = 10;

    let left = anchorRect.right - popRect.width;
    if (left < margin) left = margin;
    if (left + popRect.width > window.innerWidth - margin) {
        left = window.innerWidth - popRect.width - margin;
    }

    let top = anchorRect.bottom + 8;
    if (top + popRect.height > window.innerHeight - margin) {
        top = Math.max(margin, anchorRect.top - popRect.height - 8);
    }

    portal.style.left = `${Math.round(left)}px`;
    portal.style.top = `${Math.round(top)}px`;
}

function showDotTooltip(anchor: HTMLElement, counterEspionage: number) {
    const portal = getSpyPopoverPortal();
    const ceTier = counterEspionage >= 50 ? 'high' : counterEspionage > 0 ? 'mid' : 'none';

    portal.innerHTML = `
        <div class="og-nexus-spy-dot-tip">
            <span class="og-nexus-spy-dot-tip-label">Counter-espionage</span>
            <span class="og-nexus-spy-ce-val ${ceTier !== 'none' ? `og-nexus-spy-ce-val--${ceTier}` : ''}">${counterEspionage}%</span>
        </div>
    `;

    portal.style.left = '-9999px';
    portal.style.top = '-9999px';
    portal.classList.add('is-open', 'og-nexus-spy-popover-portal--compact');

    const anchorRect = anchor.getBoundingClientRect();
    const popRect = portal.getBoundingClientRect();
    const margin = 10;

    let left = anchorRect.left + anchorRect.width / 2 - popRect.width / 2;
    if (left < margin) left = margin;
    if (left + popRect.width > window.innerWidth - margin) {
        left = window.innerWidth - popRect.width - margin;
    }

    let top = anchorRect.top - popRect.height - 8;
    if (top < margin) {
        top = anchorRect.bottom + 8;
    }

    portal.style.left = `${Math.round(left)}px`;
    portal.style.top = `${Math.round(top)}px`;
}

function hideSpyPopover() {
    if (spyPopoverPortal) {
        spyPopoverPortal.classList.remove('is-open', 'og-nexus-spy-popover-portal--compact');
    }
}

/**
 * Enhances ONLY incoming enemy espionage alerts (where an enemy spied the player)
 * with a clean, quiet visual strip displaying the real OGame planet/moon icons of both
 * the spying origin and the spied target, while keeping the exact original OGame text
 * inside an accessible "i" hover popover. Outgoing reports are left untouched.
 */
export function enhanceEspionageMessageCards(playerId?: string) {
    if (!isExtensionStillValid()) return;

    // Strictly run ONLY when the Espionage subtab (data-subtab-id="20") is active
    const isEspionageSubtabActive = !!document.querySelector('div.innerTabItem.active[data-subtab-id="20"]');
    if (!isEspionageSubtabActive) return;

    const myId = playerId || document.querySelector('meta[name="ogame-player-id"]')?.getAttribute('content') || '';
    const rawBlocks = document.querySelectorAll(
        '.msg:not([data-og-nexus-spy-visual="true"]) div.rawMessageData[data-raw-sourceplayerid][data-raw-counterespionagechance]'
    );

    for (const rawEl of rawBlocks) {
        const msgContainer = rawEl.closest('.msg') as HTMLElement | null;
        if (!msgContainer || isSharedMessage(msgContainer)) continue;

        const msgContent = msgContainer.querySelector('.msgContent') as HTMLElement | null;
        if (!msgContent) continue;

        const info = classifyEspionageMessage(rawEl, myId);
        // Mark as checked regardless so MutationObserver never re-scans
        msgContainer.setAttribute('data-og-nexus-spy-visual', 'true');

        // Only enhance incoming alerts where an enemy spied the player
        if (info.direction !== 'incoming') continue;

        msgContainer.style.overflow = 'visible';

        const originalText = (msgContent.textContent || '').replace(/\s+/g, ' ').trim();
        const dateText = (msgContainer.querySelector('.msgDate')?.textContent || '').trim();
        const apiKeyBtn = msgContainer.querySelector('.msgApiKeyBtn');
        const apiTitle = apiKeyBtn?.getAttribute('data-tooltip-title') || '';
        const apiKeyMatch = apiTitle.match(/sr-[a-z]{2}-\d+-[a-f0-9]+/i);
        const apiKey = rawEl.getAttribute('data-raw-hashcode') || (apiKeyMatch ? apiKeyMatch[0] : null);

        // Extract the real OGame planet/moon <img> icons & labels from the two coordinate links in .msgContent
        const txtLinks = Array.from(msgContent.querySelectorAll('a.txt_link'));
        const srcImgSrc = txtLinks[0]?.querySelector('img')?.getAttribute('src') || '';
        const tgtImgSrc = txtLinks[1]?.querySelector('img')?.getAttribute('src') || '';

        const targetSpanText = txtLinks[1]?.querySelector('span')?.textContent?.trim() || '';
        const targetNameClean = targetSpanText.replace(/\s*\[\d+:\d+:\d+\]\s*/, '').trim();

        // Extract attacker ranking from embedded tooltip HTML if present
        const playerSpan = msgContent.querySelector('span.player');
        const playerTooltip = playerSpan?.getAttribute('data-tooltip-title') || '';
        const rankMatch = playerTooltip.match(/category=1[^>]*>(\d+)<\/a>/i);
        const attackerRank = rankMatch ? `#${rankMatch[1]}` : '';

        const srcTypeLabel = info.sourcePlanetType === '3' ? 'Moon' : 'Planet';
        const tgtTypeLabel = info.targetPlanetType === '3' ? 'Moon' : 'Planet';

        const srcVisual = srcImgSrc
            ? `<img class="og-nexus-spy-body-icon" src="${escapeHtml(srcImgSrc)}" alt="${srcTypeLabel}" width="18" height="18" />`
            : (info.sourcePlanetType === '3' ? SVG_MOON : SVG_PLANET);

        const tgtVisual = tgtImgSrc
            ? `<img class="og-nexus-spy-body-icon" src="${escapeHtml(tgtImgSrc)}" alt="${tgtTypeLabel}" width="18" height="18" />`
            : (info.targetPlanetType === '3' ? SVG_MOON : SVG_PLANET);

        const isHighThreat = info.counterEspionage >= 50;

        // Format compact relative report age (e.g. "2m ago", "37m ago", "2h ago")
        const rawAgeSec = parseInt(rawEl.getAttribute('data-raw-reportage') || '', 10);
        let ageLabel = '';
        if (!isNaN(rawAgeSec) && rawAgeSec >= 0) {
            if (rawAgeSec < 60) ageLabel = `${rawAgeSec}s ago`;
            else if (rawAgeSec < 3600) ageLabel = `${Math.floor(rawAgeSec / 60)}m ago`;
            else if (rawAgeSec < 86400) ageLabel = `${Math.floor(rawAgeSec / 3600)}h ago`;
            else ageLabel = `${Math.floor(rawAgeSec / 86400)}d ago`;
        } else {
            const filterAge = (msgContainer.getAttribute('data-messages-filters-reportage') || '').trim();
            if (filterAge && filterAge !== '-') {
                ageLabel = `${filterAge.split(' ')[0]} ago`;
            }
        }

        const card = document.createElement('div');
        card.className = `og-nexus-spy-visual ${isHighThreat ? 'og-nexus-spy-visual--high' : ''}`;
        card.innerHTML = `
            <div class="og-nexus-spy-route">
                <button type="button" class="og-nexus-spy-dot-btn" aria-label="Counter-espionage ${info.counterEspionage}%">
                    <span class="og-nexus-spy-dot ${isHighThreat ? 'og-nexus-spy-dot--high' : ''}"></span>
                </button>
                <span class="og-nexus-spy-actor" title="${escapeHtml(info.sourcePlayerName || 'Unknown')}">
                    <span class="og-nexus-spy-actor-name">${escapeHtml(info.sourcePlayerName || 'Unknown')}</span>
                    ${attackerRank ? `<span class="og-nexus-spy-rank">${escapeHtml(attackerRank)}</span>` : ''}
                </span>
                <span class="og-nexus-spy-divider" aria-hidden="true"></span>
                <a class="og-nexus-spy-endpoint og-nexus-spy-endpoint--source" href="${buildGalaxyHref(info.sourceCoords)}" title="Spied from ${srcTypeLabel} [${escapeHtml(info.sourceCoords || '?')}]">
                    ${srcVisual}
                    <span class="og-nexus-spy-coords">[${escapeHtml(info.sourceCoords || '?')}]</span>
                </a>
                <span class="og-nexus-spy-arrow">${SVG_ARROW}</span>
                <a class="og-nexus-spy-endpoint og-nexus-spy-endpoint--target" href="${buildGalaxyHref(info.targetCoords)}" title="Your ${tgtTypeLabel}${targetNameClean ? ` · ${escapeHtml(targetNameClean)}` : ''} [${escapeHtml(info.targetCoords || '?')}]">
                    <span class="og-nexus-spy-target-left">
                        ${tgtVisual}
                        ${targetNameClean ? `<span class="og-nexus-spy-planet-name">${escapeHtml(targetNameClean)}</span>` : ''}
                    </span>
                    <span class="og-nexus-spy-coords og-nexus-spy-coords--muted">[${escapeHtml(info.targetCoords || '?')}]</span>
                </a>
            </div>
            <div class="og-nexus-spy-right">
                ${ageLabel ? `<span class="og-nexus-spy-age" title="${escapeHtml(dateText)}">${escapeHtml(ageLabel)}</span>` : ''}
                <div class="og-nexus-spy-info-wrap">
                    <button type="button" class="og-nexus-spy-info-btn" aria-label="Original espionage message">
                        ${SVG_INFO}
                    </button>
                </div>
            </div>
        `;

        const dotBtn = card.querySelector('.og-nexus-spy-dot-btn') as HTMLElement | null;
        if (dotBtn) {
            dotBtn.addEventListener('mouseenter', () => showDotTooltip(dotBtn, info.counterEspionage));
            dotBtn.addEventListener('mouseleave', hideSpyPopover);
            dotBtn.addEventListener('focus', () => showDotTooltip(dotBtn, info.counterEspionage));
            dotBtn.addEventListener('blur', hideSpyPopover);
        }

        const infoBtn = card.querySelector('.og-nexus-spy-info-btn') as HTMLElement | null;
        if (infoBtn) {
            infoBtn.addEventListener('mouseenter', () => showSpyPopover(infoBtn, originalText, dateText, apiKey));
            infoBtn.addEventListener('mouseleave', hideSpyPopover);
            infoBtn.addEventListener('focus', () => showSpyPopover(infoBtn, originalText, dateText, apiKey));
            infoBtn.addEventListener('blur', hideSpyPopover);
        }

        // Hide original prose children without destroying DOM nodes
        Array.from(msgContent.children).forEach((child) => {
            child.classList.add('og-nexus-spy-orig-hidden');
        });
        msgContent.appendChild(card);
    }
}

