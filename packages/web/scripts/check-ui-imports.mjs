#!/usr/bin/env node
// Reports remaining direct Element Plus usage in page/component code.
//
// The migration goal is:
//   - pages/components import from `../ui`, not `element-plus`;
//   - pages/components render `ui` components, not raw `<el-*>` tags;
//   - `src/ui/patterns` contains no Element Plus usage at all.
//
// P1 deliberately stops short of migrating the remaining pages and embedded
// workbench panels; those are staged for P2. STAGED_ALLOWLIST records that
// debt honestly. Any file outside the allowlist fails the guard.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Files the plan permits to keep direct Element Plus usage until P2/P3. */
const STAGED_ALLOWLIST = new Set([
  "src/components/AppLayout.vue",
  "src/components/GradingPanel.vue",
  "src/components/InvalidationQueue.vue",
  "src/components/JudgmentDrilldown.vue",
  "src/components/QcPanel.vue",
  "src/components/QueryImportDialog.vue",
  "src/components/QuerySetWizardDialog.vue",
  "src/components/RoundCompare.vue",
  "src/components/RoundCreateWizard.vue",
  "src/components/RoundReport.vue",
  "src/components/RoutingReportCard.vue",
  "src/pages/ApiTokensPage.vue",
  "src/pages/ArbitrationPage.vue",
  "src/pages/ExamPage.vue",
  "src/pages/ForbiddenPage.vue",
  "src/pages/GoldenBankPage.vue",
  "src/pages/LandingPage.vue",
  "src/pages/LlmConfigsPage.vue",
  "src/pages/LoginPage.vue",
  "src/pages/MembersPage.vue",
  "src/pages/MyRecordsPage.vue",
  "src/pages/PerformancePage.vue",
  "src/pages/ProjectEmptyPage.vue",
  "src/pages/ProjectManagementPage.vue",
  "src/pages/QueriesPage.vue",
  "src/pages/QuerySetsPage.vue",
  "src/pages/RoundDetailPage.vue",
  "src/pages/RoundsPage.vue",
  "src/pages/SearchSourcesPage.vue",
  "src/pages/SetupPage.vue",
  "src/ui/patterns/DataTable.vue",
]);

const importPattern = /\bfrom\s+['"]element-plus['"]/;
const scriptPattern = /<script\b[^>]*>([\s\S]*?)<\/script>/g;
const rawElementPattern = /<\/?el-[a-z][\w-]*\b/;

function collectFiles(dir) {
  const entries = readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(full));
    } else if (
      entry.isFile() &&
      /\.(vue|ts|tsx|js|jsx)$/.test(entry.name) &&
      !/\.(test|spec)\./.test(entry.name)
    ) {
      files.push(full);
    }
  }
  return files;
}

function scriptSources(source, file) {
  if (!file.endsWith(".vue")) return [source];
  return [...source.matchAll(scriptPattern)].map((match) => match[1]);
}

function hasDirectImport(source, file) {
  return scriptSources(source, file).some((script) => importPattern.test(script));
}

function hasRawElementTag(source, file) {
  if (!file.endsWith(".vue")) return false;
  const markup = source
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, "");
  return rawElementPattern.test(markup);
}

function relativePath(file) {
  return relative(root, file).split("\\").join("/");
}

function analyze(dirs, predicate) {
  return dirs
    .flatMap((dir) => collectFiles(join(root, dir)))
    .filter((file) => {
      const source = readFileSync(file, "utf8");
      return predicate(source, file);
    })
    .map(relativePath)
    .sort();
}

const sections = [
  {
    title: "Direct element-plus imports in pages/components",
    files: analyze(["src/pages", "src/components"], hasDirectImport),
  },
  {
    title: "Raw <el-*> template tags in pages/components",
    files: [
      ...new Set(analyze(["src/pages", "src/components"], hasRawElementTag)),
    ].sort(),
  },
  {
    title: "Element Plus usage in src/ui/patterns",
    files: analyze(
      ["src/ui/patterns"],
      (source, file) => hasDirectImport(source, file) || hasRawElementTag(source, file),
    ),
  },
];

let unexpectedCount = 0;

for (const section of sections) {
  console.log(`\n${section.title}`);
  if (section.files.length === 0) {
    console.log("  none");
    continue;
  }
  const staged = section.files.filter((file) => STAGED_ALLOWLIST.has(file));
  const unexpected = section.files.filter((file) => !STAGED_ALLOWLIST.has(file));
  for (const file of staged) console.log(`  staged      ${file}`);
  for (const file of unexpected) console.log(`  unexpected  ${file}`);
  unexpectedCount += unexpected.length;
}

console.log(
  `\n${unexpectedCount === 0 ? "OK" : "FAIL"}: ${unexpectedCount} unexpected file(s).`,
);
process.exitCode = unexpectedCount > 0 ? 1 : 0;
