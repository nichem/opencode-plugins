import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadEntries, listCategories, normalizeCve, parseArguments, rankEntries, scoreEntry } from "../knowledge/fujiang/kb-search.mjs";

const alphaSource = `---
title: Synthetic Alpha RCE
cve: CVE-2030-1111
severity: critical
cvss: 9.8
product: Fixture PHP
versions: 8.x
ports: 80, 443
keywords: php, windows, fixture
---

Synthetic body.
`;

const betaSource = `---
title: Synthetic Beta Logic Abuse
cve: 无（业务逻辑）
severity: high
cvss: 8.1
product: Fixture Board
versions: any
ports: 80
keywords: business logic, fixture
---

Synthetic body.
`;

const emptyQuery = { ports: [], products: [], cves: [], keywords: [], severity: null };

test("knowledge entries parse synthetic fixtures and skip SKILL.md", async () => {
    const dir = await mkdtemp(join(tmpdir(), "opencode-kb-fixture-"));
    try {
        await mkdir(join(dir, "web-cms"));
        await mkdir(join(dir, "gray-market"));
        await writeFile(join(dir, "web-cms", "alpha.md"), alphaSource);
        await writeFile(join(dir, "gray-market", "beta.md"), betaSource);
        await writeFile(join(dir, "web-cms", "SKILL.md"), "---\nname: kb-fixture\ndescription: Synthetic index\n---\n# Index\n");
        await writeFile(join(dir, "NOTICE.txt"), "not an entry");

        const entries = loadEntries(dir);
        assert.equal(entries.length, 2);
        const alpha = entries.find((entry) => entry.file === "web-cms/alpha.md");
        assert.equal(alpha.title, "Synthetic Alpha RCE");
        assert.equal(alpha.severity, "critical");
        assert.deepEqual(alpha.ports, [80, 443]);
        assert.deepEqual(alpha.keywords, ["php", "windows", "fixture"]);

        const cats = listCategories(entries, dir);
        assert.deepEqual(cats.map((cat) => [cat.category, cat.entries, cat.skill]), [
            ["gray-market", 1, null],
            ["web-cms", 1, "web-cms/SKILL.md"],
        ]);
        assert.equal(cats.find((cat) => cat.category === "web-cms").description, "Synthetic index");
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("BOM-prefixed fixtures keep frontmatter fields", async () => {
    const dir = await mkdtemp(join(tmpdir(), "opencode-kb-bom-"));
    try {
        await mkdir(join(dir, "fixtures"));
        await writeFile(join(dir, "fixtures", "bom.md"), "\uFEFF" + alphaSource);
        await writeFile(join(dir, "fixtures", "SKILL.md"), "\uFEFF---\nname: kb-bom\ndescription: Synthetic BOM index\n---\n# Index\n");
        const entries = loadEntries(dir);
        assert.equal(entries.length, 1);
        assert.equal(entries[0].title, "Synthetic Alpha RCE");
        assert.equal(entries[0].cve, "CVE-2030-1111");
        assert.equal(entries[0].severity, "critical");
        assert.deepEqual(entries[0].ports, [80, 443]);
        const cats = listCategories(entries, dir);
        assert.equal(cats[0].description, "Synthetic BOM index");
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("scoring follows port 40 / product 30 / cve 20 / keyword 20 / severity 5", () => {
    const entry = {
        file: "web-cms/alpha.md",
        category: "web-cms",
        title: "Synthetic Alpha RCE",
        cve: "CVE-2030-1111",
        severity: "critical",
        cvss: 9.8,
        product: "Fixture PHP",
        versions: "8.x",
        ports: [80, 443],
        keywords: ["php", "windows", "fixture"],
        entry: "",
    };

    assert.deepEqual(scoreEntry(entry, { ...emptyQuery, ports: [80] }), { score: 40, hits: { port: [80] } });
    assert.deepEqual(scoreEntry(entry, { ...emptyQuery, products: ["php"] }), { score: 30, hits: { product: ["php"] } });
    assert.deepEqual(scoreEntry(entry, { ...emptyQuery, cves: [normalizeCve("2030-1111")] }), {
        score: 20,
        hits: { cve: ["CVE-2030-1111"] },
    });
    assert.deepEqual(scoreEntry(entry, { ...emptyQuery, keywords: ["windows"] }), {
        score: 20,
        hits: { keyword: ["windows"] },
    });
    assert.deepEqual(scoreEntry(entry, { ...emptyQuery, severity: "critical" }), {
        score: 5,
        hits: { severity: ["critical"] },
    });
    assert.deepEqual(scoreEntry(entry, { ...emptyQuery, ports: [9999] }), { score: 0, hits: {} });

    const full = scoreEntry(entry, {
        ports: [443],
        products: ["php"],
        cves: [normalizeCve("cve-2030-1111")],
        keywords: ["windows"],
        severity: "critical",
    });
    assert.equal(full.score, 115);
    assert.deepEqual(full.hits, {
        port: [443],
        product: ["php"],
        cve: ["CVE-2030-1111"],
        keyword: ["windows"],
        severity: ["critical"],
    });
});

test("ranking orders by score, then cvss, and drops non-matching entries", async () => {
    const dir = await mkdtemp(join(tmpdir(), "opencode-kb-rank-"));
    try {
        await mkdir(join(dir, "fixtures"));
        await writeFile(join(dir, "fixtures", "alpha.md"), alphaSource);
        await writeFile(join(dir, "fixtures", "beta.md"), betaSource);
        const entries = loadEntries(dir);

        const ranked = rankEntries(entries, { ...emptyQuery, ports: [80], products: ["php"], keywords: ["windows"] });
        assert.deepEqual(ranked.map((item) => [item.e.file, item.score]), [
            ["fixtures/alpha.md", 90],
            ["fixtures/beta.md", 40],
        ]);

        const keywordOnly = rankEntries(entries, { ...emptyQuery, keywords: ["business logic"] });
        assert.deepEqual(keywordOnly.map((item) => item.e.file), ["fixtures/beta.md"]);
        assert.deepEqual(rankEntries(entries, { ...emptyQuery, ports: [1] }), []);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("CLI argument parsing normalizes CVE ids and flags", () => {
    const opt = parseArguments([
        "--port=80,443",
        "--product",
        "php",
        "--cve",
        "2030-1111",
        "--keyword",
        "windows",
        "--severity",
        "CRITICAL",
        "--category",
        "Web-CMS",
        "--limit",
        "3",
        "--json",
        "positional",
    ]);
    assert.deepEqual(opt.ports, [80, 443]);
    assert.deepEqual(opt.products, ["php"]);
    assert.deepEqual(opt.cves, ["CVE-2030-1111"]);
    assert.deepEqual(opt.keywords, ["windows", "positional"]);
    assert.equal(opt.severity, "critical");
    assert.equal(opt.category, "web-cms");
    assert.equal(opt.limit, 3);
    assert.equal(opt.json, true);
    assert.equal(opt.help, false);
});
