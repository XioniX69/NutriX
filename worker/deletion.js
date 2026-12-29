const scopes = [
    ["support_ticket_messages", "ticket_id IN (SELECT id FROM support_tickets WHERE user_tg_id = ?1)"],
    ["support_tickets", "user_tg_id = ?1"],
    ["user_consents", "user_id IN (SELECT internal_uuid FROM user_privacy_settings WHERE tg_id = ?1)"],
    ["user_privacy_settings"],
    ["family_achievement_pushes", "actor_tg_id = ?1 OR recipient_tg_id = ?1 OR family_id IN (SELECT id FROM families WHERE owner_tg_id = ?1)"],
    ["family_pro_discounts", "tg_id = ?1 OR granted_by_tg_id = ?1 OR family_id IN (SELECT id FROM families WHERE owner_tg_id = ?1)"],
    ["family_shared_meals", "updated_by = ?1 OR cook_tg_id = ?1"],
    ["family_grocery_checks", "actor_tg_id = ?1"],
    ["family_grocery_urgent", "added_by_tg_id = ?1"],
    ["family_dinner_votes", "created_by = ?1"],
    ["family_eating_out"],
    ["family_members"],
    ["families", "owner_tg_id = ?1"],
    ["ai_usage_daily", "user_key = 'tg:' || CAST(?1 AS INTEGER)"],
    ["ai_photo_usage"],
    ["telemetry_users"],
    ["user_push_prefs"],
    ["user_subscriptions"],
    ["subscription_renew_settings"],
    ["pro_access_overrides", "tg_id = ?1 OR updated_by = ?1"],
    ["payment_transactions"],
    ["test_pro_grants"]
].map(([table, where = "tg_id = ?1"]) => [table, where]);
const votePath = `'$."' || CAST(?1 AS INTEGER) || '"'`;
const voteScope = `json_type(votes_json, ${votePath}) IS NOT NULL`;
const requestScope = "EXISTS (SELECT 1 FROM test_deletion_requests WHERE tg_id = ?1)";
const counts = [...scopes, ["family_dinner_votes", voteScope]].map(([table, where]) =>
    `(SELECT count(*) FROM ${table} WHERE ${where})`
).join(" + ");

export async function handleTestDeletion(path, method, env, tgId, jsonRes) {
    if (env.NUTRIX_STAGE !== "test") return jsonRes({ error: "Unavailable" }, 503);
    if (!Number.isSafeInteger(tgId) || tgId <= 0) return jsonRes({ error: "Unauthorized" }, 401);
    if (!String(env.TESTER_IDS || "").split(",").map(id => id.trim()).includes(String(tgId))) {
        return jsonRes({ error: "Forbidden" }, 403);
    }
    if (!env.DB) return jsonRes({ error: "DB not configured" }, 503);
    const db = env.DB;
    const forAccount = sql => db.prepare(sql).bind(tgId);
    const inspect = forAccount(`SELECT (${counts}) AS remaining, ${requestScope} AS requested`);

    if (method === "GET" && path === "/account/delete") {
        const { remaining, requested } = await inspect.first();
        return jsonRes({ status: requested ? "requested" : remaining ? "ready" : "empty", remaining });
    }
    if (method === "POST" && path === "/account/delete/request") {
        await forAccount("INSERT OR IGNORE INTO test_deletion_requests (tg_id) VALUES (?1)").run();
        return jsonRes({ status: "requested" });
    }
    if (method !== "POST" || path !== "/account/delete") return jsonRes({ error: "Unavailable" }, 404);

    // Keep a shared family and hand ownership to the earliest remaining member.
    const nextOwner = "(SELECT tg_id FROM family_members WHERE family_id = families.id AND tg_id <> ?1 AND role = 'member' ORDER BY joined_at, tg_id LIMIT 1)";
    const results = await db.batch([
        forAccount(`UPDATE families SET owner_tg_id = ${nextOwner}
            WHERE owner_tg_id = ?1 AND ${nextOwner} IS NOT NULL AND ${requestScope}`),
        forAccount(`UPDATE family_members SET role = 'owner'
            WHERE tg_id <> ?1 AND role <> 'owner' AND family_id IN (SELECT family_id FROM family_members WHERE tg_id = ?1 AND role = 'owner')
              AND EXISTS (SELECT 1 FROM families WHERE id = family_members.family_id AND owner_tg_id = family_members.tg_id)
              AND ${requestScope}`),
        forAccount(`UPDATE family_dinner_votes SET votes_json = json_remove(votes_json, ${votePath})
            WHERE ${voteScope} AND ${requestScope}`),
        ...scopes.map(([table, where]) => forAccount(`DELETE FROM ${table} WHERE (${where}) AND ${requestScope}`)),
        inspect,
        forAccount(`DELETE FROM test_deletion_requests WHERE tg_id = ?1 AND (${counts}) = 0`)
    ]);
    const { remaining, requested } = results.at(-2).results[0];
    if (remaining) return jsonRes({ error: requested ? "Deletion incomplete" : "Deletion request required" }, 409);
    return jsonRes({ status: "empty", remaining: 0 });
}
