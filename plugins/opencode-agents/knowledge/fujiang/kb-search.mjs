#!/usr/bin/env node
// 富江知识库检索：按 端口40 / 产品30 / CVE20 / 关键词20 / 严重度5 权重给候选条目打分排序。
// 零依赖；数据源为本目录下各分类文件夹里的 md（排除 SKILL.md）。
// 可直接 CLI 运行，也可被测试 import 纯函数。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

const HELP = `富江知识库检索（kb-search）

用法:
  node kb-search.mjs [条件...] [选项]

条件:
  -p, --port <列表>       目标端口，逗号分隔，如 --port 80,443
  -P, --product <列表>    产品/服务关键词，逗号分隔，如 --product php,nginx
  --cve <列表>            CVE 编号，可带或不带 CVE-，如 --cve 2024-4577
  -k, --keyword <列表>    关键词，逗号分隔，如 --keyword 未授权,windows
  -s, --severity <级别>   critical / high / medium / low / info（命中 +5，单独使用即过滤）
  -c, --category <分类>   限定分类，如 web-cms
                         位置参数视为关键词

选项:
  -n, --limit <数量>      top 数量（默认 8）
  --json                  JSON 输出
  --list, --list-categories  列出分类、条目数与 SKILL.md 说明
  -h, --help              显示帮助

权重: 端口 40 / 产品 30 / CVE 20 / 关键词 20 / 严重度 5
命中后按输出里的 path 直接 Read 对应 md，正文才有指纹/PoC/利用步骤。
`;

const splitComma = (s) =>
  String(s)
    .split(/[,，;；]/)
    .map((x) => x.trim())
    .filter(Boolean);
const splitTokens = (s) =>
  String(s)
    .split(/[\s,，;；]+/)
    .map((x) => x.trim())
    .filter(Boolean);

export function normalizeCve(s) {
  const t = String(s).trim().toUpperCase().replace(/\s+/g, "");
  if (!t) return "";
  return /^\d{4}-\d+$/.test(t) ? `CVE-${t}` : t;
}

export function parseArguments(rawArgs) {
  const opt = {
    ports: [],
    products: [],
    cves: [],
    keywords: [],
    severity: null,
    category: null,
    limit: 8,
    json: false,
    list: false,
    help: false,
  };

  let positionalOnly = false;
  for (let i = 0; i < rawArgs.length; i++) {
    let a = rawArgs[i];
    if (positionalOnly || !a.startsWith("-") || a === "-") {
      opt.keywords.push(...splitComma(a));
      continue;
    }
    if (a === "--") {
      positionalOnly = true;
      continue;
    }
    let inline;
    const eq = a.indexOf("=");
    if (a.startsWith("--") && eq !== -1) {
      inline = a.slice(eq + 1);
      a = a.slice(0, eq);
    }
    const value = () => {
      if (inline !== undefined) return inline;
      const v = rawArgs[++i];
      if (v === undefined) throw new Error(`缺少参数值: ${a}`);
      return v;
    };
    switch (a) {
      case "-h":
      case "--help":
        opt.help = true;
        break;
      case "--json":
        opt.json = true;
        break;
      case "--list":
      case "--list-categories":
        opt.list = true;
        break;
      case "-p":
      case "--port":
      case "--ports":
        opt.ports.push(...splitTokens(value()).map((x) => Number.parseInt(x, 10)).filter(Number.isFinite));
        break;
      case "-P":
      case "--product":
      case "--products":
        opt.products.push(...splitComma(value()));
        break;
      case "--cve":
      case "--cves":
        opt.cves.push(...splitComma(value()).map(normalizeCve).filter(Boolean));
        break;
      case "-k":
      case "--keyword":
      case "--keywords":
        opt.keywords.push(...splitComma(value()));
        break;
      case "-s":
      case "--severity":
        opt.severity = value().toLowerCase();
        break;
      case "-c":
      case "--category":
        opt.category = value().toLowerCase();
        break;
      case "-n":
      case "--limit":
        opt.limit = Math.max(1, Number.parseInt(value(), 10) || 8);
        break;
      default:
        throw new Error(`未知参数: ${a}（--help 看用法）`);
    }
  }
  return opt;
}

function readMarkdown(file) {
  return fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
}

function parseFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const fm = {};
  for (const line of m[1].split(/\r?\n/)) {
    const mm = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (mm) fm[mm[1]] = mm[2].trim();
  }
  return fm;
}

function walkMd(dir) {
  const out = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (d.name.startsWith(".") || d.name === "node_modules") continue;
    const p = path.join(dir, d.name);
    if (d.isDirectory()) out.push(...walkMd(p));
    else if (d.isFile() && d.name.toLowerCase().endsWith(".md")) out.push(p);
  }
  return out;
}

export function loadEntries(rootDir = ROOT) {
  const entries = [];
  for (const file of walkMd(rootDir)) {
    if (path.basename(file).toLowerCase() === "skill.md") continue;
    const rel = path.relative(rootDir, file).split(path.sep).join("/");
    const category = rel.split("/")[0];
    const text = readMarkdown(file);
    const fm = parseFrontmatter(text);
    const title = (fm.title || text.match(/^#\s+(.+)$/m)?.[1] || path.basename(file, ".md")).trim();
    entries.push({
      file: rel,
      category,
      title,
      cve: (fm.cve || "").trim(),
      severity: (fm.severity || "").toLowerCase().trim(),
      cvss: Number.parseFloat(fm.cvss || "") || 0,
      product: (fm.product || "").trim(),
      versions: (fm.versions || "").trim(),
      ports: [...new Set((fm.ports || "").match(/\d+/g)?.map(Number) || [])],
      keywords: splitComma(fm.keywords || ""),
      entry: (fm.entry || "").trim(),
    });
  }
  return entries;
}

export function listCategories(entries, rootDir = ROOT) {
  const cats = [];
  for (const d of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (!d.isDirectory() || d.name.startsWith(".")) continue;
    const skill = path.join(rootDir, d.name, "SKILL.md");
    let desc = "";
    if (fs.existsSync(skill)) desc = parseFrontmatter(readMarkdown(skill)).description || "";
    cats.push({
      category: d.name,
      entries: entries.filter((e) => e.category === d.name).length,
      skill: fs.existsSync(skill) ? `${d.name}/SKILL.md` : null,
      description: desc,
    });
  }
  return cats.sort((a, b) => a.category.localeCompare(b.category));
}

export function scoreEntry(e, q) {
  let score = 0;
  const hits = {};

  if (q.ports?.length) {
    const m = e.ports.filter((p) => q.ports.includes(p));
    if (m.length) {
      score += 40;
      hits.port = m;
    }
  }
  if (q.products?.length) {
    const hay = `${e.product} ${e.title} ${e.versions}`.toLowerCase();
    const m = q.products.filter((t) => hay.includes(t.toLowerCase()));
    if (m.length) {
      score += 30;
      hits.product = m;
    }
  }
  if (q.cves?.length) {
    const hay = `${e.cve} ${e.title} ${e.file}`.toUpperCase().replace(/\s+/g, "");
    const m = q.cves.filter((c) => hay.includes(c.replace(/\s+/g, "")));
    if (m.length) {
      score += 20;
      hits.cve = m;
    }
  }
  if (q.keywords?.length) {
    const hay = `${e.keywords.join(" ")} ${e.title} ${e.entry} ${e.product} ${e.versions}`.toLowerCase();
    const m = q.keywords.filter((k) => hay.includes(k.toLowerCase()));
    if (m.length) {
      score += 20;
      hits.keyword = m;
    }
  }
  if (q.severity && e.severity === q.severity) {
    score += 5;
    hits.severity = [e.severity];
  }

  return { score, hits };
}

export function rankEntries(entries, q) {
  return entries
    .map((e) => ({ e, ...scoreEntry(e, q) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || b.e.cvss - a.e.cvss || a.e.title.localeCompare(b.e.title, "zh"));
}

function hasQuery(opt) {
  return (
    opt.ports.length > 0 ||
    opt.products.length > 0 ||
    opt.cves.length > 0 ||
    opt.keywords.length > 0 ||
    opt.severity !== null
  );
}

function describeQuery(opt) {
  const parts = [];
  if (opt.ports.length) parts.push(`port=[${opt.ports.join(",")}]`);
  if (opt.products.length) parts.push(`product=[${opt.products.join(",")}]`);
  if (opt.cves.length) parts.push(`cve=[${opt.cves.join(",")}]`);
  if (opt.keywords.length) parts.push(`keyword=[${opt.keywords.join(",")}]`);
  if (opt.severity) parts.push(`severity=${opt.severity}`);
  if (opt.category) parts.push(`category=${opt.category}`);
  return parts.join(" ");
}

function main(argv = process.argv.slice(2)) {
  let opt;
  try {
    opt = parseArguments(argv);
  } catch (error) {
    console.error(`kb-search: ${error.message}`);
    process.exit(1);
  }

  if (opt.help) {
    console.log(HELP);
    return;
  }

  const allEntries = loadEntries(ROOT);

  if (opt.list) {
    const cats = listCategories(allEntries);
    if (opt.json) {
      console.log(JSON.stringify({ root: ROOT, totalEntries: allEntries.length, categories: cats }, null, 2));
    } else {
      console.log(`富江知识库: ${ROOT}`);
      for (const c of cats) {
        console.log(`\n[${c.category}] ${c.entries} 条${c.skill ? ` — ${c.skill}` : ""}`);
        if (c.description) console.log(`  ${c.description}`);
      }
      console.log(`\n合计 ${allEntries.length} 条（不含各分类 SKILL.md）。`);
    }
    return;
  }

  if (!hasQuery(opt)) {
    console.log(HELP);
    console.log("提示: 先跑 --list 看分类，或给出 --port / --product / --cve / --keyword / --severity。");
    return;
  }

  const entries = opt.category ? allEntries.filter((e) => e.category === opt.category) : allEntries;
  const ranked = rankEntries(entries, opt);
  const top = ranked.slice(0, opt.limit);

  if (opt.json) {
    console.log(
      JSON.stringify(
        {
          root: ROOT,
          query: {
            ports: opt.ports,
            products: opt.products,
            cves: opt.cves,
            keywords: opt.keywords,
            severity: opt.severity,
            category: opt.category,
          },
          scanned: entries.length,
          matched: ranked.length,
          results: top.map((r) => ({
            score: r.score,
            path: r.e.file,
            category: r.e.category,
            title: r.e.title,
            cve: r.e.cve,
            severity: r.e.severity,
            cvss: r.e.cvss,
            product: r.e.product,
            versions: r.e.versions,
            ports: r.e.ports,
            hits: r.hits,
          })),
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(`富江知识库 · 扫描 ${entries.length} 条 | ${describeQuery(opt)}`);

  if (!top.length) {
    console.log("没有命中。放宽条件，或 --list 看分类；分类可指定 --category。");
    return;
  }

  for (let i = 0; i < top.length; i++) {
    const { e, score, hits } = top[i];
    const sev = `${e.severity || "?"}${e.cvss ? " " + e.cvss.toFixed(1) : ""}`;
    console.log(`\n${i + 1}. [${sev}] ${e.title}`);
    if (e.cve && !e.cve.startsWith("无")) console.log(`   cve: ${e.cve}`);
    if (e.product) console.log(`   产品: ${e.product}${e.versions ? ` | 版本: ${e.versions}` : ""}`);
    const reason = [
      hits.port ? `port ${hits.port.join(",")} +40` : null,
      hits.product ? `product ${hits.product.join(",")} +30` : null,
      hits.cve ? `cve ${hits.cve.join(",")} +20` : null,
      hits.keyword ? `keyword ${hits.keyword.join(",")} +20` : null,
      hits.severity ? `severity ${hits.severity.join(",")} +5` : null,
    ]
      .filter(Boolean)
      .join(" · ");
    console.log(`   score ${score} = ${reason}`);
    console.log(`   path: ${e.file}`);
  }

  if (ranked.length > top.length) {
    console.log(`\n…还有 ${ranked.length - top.length} 条未显示（--limit 调大，或加条件缩小）。`);
  }
  console.log("\n下一步: Read 命中条目的 path 取正文（指纹 / 前置条件 / PoC / 利用步骤）。");
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    const invoked = fs.realpathSync(process.argv[1]);
    const self = fs.realpathSync(fileURLToPath(import.meta.url));
    return process.platform === "win32" ? invoked.toLowerCase() === self.toLowerCase() : invoked === self;
  } catch {
    return false;
  }
}

if (isDirectRun()) main();
