import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createHmac } from "node:crypto";

const token = "local-fixture-only";
export function fixtureDb() {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys=ON");
    db.exec(readFileSync(new URL("../worker/schema.sql", import.meta.url), "utf8"));
    const migrations = new URL("../worker/migrations/", import.meta.url);
    for (const file of readdirSync(migrations).filter(f => f.endsWith(".sql")).sort()) {
        db.exec(readFileSync(new URL(file, migrations), "utf8"));
    }
    const env = {
        BOT_TOKEN: token, BOT_USERNAME: "NutriXFixtureBot", SUPPORT_BOT_TOKEN: token, ADMIN_TG_IDS: "81001",
        DB: {
            prepare(sql) {
                const statement = db.prepare(sql);
                function bind(...params) {
                    return {
                        params, statement,
                        first: async () => statement.get(...params) ?? null,
                        all: async () => ({ results: statement.all(...params) }),
                        run: async () => {
                            const { changes, lastInsertRowid } = statement.run(...params);
                            return { meta: { changes: Number(changes), last_row_id: Number(lastInsertRowid) } };
                        }
                    };
                }
                return { bind, ...bind() };
            },
            async batch(statements) {
                db.exec("BEGIN");
                try {
                    const results = [];
                    for (const statement of statements) results.push(await statement.run());
                    db.exec("COMMIT");
                    return results;
                } catch (error) { db.exec("ROLLBACK"); throw error; }
            }
        }
    };
    return { db, env };
}

export function signedFixture(id, secret = token) {
    const data = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: "Fixture " + id }) });
    const signatureInput = Array.from(data.entries()).map(([k,v]) => k + "=" + v).sort().join("\n");
    const key = createHmac("sha256", "WebAppData").update(secret).digest();
    data.set("hash", createHmac("sha256", key).update(signatureInput).digest("hex"));
    return data.toString();
}
