export function weekStart(now) {
    const date = new Date(now);
    date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
    return date.toISOString().slice(0, 10);
}

export function groceryRows(items) {
    if (!Array.isArray(items)) return [];
    return items.filter(row => typeof row?.n === "string" && row.n.trim() && row.n.length <= 120
        && Number.isFinite(row.g) && row.g >= 0 && row.g <= 1e7)
        .map(row => ({ n: row.n, d: String(row.d || "").slice(0, 80), g: row.g,
            w: String(row.w || "").slice(0, 10), u: Number.isFinite(row.u) ? Math.min(1e7, Math.max(0, row.u)) : 0 }));
}

export async function savePortion(db, familyId, userId, body, now) {
    const { dateStr, slotKey, recipeId, grams, items } = body;
    const date = Date.parse(dateStr);
    const start = weekStart(now);
    if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== dateStr
        || date < Date.parse(start) || date >= Date.parse(start) + 7 * 86400000
        || !["breakfast", "lunch", "snack", "dinner"].includes(slotKey)
        || !Number.isInteger(grams) || grams < 0 || grams > 10000) return false;
    if (!recipeId || String(recipeId).length > 120) return false;
    const rows = grams ? groceryRows(items) : [];
    if (grams && (!rows.length || rows.some(r => !r.g) || rows.length > 80 || rows.length !== items.length)) return false;
    const allowed = `EXISTS (SELECT 1 FROM family_members m JOIN family_shared_meals s ON m.family_id=s.family_id
        WHERE m.family_id=? AND m.tg_id=? AND m.role IN ('owner','member')
        AND s.day_index=? AND s.slot_key=? AND s.recipe_id=?)`;
    const scope = [familyId, userId, (date - Date.parse(start)) / 86400000, slotKey, String(recipeId)];
    const result = grams
        ? await db.prepare(`INSERT INTO family_guest_portions(family_id,date_str,slot_key,recipe_id,grams,items_json)
            SELECT ?,?,?,?,?,? WHERE ${allowed}
            ON CONFLICT(family_id,date_str,slot_key) DO UPDATE SET grams=excluded.grams,
            recipe_id=excluded.recipe_id, items_json=excluded.items_json`)
            .bind(familyId, dateStr, slotKey, String(recipeId), grams,
                JSON.stringify(rows.map(r => ({ ...r, w: start, u: 0 }))), ...scope).run()
        : await db.prepare(`DELETE FROM family_guest_portions WHERE family_id=? AND date_str=? AND slot_key=?
            AND recipe_id=? AND ${allowed}`).bind(familyId, dateStr, slotKey, String(recipeId), ...scope).run();
    return result.meta.changes ? true : null;
}

export function shoppingList(members, guests) {
    const totals = new Map();
    function add(row) {
        const key = JSON.stringify([row.w, row.n.trim().toLowerCase()]);
        if (!totals.has(key)) totals.set(key, { ...row, g: 0, u: 0 });
        const total = totals.get(key);
        total.g += row.g;
        total.u += row.u;
    }
    for (const member of members) {
        if (member.role !== "shopper_only") groceryRows(member.groceryContrib).forEach(add);
    }
    guests.forEach(add);
    return [...totals.values()];
}

export function checkPrefix(key) {
    return key.startsWith("nx2|") ? key.slice(0, key.lastIndexOf("|") + 1) : key;
}

export async function applyCheck(db, familyId, user, body, now) {
    const { expectedVersion, requestId, checked, toggleUrgentId, itemKey } = body;
    const key = toggleUrgentId || itemKey;
    if (typeof key !== "string" || !key.trim() || key.length > 160 || typeof checked !== "boolean"
        || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0
        || typeof requestId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(requestId)) return 400;
    if (!toggleUrgentId && (key.startsWith("urgent:") || key === "__proto__" ||
        (key.startsWith("nx2|") && !/^nx2\|\d{4}-\d{2}-\d{2}\|[a-z0-9]+\|[^|]{1,75}\|(?:x|\d+|[a-z0-9]+~[a-z0-9]+~[a-z0-9]+)$/u.test(key)))) return 400;
    const prefix = toggleUrgentId ? "urgent:" + key : checkPrefix(key);
    const operation = JSON.stringify([prefix, key, checked, expectedVersion]);
    const args = [familyId, user.id, requestId];
    // D1 batch is a single transaction. Each write depends on the preceding
    // statement's changes(), so a duplicate or stale request changes no rows.
    const statements = [
        db.prepare(`INSERT INTO family_check_requests(family_id,tg_id,request_id,operation)
            SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM family_members WHERE family_id=? AND tg_id=?)
            AND COALESCE((SELECT version FROM family_check_versions WHERE family_id=? AND prefix=?),0)=?
            AND (?=0 OR EXISTS (SELECT 1 FROM family_grocery_urgent WHERE family_id=? AND id=?))
            ON CONFLICT DO NOTHING`).bind(...args, operation, familyId, user.id, familyId, prefix, expectedVersion,
                toggleUrgentId ? 1 : 0, familyId, key),
        db.prepare(`INSERT INTO family_check_versions(family_id,prefix,version) SELECT ?,?,1 WHERE changes()=1
            ON CONFLICT(family_id,prefix) DO UPDATE SET version=version+1`).bind(familyId, prefix)
    ];
    if (toggleUrgentId) {
        statements.push(db.prepare(`UPDATE family_grocery_urgent SET checked=?,updated_at=?
            WHERE family_id=? AND id=? AND changes()=1`).bind(Number(checked), now, familyId, key));
    } else {
        statements.push(db.prepare(`INSERT INTO family_grocery_checks(family_id,item_key,checked,actor_tg_id,actor_name,updated_at)
            SELECT ?,?,?,?,?,? WHERE changes()=1 ON CONFLICT(family_id,item_key) DO UPDATE SET
            checked=excluded.checked,actor_tg_id=excluded.actor_tg_id,actor_name=excluded.actor_name,updated_at=excluded.updated_at`)
            .bind(familyId, key, Number(checked), user.id, user.first_name, now));
        if (checked && key.startsWith("nx2|")) statements.push(db.prepare(`UPDATE family_grocery_checks SET checked=0
            WHERE family_id=? AND item_key<>? AND substr(item_key,1,length(?))=? AND changes()=1`)
            .bind(familyId, key, prefix, prefix));
    }
    const [inserted] = await db.batch(statements);
    if (inserted.meta.changes) return 200;
    const prior = await db.prepare("SELECT operation FROM family_check_requests WHERE family_id=? AND tg_id=? AND request_id=?")
        .bind(...args).first();
    return prior?.operation === operation ? 200 : 409;
}
