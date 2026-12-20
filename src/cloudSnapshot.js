// Telegram CloudStorage has a per-key limit and no multi-key transaction.
const HEAD = "nx_snapshot_v1";
const PART_PREFIX = "nx_part_";
const LEGACY = ["nx_p", "nx_w", "nx_m"];
const MAX_PARTS = 64;
const REQUEST_TIMEOUT = 8000;
const ORPHAN_GRACE = 60000;
const partPattern = /^nx_part_([a-z0-9]+-[a-z0-9]+)_\d+$/;
const REVISION = /^[a-z0-9]{1,16}-[a-z0-9]{1,16}$/;
const orphanSeen = new Map();
let lastSweep = 0;

export class CloudSnapshotTooLarge extends Error {}
const partKeys = ({ id, count }) => Array.from({ length: count }, (_, n) => PART_PREFIX + id + "_" + n);

function request(send) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("CloudStorage timeout")), REQUEST_TIMEOUT);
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

async function set(storage, key, value) {
    if (await request(done => storage.setItem(key, value, done)) !== true) {
        throw new Error("CloudStorage write not confirmed");
    }
}

function readManifest(value) {
    if (!value) return null;
    const manifest = JSON.parse(value);
    if (manifest?.v !== 1 || typeof manifest.id !== "string" || !REVISION.test(manifest.id)
        || !Number.isInteger(manifest.count) || manifest.count < 1 || manifest.count > MAX_PARTS) {
        throw new Error("Invalid cloud snapshot manifest");
    }
    return manifest;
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
    if (keys.length && typeof storage.removeItems === "function") {
        try { await request(done => storage.removeItems(keys, done)); } catch (_) {}
    }
}

// Failed/overlapping writers may leave unused parts. Only sweep a revision on
// repeated observation, so a live write or a reader fetching parts can finish.
async function sweepOrphans(storage) {
    const now = Date.now();
    if (typeof storage.getKeys !== "function" || typeof storage.removeItems !== "function"
        || now - lastSweep < 30000) return;
    lastSweep = now;
    try {
        const keys = await request(done => storage.getKeys(done));
        const head = readManifest((await get(storage, [HEAD]))[HEAD]);
        const byRevision = new Map();
        for (const key of Array.isArray(keys) ? keys : []) {
            const id = partPattern.exec(key)?.[1];
            if (!id || id === head?.id) continue;
            if (!byRevision.has(id)) byRevision.set(id, []);
            byRevision.get(id).push(key);
        }
        for (const id of orphanSeen.keys()) if (!byRevision.has(id)) orphanSeen.delete(id);
        const expired = [];
        for (const [id, revisionKeys] of byRevision) {
            if (!orphanSeen.has(id)) orphanSeen.set(id, now);
            else if (now - orphanSeen.get(id) >= ORPHAN_GRACE) expired.push(...revisionKeys);
        }
        if (expired.length) {
            const latest = readManifest((await get(storage, [HEAD]))[HEAD]);
            await remove(storage, expired.filter(key => partPattern.exec(key)?.[1] !== latest?.id));
        }
    } catch (_) {
        // Housekeeping must not invalidate a confirmed backup.
    }
}

export async function readCloudSnapshot(storage) {
    let data = await get(storage, [HEAD, ...LEGACY]);
    for (let attempt = 0; attempt < 3; attempt++) {
        const manifest = readManifest(data[HEAD]);
        if (!manifest) return data;
        const keys = partKeys(manifest);
        const parts = await get(storage, keys);
        if (keys.every(key => typeof parts[key] === "string" && parts[key].length > 0)) {
            const snapshot = JSON.parse(keys.map(key => parts[key]).join(""));
            if (!LEGACY.every(key => snapshot[key] != null)) throw new Error("Invalid cloud snapshot");
            return Object.fromEntries(LEGACY.map(key => [key, JSON.stringify(snapshot[key])]));
        }
        // A newer snapshot might have replaced these parts while we were reading.
        const next = await get(storage, [HEAD, ...LEGACY]);
        if (next[HEAD] === data[HEAD]) throw new Error("Incomplete cloud snapshot");
        data = next;
    }
    throw new Error("Cloud snapshot changed while reading");
}

export async function writeCloudSnapshot(storage, payload, maxBytes) {
    const snapshot = Object.fromEntries(LEGACY.map(key => [key, JSON.parse(payload[key])]));
    const parts = splitUtf8(JSON.stringify(snapshot), maxBytes);
    if (parts.length > MAX_PARTS) throw new CloudSnapshotTooLarge();
    const old = readManifest((await get(storage, [HEAD]))[HEAD]);
    const id = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2).padEnd(12, "0");
    const manifest = { v: 1, id, count: parts.length };
    const keys = partKeys(manifest);
    const writes = await Promise.allSettled(keys.map((key, n) => set(storage, key, parts[n])));
    if (writes.some(result => result.status !== "fulfilled")) {
        void remove(storage, keys);
        throw new Error("Cloud snapshot not fully written");
    }
    // Do not delete our parts if this callback fails: Telegram may have stored
    // the manifest but not delivered its acknowledgement.
    try {
        await set(storage, HEAD, JSON.stringify(manifest));
        if (old) void remove(storage, partKeys(old));
    } finally {
        void sweepOrphans(storage);
    }
}
