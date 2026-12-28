// CloudStorage has no compare-and-set. Publish immutable commits so simultaneous
// writers cannot destroy each other's copies, and stop when the cloud has two heads.
const V1_HEAD = "nx_snapshot_v1";
const V1_PART = "nx_part_";
const COMMIT = "nx_commit_v2_";
const PART = "nx_part_v2_";
const LEGACY = ["nx_p", "nx_w", "nx_m"];
const MAX_PARTS = 64;
const ORPHAN_GRACE = 60000;
const REVISION = /^[a-z0-9]{1,16}-[a-z0-9]{1,16}$/;
const PART_PATTERN = /^nx_part_v2_([a-z0-9]+-[a-z0-9]+)_\d+$/;
const seenOrphans = new Map();
let lastSweep = 0;

export class CloudSnapshotTooLarge extends Error {}
export class CloudSnapshotConflict extends Error {
    constructor(multiple = false) {
        super(multiple ? "Competing cloud revisions" : "Cloud revision changed");
        this.multiple = multiple;
    }
}

const partKeys = ({ id, count }, prefix = PART) => Array.from({ length: count }, (_, n) => prefix + id + "_" + n);

function request(send) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("CloudStorage timeout")), 8000);
        try {
            send((error, value) => {
                clearTimeout(timer);
                if (error) reject(new Error("CloudStorage error"));
                else resolve(value);
            });
        } catch (error) {
            clearTimeout(timer);
            reject(error);
        }
    });
}

async function get(storage, keys) {
    const result = await request(done => storage.getItems(keys, done));
    if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Invalid CloudStorage response");
    return result;
}

async function getKeys(storage) {
    const keys = await request(done => storage.getKeys(done));
    if (!Array.isArray(keys)) throw new Error("Invalid CloudStorage key list");
    return keys;
}

async function set(storage, key, value) {
    if (await request(done => storage.setItem(key, value, done)) !== true) throw new Error("CloudStorage write not confirmed");
}

function parseManifest(value, version) {
    const manifest = JSON.parse(value);
    if (manifest?.v !== version || typeof manifest.id !== "string" || !REVISION.test(manifest.id)
        || !Number.isInteger(manifest.count) || manifest.count < 1 || manifest.count > MAX_PARTS
        || (version === 2 && manifest.parent != null &&
            (typeof manifest.parent !== "string" || !REVISION.test(manifest.parent) || manifest.parent === manifest.id))) {
        throw new Error("Invalid cloud snapshot manifest");
    }
    return manifest;
}

function legacyRevision(data) {
    if (!data.nx_p) return "empty";
    // A change token, not a security check: old writers do not publish revision IDs.
    const text = JSON.stringify(LEGACY.map(key => data[key] || ""));
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
    return "legacy:" + text.length + ":" + (hash >>> 0).toString(36);
}

async function current(storage) {
    if (typeof storage.getKeys === "function") {
        for (let attempt = 0; attempt < 2; attempt++) {
            const keys = (await getKeys(storage)).filter(key => typeof key === "string" && key.startsWith(COMMIT));
            if (!keys.length) break;
            const commits = new Map();
            for (let from = 0; from < keys.length; from += 64) {
                const batch = keys.slice(from, from + 64);
                const values = await get(storage, batch);
                for (const key of batch) {
                    // A newer commit may have pruned this ancestor since getKeys.
                    if (!values[key]) continue;
                    const commit = parseManifest(values[key], 2);
                    if (key !== COMMIT + commit.id) throw new Error("Misnamed cloud snapshot");
                    commits.set(commit.id, commit);
                }
            }
            if (!commits.size) continue;
            const parents = new Set([...commits.values()].map(commit => commit.parent));
            const heads = [...commits.values()].filter(commit => !parents.has(commit.id));
            if (heads.length > 1) throw new CloudSnapshotConflict(true);
            if (heads.length !== 1) throw new Error("Invalid cloud snapshot ancestry");
            return { revision: "v2:" + heads[0].id, head: heads[0], commits };
        }
    }
    const legacy = await get(storage, [V1_HEAD, ...LEGACY]);
    const head = legacy[V1_HEAD] ? parseManifest(legacy[V1_HEAD], 1) : null;
    return { revision: head ? "v1:" + head.id : legacyRevision(legacy), head, legacy };
}

function splitUtf8(text, limit) {
    const result = [];
    let start = 0, index = 0, bytes = 0;
    for (const char of text) {
        const cp = char.codePointAt(0);
        const size = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
        if (bytes + size > limit) {
            result.push(text.slice(start, index));
            start = index;
            bytes = 0;
        }
        bytes += size;
        index += char.length;
    }
    result.push(text.slice(start));
    return result;
}

async function remove(storage, keys) {
    if (!keys.length || typeof storage.removeItems !== "function") return false;
    try { return await request(done => storage.removeItems(keys, done)) === true; }
    catch (_) { return false; }
}

async function pruneAncestors(storage, info) {
    if (!info.commits) return;
    const oldestFirst = [];
    const visited = new Set();
    for (let p = info.head.parent; info.commits.has(p) && !visited.has(p); p = info.commits.get(p).parent) {
        visited.add(p);
        oldestFirst.unshift(info.commits.get(p));
    }
    // Remove commits in order, stopping on uncertainty; a missing link must not
    // make an even older valid ancestor look like a competing head.
    for (const ancestor of oldestFirst) {
        if (!await remove(storage, [COMMIT + ancestor.id])) break;
        await remove(storage, partKeys(ancestor));
    }
}

async function sweepOrphans(storage) {
    const now = Date.now();
    if (typeof storage.getKeys !== "function" || typeof storage.removeItems !== "function" || now - lastSweep < 30000) return;
    lastSweep = now;
    try {
        const keys = await getKeys(storage);
        const manifestKeys = new Set(keys.filter(k => typeof k === "string" && k.startsWith(COMMIT)));
        const byRevision = new Map();
        for (const key of keys) {
            const id = PART_PATTERN.exec(key)?.[1];
            if (!id || manifestKeys.has(COMMIT + id)) continue;
            if (!byRevision.has(id)) byRevision.set(id, []);
            byRevision.get(id).push(key);
        }
        for (const id of seenOrphans.keys()) if (!byRevision.has(id)) seenOrphans.delete(id);
        const expired = [...byRevision.entries()].filter(([id]) => now - (seenOrphans.get(id) ?? now) >= ORPHAN_GRACE);
        for (const id of byRevision.keys()) if (!seenOrphans.has(id)) seenOrphans.set(id, now);
        if (expired.length) {
            const latest = new Set(await getKeys(storage));
            await remove(storage, expired.filter(([id]) => !latest.has(COMMIT + id)).flatMap(([, parts]) => parts));
        }
    } catch (_) {}
}

export async function readCloudSnapshot(storage) {
    let info = await current(storage);
    for (let attempt = 0; attempt < 3; attempt++) {
        if (!info.head) return { ...info.legacy, revision: info.revision };
        const keys = partKeys(info.head, info.head.v === 1 ? V1_PART : PART);
        const parts = await get(storage, keys);
        if (keys.every(key => typeof parts[key] === "string" && parts[key])) {
            const snapshot = JSON.parse(keys.map(key => parts[key]).join(""));
            if (!LEGACY.every(key => snapshot[key] != null)) throw new Error("Invalid cloud snapshot");
            return { ...Object.fromEntries(LEGACY.map(key => [key, JSON.stringify(snapshot[key])])),
                revision: info.revision };
        }
        const next = await current(storage);
        if (next.revision === info.revision) throw new Error("Incomplete cloud snapshot");
        info = next;
    }
    throw new Error("Cloud snapshot changed while reading");
}

export async function writeCloudSnapshot(storage, payload, maxBytes, expected = "empty") {
    if (typeof storage.getKeys !== "function") throw new Error("CloudStorage version cannot publish safely");
    const data = Object.fromEntries(LEGACY.map(key => [key, JSON.parse(payload[key])]));
    const parts = splitUtf8(JSON.stringify(data), maxBytes);
    if (parts.length > MAX_PARTS) throw new CloudSnapshotTooLarge();
    const old = await current(storage);
    if (old.revision !== expected) throw new CloudSnapshotConflict();
    const id = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2).padEnd(12, "0");
    const commit = { v: 2, id, count: parts.length, parent: old.head?.v === 2 ? old.head.id : null };
    const keys = partKeys(commit);
    let attemptedPublish = false;
    try {
        const writes = await Promise.allSettled(keys.map((key, n) => set(storage, key, parts[n])));
        if (writes.some(result => result.status !== "fulfilled")) throw new Error("Cloud snapshot not fully written");
        if ((await current(storage)).revision !== expected) throw new CloudSnapshotConflict();
        attemptedPublish = true;
        try { await set(storage, COMMIT + id, JSON.stringify(commit)); }
        catch (error) {
            // Verify a lost acknowledgement instead of deleting a published copy.
            if ((await current(storage)).revision !== "v2:" + id) throw error;
        }
        const latest = await current(storage);
        if (latest.revision !== "v2:" + id) throw new CloudSnapshotConflict();
        void pruneAncestors(storage, latest);
        return latest.revision;
    } finally {
        if (!attemptedPublish) void remove(storage, keys);
        void sweepOrphans(storage);
    }
}
