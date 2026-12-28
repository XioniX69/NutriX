// Grocery checklist data is tied to a week and source, not to a label or a page.
const aliases = new Map([
    ["филе куриное", "куриное филе"],
    ["куриная грудка без кожи", "куриное филе"],
    ["яйца куриные", "куриные яйца"],
    ["морковь свежая", "морковь"],
    ["свекла свежая", "свекла"]
]);
const canonicalLabels = new Map([["куриное филе", "Куриное филе"], ["куриные яйца", "Яйца куриные"], ["морковь", "Морковь"], ["свекла", "Свёкла"]]);
export function groceryIdentity(value, convertPreparation = false) {
    const original = String(value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ");
    // Remove cooking suffix only if the caller converted that weight into shopping weight.
    const display = convertPreparation ? original.replace(/\s*\((?:вар[её]н|запеч[её]н|жарен|отварн|свеж)[^)]*\)\s*$/iu, "").trim() : original;
    const raw = display.toLowerCase().replace(/ё/g, "е");
    const id = aliases.get(raw) || raw;
    return { id, name: canonicalLabels.get(id) || display };
}
export function groceryAmount(value) {
    return value === true ? true : Math.min(1e7, Math.max(0, Math.round(Number(value) || 0)));
}
export function familyGroceryPrefix(week, id) {
    // Retain the complete key for common names and a compact deterministic discriminator for long ones.
    const text = String(id);
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
    return `nx2|${week}|${(hash >>> 0).toString(36)}|${text.replaceAll("|", " ").slice(0, 75)}|`;
}
export function groceryCredit(amount, consumed = 0, stock = 0) {
    return amount !== true && (consumed || stock) ? [amount, consumed, stock] : amount;
}

export function remainingGroceryCredit(credit, consumed) {
    const [amount, checkpoint, stock] = Array.isArray(credit) ? credit : [credit, 0, 0];
    if (amount === true) return true;
    return Math.max(0, groceryAmount(amount) - Math.max(0, consumed - groceryAmount(checkpoint) - groceryAmount(stock)));
}

export function groceryCreditKey(credit) {
    if (credit === true) return "x";
    return Array.isArray(credit) ? credit.map(n => groceryAmount(n).toString(36)).join("~") : String(credit);
}

export function familyGroceryAmount(checks, prefix, consumed = 0) {
    let amount = 0, by = "";
    for (const [key, info] of Object.entries(checks || {})) {
        if (!info?.checked || !key.startsWith(prefix)) continue;
        const tail = key.slice(prefix.length);
        const credit = tail === "x" ? true : tail.includes("~") ? tail.split("~").map(n => parseInt(n, 36)) : tail;
        const current = remainingGroceryCredit(credit, consumed);
        if (current === true || (amount !== true && current > amount)) {
            amount = current;
            by = info.actorName || "";
        }
    }
    return { amount, by };
}
