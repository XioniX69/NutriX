import { CloudSync, accountKey } from "./storage.js";

export async function eraseTestClientData(cloud) {
    // Drain the active push before removing keys and stop scheduled pushes in this tab.
    CloudSync.isSupported = () => false;
    CloudSync._pushAgain = false;
    await CloudSync._pushInFlight;
    const call = (method, ...params) => new Promise((resolve, reject) => {
        cloud[method](...params, (error, result) => error ? reject(new Error(String(error))) : resolve(result));
    });
    const accountCloudKeys = async () => {
        const keys = await call("getKeys");
        if (!Array.isArray(keys)) throw new Error("CloudStorage keys unavailable");
        return keys.filter(key => /^(nx_p|nx_w|nx_m|nx_snapshot_v1|nx_part_.+|nx_commit_v2_.+)$/.test(key));
    };
    const keys = await accountCloudKeys();
    if (keys.length && await call("removeItems", keys) !== true) throw new Error("CloudStorage removal failed");
    if ((await accountCloudKeys()).length) throw new Error("CloudStorage data remains");

    const suffix = accountKey("");
    if (!/^:tg:\d+$/.test(suffix)) throw new Error("Account storage unavailable");
    const accountLocalKeys = () => Object.keys(localStorage).filter(key => key.startsWith("nutrix_") && key.endsWith(suffix));
    accountLocalKeys().forEach(key => localStorage.removeItem(key));
    if (accountLocalKeys().length) throw new Error("Local account data remains");
}
