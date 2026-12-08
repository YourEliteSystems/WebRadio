"use strict";

const NavigationValidator = require("./NavigationValidator");
const LogManager = require("../diagnostics/logging/LogManager");

const logger = LogManager.getLogger("NavigationRegistry");

// Only the core may pass this value. A Symbol cannot cross an IPC boundary and
// cannot be reconstructed from a renderer-provided string, so no plugin can
// obtain core ownership by sending "core" or null.
const CORE_OWNER = Symbol("NavigationRegistry.CoreOwner");

function assertValidOwner(owner) {
    if (owner === CORE_OWNER) return;
    if (typeof owner !== "string" || owner.trim().length === 0) {
        throw new Error("Navigation entries require a trusted owner");
    }
    if (owner === "core") {
        throw new Error("The string 'core' is not a trusted navigation owner");
    }
}

function storedOwner(owner) {
    return owner === CORE_OWNER ? null : owner;
}

function ownsEntry(entry, owner) {
    if (entry.ownerPluginId === null) {
        return owner === CORE_OWNER;
    }
    return typeof owner === "string" && entry.ownerPluginId === owner;
}

function ownerLabel(owner) {
    if (owner === CORE_OWNER || owner === null || owner === undefined) return "core";
    return String(owner);
}

class NavigationRegistry {

    constructor() {
        this.sections = new Map();
        this.items = new Map();
    }

    /**
     * Registriert eine Navigations-Section.
     * @param {Object} section 
     * @param {string|null} ownerPluginId 
     * @returns {Object} Registrierte Section
     */
    registerSection(section, ownerPluginId) {
        assertValidOwner(ownerPluginId);
        const validation = NavigationValidator.validateSection(section);
        if (!validation.valid) {
            const msg = `Ungültige Section-Definition (${section?.id || 'unknown'}):\n${validation.errors.join("\n")}`;
            logger.error(msg);
            throw new Error(msg);
        }

        const owner = storedOwner(ownerPluginId);
        const existing = this.sections.get(section.id);
        if (existing) {
            if (!ownsEntry(existing, ownerPluginId)) {
                const msg = `Section mit ID "${section.id}" existiert bereits und gehört "${existing.ownerPluginId || 'core'}".`;
                logger.warn(`[NavigationRegistry] ${msg}`);
                throw new Error(msg);
            }
            // Idempotente Aktualisierung durch denselben Owner
            const updated = {
                ...existing,
                ...section,
                ownerPluginId: owner,
                updatedAt: Date.now()
            };
            this.sections.set(section.id, updated);
            logger.debug(`Section "${section.id}" aktualisiert von "${ownerLabel(ownerPluginId)}".`);
            return updated;
        }

        const entry = {
            id: section.id,
            label: section.label,
            icon: section.icon || null,
            collapsible: section.collapsible ?? true,
            expanded: section.expanded ?? true,
            order: typeof section.order === "number" ? section.order : 100,
            visible: section.visible ?? true,
            ownerPluginId: owner,
            createdAt: Date.now()
        };

        this.sections.set(section.id, entry);
        logger.info(`Section "${entry.id}" (${entry.label}) registriert von "${ownerLabel(ownerPluginId)}".`);
        return entry;
    }

    _assertParentOwnership(parentId, ownerPluginId) {
        if (!parentId) return;
        const parentSection = this.sections.get(parentId);
        if (parentSection.ownerPluginId !== null &&
            !ownsEntry(parentSection, ownerPluginId) && ownerPluginId !== CORE_OWNER) {
            const msg = `Parent-Section "${parentId}" gehört nicht zu "${ownerLabel(ownerPluginId)}".`;
            logger.warn(`[NavigationRegistry] ${msg}`);
            throw new Error(msg);
        }
    }

    /**
     * Registriert ein Navigations-Item (mit oder ohne übergeordnete Section).
     * @param {Object} item 
     * @param {string|null} ownerPluginId 
     * @returns {Object} Registriertes Item
     */
    registerItem(item, ownerPluginId) {
        assertValidOwner(ownerPluginId);
        const validation = NavigationValidator.validateItem(item);
        if (!validation.valid) {
            const msg = `Ungültige Item-Definition (${item?.id || 'unknown'}):\n${validation.errors.join("\n")}`;
            logger.error(msg);
            throw new Error(msg);
        }

        // Die Ziel-Section muss existieren und – für ein neues Item – dem selben
        // Owner gehören. Sonst könnte ein Plugin fremde Sections mit eigenen
        // Items bestücken, die beim Cleanup des Section-Owners mitgelöscht würden.
        const parentId = item.parent || null;
        if (parentId && !this.sections.has(parentId)) {
            const msg = `Parent-Section "${parentId}" existiert nicht für Item "${item.id}".`;
            logger.error(`[NavigationRegistry] ${msg}`);
            throw new Error(msg);
        }

        const owner = storedOwner(ownerPluginId);
        const existing = this.items.get(item.id);
        if (existing) {
            if (!ownsEntry(existing, ownerPluginId)) {
                const msg = `Navigation-Item mit ID "${item.id}" existiert bereits und gehört "${existing.ownerPluginId || 'core'}".`;
                logger.warn(`[NavigationRegistry] ${msg}`);
                throw new Error(msg);
            }
            this._assertParentOwnership(parentId, ownerPluginId);
            // Idempotente Aktualisierung durch denselben Owner
            const updated = {
                ...existing,
                ...item,
                parent: parentId,
                ownerPluginId: owner,
                updatedAt: Date.now()
            };
            this.items.set(item.id, updated);
            logger.debug(`Item "${item.id}" aktualisiert von "${ownerLabel(ownerPluginId)}".`);
            return updated;
        }

        this._assertParentOwnership(parentId, ownerPluginId);

        const entry = {
            id: item.id,
            parent: parentId,
            label: item.label,
            icon: item.icon || null,
            route: item.route || item.id,
            order: typeof item.order === "number" ? item.order : 100,
            visible: item.visible ?? true,
            disabled: item.disabled ?? false,
            ownerPluginId: owner,
            createdAt: Date.now()
        };

        this.items.set(item.id, entry);
        logger.info(`Item "${entry.id}" (${entry.label})${parentId ? ` unter "${parentId}"` : ' (Top-Level)'} registriert von "${ownerLabel(ownerPluginId)}".`);
        return entry;
    }

    /**
     * Aktualisiert ein bestehendes Item.
     * @param {string} id 
     * @param {Object} updates 
     * @param {string|null} ownerPluginId 
     */
    updateItem(id, updates = {}, ownerPluginId) {
        assertValidOwner(ownerPluginId);
        const item = this.items.get(id);
        if (!item) {
            throw new Error(`Item mit ID "${id}" wurde nicht gefunden.`);
        }

        if (!ownsEntry(item, ownerPluginId)) {
            throw new Error(`Keine Berechtigung: Item "${id}" gehört nicht zu "${ownerLabel(ownerPluginId)}".`);
        }

        if (updates.parent) {
            const parentSection = this.sections.get(updates.parent);
            if (!parentSection) {
                throw new Error(`Parent-Section "${updates.parent}" existiert nicht.`);
            }
            if (parentSection.ownerPluginId !== null &&
                !ownsEntry(parentSection, ownerPluginId) && ownerPluginId !== CORE_OWNER) {
                throw new Error(`Parent-Section "${updates.parent}" gehört nicht zu "${ownerLabel(ownerPluginId)}".`);
            }
        }

        const updated = {
            ...item,
            ...updates,
            id: item.id, // ID unveränderlich
            ownerPluginId: item.ownerPluginId,
            updatedAt: Date.now()
        };

        this.items.set(id, updated);
        logger.debug(`Item "${id}" aktualisiert.`);
        return updated;
    }

    /**
     * Entfernt ein Item anhand seiner ID.
     * @param {string} id 
     * @param {string|null} ownerPluginId 
     */
    removeItem(id, ownerPluginId) {
        assertValidOwner(ownerPluginId);
        const item = this.items.get(id);
        if (!item) return false;

        if (!ownsEntry(item, ownerPluginId)) {
            throw new Error(`Keine Berechtigung: Item "${id}" gehört nicht zu "${ownerLabel(ownerPluginId)}".`);
        }

        this.items.delete(id);
        logger.info(`Item "${id}" entfernt.`);
        return true;
    }

    /**
     * Entfernt eine Section und alle darin enthaltenen Items.
     * @param {string} id 
     * @param {string|null} ownerPluginId 
     */
    removeSection(id, ownerPluginId) {
        assertValidOwner(ownerPluginId);
        const section = this.sections.get(id);
        if (!section) return false;

        if (!ownsEntry(section, ownerPluginId)) {
            throw new Error(`Keine Berechtigung: Section "${id}" gehört nicht zu "${ownerLabel(ownerPluginId)}".`);
        }

        // Zugehörige Items entfernen, aber niemals fremde Einträge mitlöschen.
        for (const item of this.items.values()) {
            if (item.parent === id && !ownsEntry(item, ownerPluginId)) {
                throw new Error(`Section "${id}" enthält fremde Items; sie darf nicht entfernt werden.`);
            }
        }
        for (const [itemId, item] of this.items) {
            if (item.parent === id) {
                this.items.delete(itemId);
            }
        }

        this.sections.delete(id);
        logger.info(`Section "${id}" und zugehörige Items entfernt.`);
        return true;
    }

    /**
     * Entfernt alle Einträge (Sections und Items), die einem bestimmten Plugin gehören.
     * @param {string} pluginId 
     */
    clearPlugin(pluginId) {
        let removedItemsCount = 0;
        let removedSectionsCount = 0;

        // 1. Items des Plugins entfernen
        for (const [id, item] of this.items) {
            if (item.ownerPluginId === pluginId) {
                this.items.delete(id);
                removedItemsCount++;
            }
        }

        // 2. Sections des Plugins entfernen. Fremde Items unter einer Section
        // werden nie mitgelöscht; die Section bleibt dann aus Sicherheitsgründen
        // bestehen, bis der fremde Owner sie bereinigt.
        for (const [id, section] of this.sections) {
            if (section.ownerPluginId === pluginId) {
                const hasForeignItems = [...this.items.values()].some(
                    item => item.parent === id && item.ownerPluginId !== pluginId
                );
                if (hasForeignItems) {
                    logger.warn(`[NavigationRegistry] Section "${id}" enthält fremde Items und bleibt beim Cleanup erhalten.`);
                    continue;
                }
                for (const [itemId, item] of this.items) {
                    if (item.parent === id) {
                        this.items.delete(itemId);
                        removedItemsCount++;
                    }
                }
                this.sections.delete(id);
                removedSectionsCount++;
            }
        }

        if (removedItemsCount > 0 || removedSectionsCount > 0) {
            logger.info(`Plugin "${pluginId}" bereinigt: ${removedSectionsCount} Sections, ${removedItemsCount} Items entfernt.`);
        }
    }

    /**
     * Gibt den vollständigen Navigationsbaum zurück:
     * - sections: sortierte Sections mit ihren sichtbaren Items
     * - topLevelItems: sortierte Items ohne Parent
     */
    getTree() {
        const sectionsList = [...this.sections.values()]
            .filter(sec => sec.visible !== false)
            .sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
            .map(sec => ({
                ...sec,
                type: 'section',
                items: [...this.items.values()]
                    .filter(item => item.parent === sec.id && item.visible !== false)
                    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
            }));

        const topLevelItems = [...this.items.values()]
            .filter(item => (!item.parent || item.parent === null) && item.visible !== false)
            .sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
            .map(item => ({
                ...item,
                type: 'item'
            }));

        return {
            sections: sectionsList,
            topLevelItems: topLevelItems
        };
    }

    getSection(id) {
        return this.sections.get(id) || null;
    }

    getItem(id) {
        return this.items.get(id) || null;
    }

    getAllSections() {
        return [...this.sections.values()]
            .filter(sec => sec.visible !== false)
            .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
    }

    getItemsBySection(sectionId) {
        return [...this.items.values()]
            .filter(item => item.parent === sectionId && item.visible !== false)
            .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
    }

    getTopLevelItems() {
        return [...this.items.values()]
            .filter(item => (!item.parent || item.parent === null) && item.visible !== false)
            .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
    }

    clearAll() {
        this.sections.clear();
        this.items.clear();
    }

}

module.exports = new NavigationRegistry();
module.exports.CORE_OWNER = CORE_OWNER;
