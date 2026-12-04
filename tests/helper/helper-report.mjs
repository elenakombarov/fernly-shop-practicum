#!/usr/bin/env node
/**
 * Compare helper scenario results across tier-a, tier-b, and tier-c.
 * Node 20+, no npm dependencies.
 *
 * Reads every JSON file under helper-results/<tier>/ and writes
 * helper-results/report.md: one row per scenario, example, and Then.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const RESULTS_DIR = path.join(ROOT, 'helper-results');
const REPORT_PATH = path.join(RESULTS_DIR, 'report.md');

const TIERS = [
  { id: 'tier-a', column: 'A' },
  { id: 'tier-b', column: 'B' },
  { id: 'tier-c', column: 'C' },
];

/** Feature doc: the same message is right at least 9 times out of 10. */
const TIER_B_PASS_RATIO = 0.9;

const THEN_LIST_KEYS = new Set(['thens', 'then', 'steps', 'assertions', 'checks', 'expectations']);
const TRIAL_KEYS = new Set(['trials', 'runs', 'attempts', 'results']);

function normKey(key) {
  return String(key).toLowerCase().replace(/[\s_-]/g, '');
}

function fieldMap(node) {
  const map = new Map();
  for (const [key, value] of Object.entries(node)) map.set(normKey(key), { key, value });
  return map;
}

function field(map, names) {
  for (const name of names) {
    const hit = map.get(name);
    if (hit) return hit.value;
  }
  return undefined;
}

function cleanString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function numberOrNull(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

function formatExample(value) {
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  const text = cleanString(value);
  if (text) return text;
  if (Array.isArray(value) && value.every((item) => ['string', 'number', 'boolean'].includes(typeof item))) {
    return value.map(String).join(' | ');
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const entries = Object.entries(value);
    if (!entries.length) return '';
    if (!entries.every(([, item]) => item == null || ['string', 'number', 'boolean'].includes(typeof item))) {
      return '';
    }
    return entries.map(([key, item]) => `${key}=${item}`).join(', ');
  }
  return '';
}

function scenarioOf(node, parentKey) {
  const map = fieldMap(node);
  const named = cleanString(field(map, ['scenario', 'scenarioname', 'scenariotitle']));
  if (named) return named;
  const name = cleanString(field(map, ['name', 'title']));
  const keyword = cleanString(field(map, ['keyword']));
  const type = cleanString(field(map, ['type'])).toLowerCase();
  const underScenarios = parentKey === 'scenarios' || parentKey === 'elements';
  if (name && (type === 'scenario' || /^scenario\b/i.test(keyword) || underScenarios)) return name;
  return '';
}

function exampleOf(node, parentKey) {
  const map = fieldMap(node);
  const named = formatExample(field(map, ['example', 'examplename', 'exampletitle', 'row']));
  if (named) return named;
  const underExamples = parentKey === 'examples' || parentKey === 'rows';
  if (!underExamples) return '';
  const fromValues = formatExample(field(map, ['values', 'fields', 'data', 'cells']));
  if (fromValues) return fromValues;
  return cleanString(field(map, ['name', 'title']));
}

function keywordOf(node) {
  return cleanString(field(fieldMap(node), ['keyword', 'kind']));
}

function thenOf(node, parentKey) {
  const keyword = keywordOf(node);
  if (keyword && /^(given|when|and|but)\b/i.test(keyword)) return '';
  const map = fieldMap(node);
  const explicit = cleanString(field(map, ['then', 'thentext', 'expectation']));
  if (explicit && !Array.isArray(field(map, ['then', 'thentext', 'expectation']))) return explicit;
  const step = cleanString(field(map, ['text', 'name', 'step', 'title', 'description']));
  if (step && /^then\b/i.test(step)) return step.replace(/^then\b\s*/i, '').trim();
  if (keyword && /^then\b/i.test(keyword) && step) return step;
  if (THEN_LIST_KEYS.has(normKey(parentKey ?? '')) && step) return step;
  return '';
}

function verdictFrom(value) {
  if (typeof value === 'boolean') return value ? 'pass' : 'fail';
  if (typeof value === 'number') return null;
  const text = cleanString(value).toLowerCase();
  if (text) {
    if (['pass', 'passed', 'ok', 'success', 'succeeded'].includes(text)) return 'pass';
    if (['fail', 'failed', 'error', 'failure', 'broken'].includes(text)) return 'fail';
    if (['skip', 'skipped', 'pending', 'undefined', 'ambiguous'].includes(text)) return 'skip';
    return null;
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const map = fieldMap(value);
    if (['status', 'verdict', 'outcome', 'result'].some((key) => map.has(key))) {
      return verdictFrom(field(map, ['status', 'verdict', 'outcome', 'result']));
    }
    const passed = field(map, ['passed', 'pass', 'ok']);
    if (typeof passed === 'boolean') return passed ? 'pass' : 'fail';
  }
  return null;
}

function evidenceText(value) {
  if (value == null || value === false || value === true) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(evidenceText).filter(Boolean).join('\n');
  if (typeof value === 'object') {
    const map = fieldMap(value);
    const nested = evidenceText(field(map, ['errormessage', 'message', 'evidence', 'reason', 'details']));
    if (nested) return nested;
    return JSON.stringify(value, null, 2);
  }
  return '';
}

function evidenceFrom(node) {
  const map = fieldMap(node);
  for (const name of ['evidence', 'errormessage', 'error', 'message', 'details', 'reason', 'actual']) {
    const text = evidenceText(map.get(name)?.value);
    if (text) return text;
  }
  const result = field(map, ['result']);
  if (result && typeof result === 'object') return evidenceFrom(result);
  return '';
}

function rateFromFields(map) {
  const explicit = field(map, ['passrate', 'rate']);
  if (typeof explicit === 'number' && Number.isFinite(explicit)) {
    if (explicit >= 0 && explicit <= 1) return { text: `${Math.round(explicit * 1000) / 10}%`, ratio: explicit };
    if (explicit >= 0 && explicit <= 100) return { text: `${explicit}%`, ratio: explicit / 100 };
  }
  const text = cleanString(explicit);
  if (text) {
    const fraction = /^(\d+)\s*\/\s*(\d+)$/.exec(text);
    if (fraction) {
      const passed = Number(fraction[1]);
      const total = Number(fraction[2]);
      return { text: `${passed}/${total}`, ratio: total ? passed / total : 0, passed, total };
    }
    const percent = /^(\d+(?:\.\d+)?)\s*%$/.exec(text);
    if (percent) {
      const ratio = Number(percent[1]) / 100;
      return { text: `${percent[1]}%`, ratio };
    }
  }
  if (explicit && typeof explicit === 'object' && !Array.isArray(explicit)) {
    const nested = fieldMap(explicit);
    const passed = numberOrNull(field(nested, ['passed', 'passes', 'passcount']));
    const total = numberOrNull(field(nested, ['total', 'runs', 'attempts', 'n']));
    if (passed != null && total != null) {
      return { text: `${passed}/${total}`, ratio: total ? passed / total : 0, passed, total };
    }
  }
  const passed = numberOrNull(field(map, ['passed', 'passes', 'passcount']));
  const runs = field(map, ['runs']);
  const total = numberOrNull(field(map, ['total', 'attempts', 'n'])) ?? (typeof runs === 'number' ? runs : null);
  if (passed != null && total != null) {
    return { text: `${passed}/${total}`, ratio: total ? passed / total : 0, passed, total };
  }
  return null;
}

function looksLikeTrial(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
  if (thenOf(item, '')) return false;
  const map = fieldMap(item);
  return verdictFrom(field(map, ['status', 'verdict', 'outcome', 'result', 'pass', 'passed', 'ok'])) != null;
}

function trialArrayKey(node) {
  for (const [key, value] of Object.entries(node)) {
    if (!TRIAL_KEYS.has(normKey(key))) continue;
    if (!Array.isArray(value) || value.length === 0) continue;
    if (value.every(looksLikeTrial)) return key;
  }
  return '';
}

function summarizeTrials(trials, tier) {
  let passed = 0;
  let total = 0;
  const evidence = [];
  for (const trial of trials) {
    const map = fieldMap(trial);
    const verdict = verdictFrom(field(map, ['status', 'verdict', 'outcome', 'result', 'pass', 'passed', 'ok']));
    if (verdict === 'pass') {
      passed += 1;
      total += 1;
    } else if (verdict === 'fail') {
      total += 1;
      const text = evidenceFrom(trial);
      if (text) evidence.push(text);
    }
  }
  if (!total) return null;
  return {
    passed,
    total,
    text: `${passed}/${total}`,
    ratio: passed / total,
    verdict: verdictFromCounts(passed, total, tier),
    evidence,
  };
}

function verdictFromCounts(passed, total, tier) {
  if (!total) return null;
  if (tier === 'tier-b') return passed / total >= TIER_B_PASS_RATIO ? 'pass' : 'fail';
  return passed === total ? 'pass' : 'fail';
}

function buildCheck(node, thenText, ctx, tier, trialKey) {
  const map = fieldMap(node);
  let verdict = verdictFrom(field(map, ['status', 'verdict', 'outcome', 'result', 'pass', 'passed', 'ok']));
  const trials = trialKey ? summarizeTrials(node[trialKey], tier) : null;
  const rate = trials
    ? { text: trials.text, ratio: trials.ratio, passed: trials.passed, total: trials.total }
    : rateFromFields(map);
  if (!verdict || verdict === 'skip') {
    if (trials) verdict = trials.verdict;
    else if (rate?.passed != null && rate?.total != null) verdict = verdictFromCounts(rate.passed, rate.total, tier);
    else if (rate?.ratio != null) {
      verdict = tier === 'tier-b'
        ? (rate.ratio >= TIER_B_PASS_RATIO ? 'pass' : 'fail')
        : (rate.ratio === 1 ? 'pass' : 'fail');
    }
  }
  if (!verdict || verdict === 'skip') return null;
  const evidence = [];
  if (verdict === 'fail') {
    const own = evidenceFrom(node);
    if (own) evidence.push(own);
    if (trials) evidence.push(...trials.evidence);
  }
  return {
    tier,
    scenario: ctx.scenario ?? '',
    example: ctx.example ?? '',
    then: thenText,
    verdict,
    rateText: tier === 'tier-b' ? rate?.text ?? '' : '',
    evidence,
  };
}

function walk(node, ctx, parentKey, tier, out) {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, ctx, parentKey, tier, out);
    return;
  }
  if (!node || typeof node !== 'object') return;

  const next = {
    scenario: scenarioOf(node, parentKey) || ctx.scenario || '',
    example: exampleOf(node, parentKey) || ctx.example || '',
  };
  const thenText = thenOf(node, parentKey);
  const trialKey = trialArrayKey(node);
  if (thenText) {
    const check = buildCheck(node, thenText, next, tier, trialKey);
    if (check) out.push(check);
  }

  for (const [key, value] of Object.entries(node)) {
    if (thenText && trialKey && key === trialKey) continue;
    if (value && typeof value === 'object') walk(value, next, key, tier, out);
  }
}

function jsonFiles(dir) {
  if (!existsSync(dir)) return [];
  const found = [];
  const visit = (current) => {
    for (const name of readdirSync(current)) {
      const full = path.join(current, name);
      const stat = statSync(full);
      if (stat.isDirectory()) visit(full);
      else if (name.toLowerCase().endsWith('.json')) found.push(full);
    }
  };
  visit(dir);
  return found.sort((a, b) => a.localeCompare(b));
}

function parseJsonFile(file) {
  const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(raw);
}

function loadTier(resultsDir, tier) {
  const dir = path.join(resultsDir, tier);
  const files = jsonFiles(dir);
  const checks = [];
  const errors = [];
  for (const file of files) {
    try {
      walk(parseJsonFile(file), { scenario: '', example: '' }, '', tier, checks);
    } catch (error) {
      errors.push(`${path.relative(resultsDir, file)}: ${error.message}`);
    }
  }
  return { files: files.length, checks, errors };
}

function dedupe(items) {
  return [...new Set(items.filter(Boolean))];
}

function fraction(rateText) {
  return /^(\d+)\s*\/\s*(\d+)$/.exec(rateText ?? '');
}

function mergeChecks(checks, tier) {
  if (!checks.length) return null;
  const failing = checks.filter((check) => check.verdict === 'fail');
  if (tier !== 'tier-b') {
    return {
      verdict: failing.length ? 'fail' : 'pass',
      rateText: '',
      evidence: dedupe(failing.flatMap((check) => check.evidence)),
    };
  }

  const summaries = checks.filter((check) => check.rateText);
  const singles = checks.filter((check) => !check.rateText);
  if (summaries.length === 1 && !singles.length) {
    const only = summaries[0];
    return {
      verdict: only.verdict,
      rateText: only.rateText,
      evidence: only.verdict === 'fail' ? dedupe(only.evidence) : [],
    };
  }
  let passed = 0;
  let total = 0;
  let counted = false;
  if (summaries.length && !singles.length && summaries.every((check) => fraction(check.rateText))) {
    for (const check of summaries) {
      const match = fraction(check.rateText);
      passed += Number(match[1]);
      total += Number(match[2]);
    }
    counted = true;
  } else if (singles.length && !summaries.length && singles.length > 1) {
    passed = singles.filter((check) => check.verdict === 'pass').length;
    total = singles.length;
    counted = true;
  }

  const verdict = counted
    ? (passed / total >= TIER_B_PASS_RATIO ? 'pass' : 'fail')
    : (failing.length ? 'fail' : 'pass');
  const rateText = counted
    ? `${passed}/${total}`
    : dedupe(summaries.map((check) => check.rateText)).join(', ');
  return {
    verdict,
    rateText,
    evidence: verdict === 'fail' ? dedupe(failing.flatMap((check) => check.evidence)) : [],
  };
}

function rowKey(check) {
  return [check.scenario, check.example, check.then].join('\0');
}

export function buildReport(resultsDir) {
  const loaded = TIERS.map((tier) => ({ ...tier, ...loadTier(resultsDir, tier.id) }));
  const grouped = new Map();
  for (const tier of loaded) {
    for (const check of tier.checks) {
      const key = rowKey(check);
      if (!grouped.has(key)) {
        grouped.set(key, {
          scenario: check.scenario,
          example: check.example,
          then: check.then,
          byTier: {},
        });
      }
      const row = grouped.get(key);
      if (!row.byTier[tier.id]) row.byTier[tier.id] = [];
      row.byTier[tier.id].push(check);
    }
  }

  const rows = [...grouped.values()]
    .map((row) => {
      const cells = {};
      for (const tier of TIERS) cells[tier.id] = mergeChecks(row.byTier[tier.id] ?? [], tier.id);
      const verdicts = TIERS.map((tier) => cells[tier.id]?.verdict).filter(Boolean);
      const disagree = new Set(verdicts).size > 1;
      return { ...row, cells, disagree };
    })
    .sort((a, b) =>
      a.scenario.localeCompare(b.scenario)
      || a.example.localeCompare(b.example)
      || a.then.localeCompare(b.then),
    );

  return { markdown: render(loaded, rows), rows, loaded };
}

function mdCell(value) {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

function tierCell(tier, result) {
  if (!result) return '—';
  if (tier === 'tier-b' && result.verdict === 'fail' && result.rateText) return `fail (${result.rateText})`;
  return result.verdict;
}

function quoteBlock(text) {
  const body = text.trim() ? text.trim() : '(no evidence recorded)';
  return body.split(/\r?\n/).map((line) => `> ${line}`).join('\n');
}

function render(loaded, rows) {
  const lines = ['# Helper report', ''];
  const sources = loaded.map((tier) => `${tier.id} ${tier.files} file${tier.files === 1 ? '' : 's'}`).join(', ');
  lines.push(`Sources: ${sources}.`, '');

  const errors = loaded.flatMap((tier) => tier.errors);
  if (errors.length) {
    lines.push('Unreadable JSON:', '');
    for (const error of errors) lines.push(`- ${error}`);
    lines.push('');
  }

  if (!rows.length) {
    lines.push('No scenario results to compare.', '');
  } else {
    const disagreements = rows.filter((row) => row.disagree).length;
    lines.push(
      `${rows.length} row${rows.length === 1 ? '' : 's'}. ${disagreements} where the tiers disagree.`,
      '',
      '| Scenario | Example | Then | A | B | C | Disagree |',
      '| --- | --- | --- | --- | --- | --- | --- |',
    );
    for (const row of rows) {
      lines.push(
        `| ${mdCell(row.scenario)} | ${mdCell(row.example)} | ${mdCell(row.then)} | ${tierCell('tier-a', row.cells['tier-a'])} | ${tierCell('tier-b', row.cells['tier-b'])} | ${tierCell('tier-c', row.cells['tier-c'])} | ${row.disagree ? 'yes' : ''} |`,
      );
    }
    lines.push('');
  }

  lines.push('## Failures', '');
  const failures = [];
  for (const row of rows) {
    for (const tier of TIERS) {
      const result = row.cells[tier.id];
      if (result?.verdict === 'fail') failures.push({ row, tier, result });
    }
  }
  if (!failures.length) {
    lines.push('None.', '');
  } else {
    for (const failure of failures) {
      const rate = failure.tier.id === 'tier-b' && failure.result.rateText ? ` (${failure.result.rateText})` : '';
      const where = [failure.row.scenario, failure.row.example, failure.row.then].filter(Boolean).join(' · ');
      lines.push(`### ${failure.tier.column}${rate} · ${where}`, '');
      const evidence = failure.result.evidence.length ? failure.result.evidence.join('\n\n') : '';
      lines.push(quoteBlock(evidence), '');
    }
  }

  return `${lines.join('\n').replace(/\n+$/, '\n')}\n`;
}

function main() {
  const { markdown, loaded } = buildReport(RESULTS_DIR);
  mkdirSync(RESULTS_DIR, { recursive: true });
  writeFileSync(REPORT_PATH, markdown);
  const errors = loaded.reduce((sum, tier) => sum + tier.errors.length, 0);
  if (errors) {
    console.error(`helper:report wrote ${path.relative(ROOT, REPORT_PATH)} with ${errors} unreadable file(s).`);
    process.exitCode = 1;
    return;
  }
  console.log(path.relative(ROOT, REPORT_PATH));
}

const invoked = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) main();
