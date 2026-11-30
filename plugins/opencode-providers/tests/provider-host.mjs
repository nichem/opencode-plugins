import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { Schema } from "effect";
import { Model } from "@opencode/schema/model";
import { Provider } from "@opencode/schema/provider";

export function providerState(records = [], cache = new Map()) {
    const transforms = new Set();
    const provider = {
        async transform(fn) {
            transforms.add(fn);
            await provider.reload();
            return { async dispose() { transforms.delete(fn); await provider.reload(); } };
        },
        async reload() {
            const next = [];
            for (const fn of transforms) fn({ add(record) {
                Schema.decodeUnknownSync(Provider.Info)(record.info);
                for (const model of record.models) Schema.decodeUnknownSync(Model.Info)(model);
                next.push(record);
            } });
            records.splice(0, records.length, ...next);
        },
    };
    const storage = {
        async get(key) { return structuredClone(cache.get(key)); },
        async set(key, value) { cache.set(key, structuredClone(value)); },
    };
    return { provider, storage };
}

export async function waitFor(predicate) {
    for (let i = 0; i < 200; i++) {
        if (predicate()) return;
        await delay(5);
    }
    assert.ok(predicate(), "Background discovery did not reach the expected state");
}
