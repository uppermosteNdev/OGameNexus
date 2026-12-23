// This script runs in the "MAIN" world, meaning it has access to the page's global variables like 'initOverlays'
import { IS_EXTENSION_DISABLED } from '../config/killSwitch';

if (!IS_EXTENSION_DISABLED) {
// Initialize OGLight suppression attribute as early as possible in the MAIN world
try {
    const cachedCleanOGLight = localStorage.getItem('og_nexus_clean_oglight');
    const shouldClean = cachedCleanOGLight !== 'false';
    if (document.documentElement) {
        document.documentElement.setAttribute('data-nexus-clean-oglight', String(shouldClean));
    }
} catch (e) {}

// Listen for updates from content script
window.addEventListener('ogame-nexus-settings-updated', (e: any) => {
    try {
        const removeOGLight = e.detail?.removeOGLightDuplicates !== false;
        localStorage.setItem('og_nexus_clean_oglight', String(removeOGLight));
        if (document.documentElement) {
            document.documentElement.setAttribute('data-nexus-clean-oglight', String(removeOGLight));
        }
    } catch (err) {}
});

window.addEventListener('ogame-nexus-set-hold-time', (e: any) => {
    try {
        const requested = Number(e?.detail?.holdTime || 0);
        const anomalyDurationSeconds = Number(e?.detail?.anomalyDurationSeconds || 0);
        const safetyBufferSeconds = Number(e?.detail?.safetyBufferSeconds ?? 30);
        if (!(requested > 0) && !(anomalyDurationSeconds > 0)) return;

        const select = document.querySelector<HTMLSelectElement>(
            '#fleet2 #holdingtime, #fleet2 select[name="holdingtime"], #holdtimeline select'
        );
        if (!select) return;

        const options = Array.from(select.options)
            .map((o) => parseInt(o.value, 10))
            .filter((n) => !isNaN(n) && n > 0)
            .sort((a, b) => a - b);

        const fd = (window as any).fleetDispatcher;

        // When anomalyDurationSeconds is provided and OGame's live fleetDispatcher exposes
        // the exact one-way flight duration, compute the authoritative minimum hold time:
        //   liveFlightSeconds + holdHours * 3600 >= anomalyDurationSeconds + safetyBufferSeconds
        let targetHold = requested;
        if (anomalyDurationSeconds > 0 && fd) {
            let liveFlightSeconds = 0;
            try {
                if (typeof fd.getDuration === 'function') {
                    liveFlightSeconds = Number(fd.getDuration());
                } else if (typeof fd.duration === 'number') {
                    liveFlightSeconds = fd.duration;
                } else if (typeof fd.flightDuration === 'number') {
                    liveFlightSeconds = fd.flightDuration;
                }
            } catch {}

            if (Number.isFinite(liveFlightSeconds) && liveFlightSeconds > 0) {
                const candidateHours = options.length > 0 ? options : [1, 2, 4, 8, 16, 32];
                const requiredTotalSeconds = anomalyDurationSeconds + Math.max(0, safetyBufferSeconds);
                targetHold =
                    candidateHours.find((h) => liveFlightSeconds + h * 3600 >= requiredTotalSeconds) ??
                    candidateHours[candidateHours.length - 1];
            }
        }

        if (!(targetHold > 0)) return;

        let chosen = targetHold;
        if (options.length > 0) {
            chosen = options.find((n) => n >= targetHold) ?? options[options.length - 1];
        }

        select.value = String(chosen);

        const dropdownLabel =
            select.closest('#holdtimeline, .selectWrapper, td, li')?.querySelector<HTMLElement>('.dropdown a') ||
            document.querySelector<HTMLElement>('#fleet2 #holdtimeline .dropdown a');
        if (dropdownLabel) {
            dropdownLabel.textContent = String(chosen);
        }

        select.dispatchEvent(new Event('change', { bubbles: true }));

        if (fd) {
            fd.holdingTime = chosen;
            if (typeof fd.updateHoldingTime === 'function') fd.updateHoldingTime();
            if (typeof fd.refresh === 'function') fd.refresh();
        }
    } catch (err) {}
});

function getActiveSubtabId(msgMgr?: any): string {
    const activeSubtabEl = document.querySelector('div.innerTabItem.active[data-subtab-id]');
    if (activeSubtabEl) {
        const id = activeSubtabEl.getAttribute('data-subtab-id');
        if (id) return id;
    }
    const container = document.querySelector('#messagescomponent, #messagecontainercomponent') as HTMLElement | null;
    if (container && container.dataset.tab) {
        return container.dataset.tab;
    }
    if (msgMgr && msgMgr.tabID) {
        return String(msgMgr.tabID);
    }
    const htmlSubtab = document.documentElement?.getAttribute('data-nexus-active-subtab');
    if (htmlSubtab) {
        return htmlSubtab;
    }
    try {
        const urlParams = new URLSearchParams(window.location.search);
        const tab = urlParams.get('tab');
        if (tab) return tab;
    } catch (e) {}
    return '';
}

function updateActiveSubtabAttr(subtab?: string | null) {
    try {
        if (!document.documentElement) return;
        const target = subtab || getActiveSubtabId();
        if (target) {
            document.documentElement.setAttribute('data-nexus-active-subtab', target);
        }
    } catch (e) {}
}

// Initial active subtab detection
updateActiveSubtabAttr();

// Sync active subtab when switching tabs via user click
document.addEventListener('click', (e) => {
    const tabEl = (e.target as HTMLElement)?.closest('div.innerTabItem, div.singleTab');
    if (tabEl) {
        const subtabId = tabEl.getAttribute('data-subtab-id') || tabEl.getAttribute('data-category-id');
        if (subtabId) {
            updateActiveSubtabAttr(subtabId);
        }
    }
}, true);

function shouldSuppressOGLightCards(): boolean {
    try {
        return document.documentElement.getAttribute('data-nexus-clean-oglight') !== 'false';
    } catch {
        return true;
    }
}

function patchMessageManager(msgMgr: any) {
    if (!msgMgr || msgMgr.__nexusPatched) return;
    msgMgr.__nexusPatched = true;

    const origSummarize = msgMgr.summarize;
    if (typeof origSummarize === 'function') {
        msgMgr.summarize = function(message: any) {
            if (shouldSuppressOGLightCards()) {
                const activeSubtab = getActiveSubtabId(msgMgr);
                const isCombatTab = activeSubtab === '21';
                const isExpeditionTab = activeSubtab === '22';

                // Strictly enforce suppression ONLY for Combat Reports (21) and Expeditions (22) tabs!
                // All other tabs (Unions/Transport 23, Other 24, Espionage 20, etc.) must NEVER be suppressed!
                if (isCombatTab || isExpeditionTab) {
                    const type = Number(message?.globalTypeID);
                    const shouldSuppress = (isCombatTab && (type === 25 || type === 48 || type === 54)) ||
                                           (isExpeditionTab && (type === 41 || type === 61));

                    if (shouldSuppress) {
                        const dom = document.querySelector(`[data-msg-id="${message?.id}"]`);
                        if (dom) {
                            const content = dom.querySelector('.msgContent');
                            if (content) content.classList.remove('ogl_hidden');
                            dom.querySelectorAll('.ogl_battle').forEach(el => el.remove());
                        }
                        return; // Skip OGLight visual creation entirely on Combat & Expedition tabs
                    }
                }
            }
            return origSummarize.apply(this, arguments);
        };
    }
}

function patchOGL(ogl: any) {
    if (!ogl || typeof ogl !== 'object') return;
    if (ogl._message) {
        patchMessageManager(ogl._message);
    }
    
    // Also intercept future assignment of _message
    let _msg = ogl._message;
    try {
        Object.defineProperty(ogl, '_message', {
            configurable: true,
            enumerable: true,
            get() { return _msg; },
            set(val) {
                _msg = val;
                patchMessageManager(val);
            }
        });
    } catch (e) {}
}

try {
    let currentOgl = (window as any).ogl;
    if (currentOgl) {
        patchOGL(currentOgl);
    }
    Object.defineProperty(window, 'ogl', {
        configurable: true,
        enumerable: true,
        get() { return currentOgl; },
        set(val) {
            currentOgl = val;
            patchOGL(val);
        }
    });
} catch (e) {}

const oglPatchInterval = setInterval(() => {
    const ogl = (window as any).ogl;
    if (ogl && ogl._message) {
        if (!ogl._message.__nexusPatched) {
            patchOGL(ogl);
        }
    }
}, 50);
setTimeout(() => clearInterval(oglPatchInterval), 15000);

let overlaysTimeout: any = null;
window.addEventListener('ogame-nexus-trigger-tooltips', () => {
    try {
        if (overlaysTimeout) clearTimeout(overlaysTimeout);
        overlaysTimeout = setTimeout(() => {
            const win = window as any;
            if (typeof win.initOverlays === 'function') {
                try { win.initOverlays(); } catch {}
            }
            if (typeof win.initTooltips === 'function') {
                try { win.initTooltips(); } catch {}
            }
        }, 40);
    } catch (e) {
        console.warn('OGame Nexus: Error triggering tooltips in page context', e);
    }
});

window.addEventListener('ogame-nexus-request-raw-messages', () => {
    try {
        // Double-check we are on Page 1 before interrogating window.ogame.messages.content.
        // window.ogame.messages.content contains all messages for the section, so on page 2+
        // it must never be read or re-processed.
        const currentSpan = document.querySelector('.messagePaginator .currentPage .current, .messagePaginator .current, .currentPage .current');
        if (currentSpan) {
            const pageText = currentSpan.textContent?.trim();
            if (pageText && pageText !== '1') {
                return;
            }
        }
        const prevBtn = document.querySelector('.messagePaginator .previousPage button, .messagePaginator button.previous, .messagePaginator .firstPage button, .messagePaginator button.first') as HTMLButtonElement | null;
        if (prevBtn && !prevBtn.hasAttribute('disabled') && !prevBtn.disabled && !prevBtn.classList.contains('disabled')) {
            return;
        }

        // @ts-ignore
        const messages = window.ogame?.messages?.content;
        if (Array.isArray(messages)) {
            window.dispatchEvent(new CustomEvent('ogame-nexus-response-raw-messages', {
                detail: { content: messages }
            }));
        }
    } catch (e) {
        console.warn('OGame Nexus: Error retrieving raw messages in page context', e);
    }
});

window.addEventListener('ogame-nexus-navigate-galaxy', (e: any) => {
    try {
        const { galaxy, system } = e.detail || {};
        // @ts-ignore
        if (typeof canGalaxyGo === 'function') {
            // @ts-ignore
            canGalaxyGo(galaxy, system);
        } else {
            const galaxyInput = document.getElementById('galaxy_input') as HTMLInputElement | null;
            const systemInput = document.getElementById('system_input') as HTMLInputElement | null;
            if (galaxyInput && systemInput) {
                galaxyInput.value = String(galaxy);
                systemInput.value = String(system);
                
                galaxyInput.dispatchEvent(new Event('change', { bubbles: true }));
                systemInput.dispatchEvent(new Event('change', { bubbles: true }));
                galaxyInput.dispatchEvent(new Event('input', { bubbles: true }));
                systemInput.dispatchEvent(new Event('input', { bubbles: true }));
                
                const parent = galaxyInput.parentElement || document;
                const goBtn = parent.querySelector('.btn_blue, input[type="button"], button') as HTMLElement | null;
                if (goBtn) {
                    goBtn.click();
                }
            }
        }
    } catch (err) {
        console.warn('OGame Nexus: Error navigating galaxy in page context', err);
    }
});

// Bridge read-only OGame locale globals (LocalizationStrings & Orion scannerLoca/loca)
// to the isolated content script via DOM attribute so multi-language parsing works cleanly.
const ORION_LOCA_KEYS = [
    'LOCA_ORION_DELIVERY',
    'LOCA_ORION_COMBAT',
    'LOCA_ORION_RANDOM_SHIPS',
    'LOCA_ALL_RESOURCE',
    'LOCA_ALL_METAL',
    'LOCA_ALL_CRYSTAL',
    'LOCA_ALL_DEUTERIUM',
    'LOCA_ALL_FOOD',
    'LOCA_ALL_COMBAT',
    'LOCA_ALL_PVP',
    'LOCA_ALL_PVE',
    'LOCA_ALL_LEVEL',
    'LOCA_ALL_LITHIUM',
    'LOCA_ALL_COST',
    'LOCA_ALL_SHIPS',
    'LOCA_ALL_FLEETS',
    'LOCA_ALL_ARRIVAL',
    'LOCA_ORION_ARRIVAL_TIME',
    'LOCA_ORION_FLEET',
    'LOCA_ORION_WORK_COL_FLEET',
    'LOCA_ORION_WAVE',
    'LOCA_ORION_NO_REWARDS',
    'LOCA_ORION_NO_REWARDS_AVAILABLE',
    'LOCA_ORION_NO_FURTHER_WAVES',
    'LOCA_ORION_MISSION_REWARDS',
    'LOCA_ORION_COLLECT_REWARDS',
    'LOCA_ORION_REWARD_TYPE_SPECIES_EXPERIENCE',
    'LOCA_ALL_LIFEFORM_ARTIFACTS',
    'LOCA_TECH_WEAPONSTECHNOLOGY_NAME',
    'LOCA_TECH_SHIELDINGTECHNOLOGY_NAME',
    'LOCA_TECH_ARMOURTECHNOLOGY_NAME',
];

function publishGameLocaleBridge() {
    try {
        if (!document.documentElement) return;
        const win = window as any;
        const ls = win.LocalizationStrings;
        const orionLoca: Record<string, string> = {};
        const locaSources = [win.loca, win.orion?.loca, win.scannerLoca];
        for (const src of locaSources) {
            if (src && typeof src === 'object') {
                for (const k of ORION_LOCA_KEYS) {
                    if (typeof src[k] === 'string' && src[k].trim()) {
                        orionLoca[k] = src[k].trim();
                    }
                }
            }
        }
        const payload = {
            timeunits: ls?.timeunits || null,
            decimalPoint: typeof ls?.decimalPoint === 'string' ? ls.decimalPoint : null,
            thousandSeperator: typeof ls?.thousandSeperator === 'string' ? ls.thousandSeperator : null,
            unitKilo: typeof ls?.unitKilo === 'string' ? ls.unitKilo : null,
            unitMega: typeof ls?.unitMega === 'string' ? ls.unitMega : null,
            unitMilliard: typeof ls?.unitMilliard === 'string' ? ls.unitMilliard : null,
            orionLoca,
        };
        document.documentElement.setAttribute('data-nexus-game-loca', JSON.stringify(payload));
    } catch {}
}

publishGameLocaleBridge();
window.addEventListener('ogame-nexus-request-game-loca', () => {
    publishGameLocaleBridge();
});

// Hook jQuery AJAX requests to detect message list loads
function hookJQueryAjax() {
    // @ts-ignore
    if (typeof $ === 'function' && $.fn && typeof $(document).on === 'function') {
        // @ts-ignore
        $(document).on("ajaxSuccess", (event, xhr, settings) => {
            if (settings) {
                const url = typeof settings.url === 'string' ? settings.url : '';
                let data = '';
                if (typeof settings.data === 'string') {
                    data = settings.data;
                } else if (settings.data && typeof settings.data === 'object') {
                    try {
                        // @ts-ignore
                        if (typeof $ === 'function' && $.param) {
                            // @ts-ignore
                            data = $.param(settings.data);
                        } else {
                            data = JSON.stringify(settings.data);
                        }
                    } catch (e) {
                        try {
                            data = Object.keys(settings.data).map(k => `${k}=${(settings.data as any)[k]}`).join('&');
                        } catch (e2) {}
                    }
                }
                if (url.includes('action=getMessagesList') || data.includes('action=getMessagesList')) {
                    let subtab: string | null = null;
                    try {
                        const params = new URLSearchParams(typeof data === 'string' && data ? data : (typeof url === 'string' && url.includes('?') ? url.split('?')[1] : ''));
                        subtab = params.get('tab') || params.get('subtabId');
                    } catch (e) {}
                    if (subtab) {
                        updateActiveSubtabAttr(subtab);
                    } else {
                        setTimeout(updateActiveSubtabAttr, 10);
                    }

                    // If it's not a trash tab / delete operation
                    if (!data.includes('showTrash=true') && !url.includes('showTrash=true')) {
                        let page: number | undefined = undefined;
                        try {
                            const params = new URLSearchParams(typeof data === 'string' && data ? data : (typeof url === 'string' && url.includes('?') ? url.split('?')[1] : ''));
                            const p = params.get('pagination') || params.get('page') || params.get('curPage');
                            if (p) page = parseInt(p, 10);
                        } catch (e) {}
                        window.dispatchEvent(new CustomEvent('ogame-nexus-ajax-messages-loaded', {
                            detail: { page }
                        }));
                    }
                }

                const lowerUrl = url.toLowerCase();
                const lowerData = data.toLowerCase();

                // Intercept Fleet Event List (separate lightweight fetchEventBox JSON from full fetchEvents HTML)
                if (lowerUrl.includes('component=eventlist') || lowerData.includes('component=eventlist')) {
                    try {
                        const rawText = xhr?.responseText || '';
                        if (lowerUrl.includes('action=fetcheventbox') || lowerData.includes('action=fetcheventbox')) {
                            window.dispatchEvent(new CustomEvent('ogame-nexus-ajax-eventbox-loaded', {
                                detail: { json: rawText }
                            }));
                        } else {
                            window.dispatchEvent(new CustomEvent('ogame-nexus-ajax-eventlist-loaded', {
                                detail: { html: rawText }
                            }));
                        }
                    } catch (e) {}
                }

                // Intercept Trader Import/Export operations (case-insensitive: live URLs use lowercase action=importexport)
                const isTraderImportExport =
                    lowerUrl.includes('traderimportexport') ||
                    lowerData.includes('traderimportexport') ||
                    lowerUrl.includes('importexport') ||
                    lowerData.includes('importexport') ||
                    lowerUrl.includes('action=takeitem') ||
                    lowerData.includes('action=takeitem') ||
                    ((lowerUrl.includes('component=trader') || lowerData.includes('component=trader')) &&
                        (lowerUrl.includes('action=buyitem') || lowerData.includes('action=buyitem') || lowerUrl.includes('asjson=1')));

                if (isTraderImportExport) {
                    try {
                        const rawText = xhr?.responseText || '';
                        window.dispatchEvent(new CustomEvent('ogame-nexus-ajax-importexport-loaded', {
                            detail: { response: rawText, url, data }
                        }));
                    } catch (e) {}
                }

                // Intercept native Production Queue popup AJAX if opened in-game
                if (lowerUrl.includes('component=productionqueue') || lowerData.includes('component=productionqueue')) {
                    try {
                        const rawText = xhr?.responseText || '';
                        window.dispatchEvent(new CustomEvent('ogame-nexus-ajax-productionqueue-loaded', {
                            detail: { html: rawText }
                        }));
                    } catch (e) {}
                }

                // Intercept OGame's own Shop / Inventory AJAX responses (live-verified: OGame auto-fires
                // action=inventoryGet after activating an item or opening the Inventory tab)
                if (lowerUrl.includes('action=inventoryget') || lowerData.includes('action=inventoryget')) {
                    try {
                        const rawText = xhr?.responseText || '';
                        window.dispatchEvent(new CustomEvent('ogame-nexus-ajax-inventory-loaded', {
                            detail: { action: 'inventoryGet', response: rawText }
                        }));
                    } catch (e) {}
                } else if (
                    ((lowerUrl.includes('component=shop') || lowerData.includes('component=shop')) &&
                        (lowerUrl.includes('action=activate') || lowerData.includes('action=activate') ||
                         lowerUrl.includes('action=purchase') || lowerData.includes('action=purchase') ||
                         lowerUrl.includes('action=buy') || lowerData.includes('action=buy'))) ||
                    ((lowerUrl.includes('component=itemactions') || lowerData.includes('component=itemactions')) &&
                        (lowerUrl.includes('action=activate') || lowerUrl.includes('action=buyandactivate')))
                ) {
                    try {
                        window.dispatchEvent(new CustomEvent('ogame-nexus-ajax-inventory-mutated', {
                            detail: { url, data }
                        }));
                    } catch (e) {}
                }
                if (lowerUrl.includes('component=orion') || lowerData.includes('component=orion')) {
                    setTimeout(publishGameLocaleBridge, 30);
                }
            }
        });
    } else {
        setTimeout(hookJQueryAjax, 50);
    }
}
hookJQueryAjax();
}

