import { readFileSync } from 'node:fs';

export interface FeatureExample {
  scenario: string;
  when: string;
  thens: string[];
  /** Example table cells. Empty for a Scenario with no Examples. */
  row: Record<string, string>;
  /** Background steps plus this scenario's own Given steps. */
  givens: string[];
}

type StepKind = 'given' | 'when' | 'then';

interface Step {
  kind: StepKind;
  text: string;
}

const STEP = /^(Given|When|Then|And|But)\s+(.*)$/;

function kindOf(keyword: string, previous: StepKind | null): StepKind {
  if (keyword === 'And' || keyword === 'But') {
    if (!previous) throw new Error(`${keyword} has no step to continue`);
    return previous;
  }
  if (keyword === 'Given') return 'given';
  if (keyword === 'When') return 'when';
  return 'then';
}

function splitRow(line: string): string[] {
  return line
    .split('|')
    .slice(1, -1)
    .map((cell) => cell.trim());
}

function rowsFrom(table: string[][]): Record<string, string>[] {
  if (table.length < 2) return [];
  const [header, ...body] = table;
  return body.map((cells) =>
    Object.fromEntries((header ?? []).map((key, index) => [key, cells[index] ?? ''])),
  );
}

function fill(text: string, row: Record<string, string>): string {
  return text.replace(/<([^<>]+)>/g, (match, key: string) => {
    if (!Object.prototype.hasOwnProperty.call(row, key)) {
      throw new Error(`<${key}> has no value in: ${text}`);
    }
    return row[key] ?? match;
  });
}

function expand(scenario: string, steps: Step[], tables: string[][][]): FeatureExample[] {
  const rows = tables.length ? tables.flatMap(rowsFrom) : [{}];
  return rows.map((row) => {
    const filled = steps.map((step) => ({ kind: step.kind, text: fill(step.text, row) }));
    return {
      scenario,
      when: filled
        .filter((step) => step.kind === 'when')
        .map((step) => step.text)
        .join('\n'),
      thens: filled.filter((step) => step.kind === 'then').map((step) => step.text),
      row,
      givens: filled.filter((step) => step.kind === 'given').map((step) => step.text),
    };
  });
}

function parse(source: string): FeatureExample[] {
  const examples: FeatureExample[] = [];
  const background: Step[] = [];
  let inBackground = false;
  let scenario: string | null = null;
  let steps: Step[] = [];
  let previous: StepKind | null = null;
  let tables: string[][][] = [];
  let table: string[][] | null = null;

  const flush = (): void => {
    if (!scenario) return;
    examples.push(...expand(scenario, [...background, ...steps], tables));
    scenario = null;
    steps = [];
    previous = null;
    tables = [];
    table = null;
  };

  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('@') || line.startsWith('Feature:')) continue;

    if (line.startsWith('Background:')) {
      flush();
      inBackground = true;
      previous = null;
      continue;
    }

    if (line.startsWith('Scenario Outline:') || line.startsWith('Scenario:')) {
      flush();
      inBackground = false;
      scenario = line.replace(/^Scenario(?: Outline)?:\s*/, '');
      continue;
    }

    if (line.startsWith('Examples:')) {
      table = [];
      tables.push(table);
      continue;
    }

    if (line.startsWith('|')) {
      if (!table) {
        table = [];
        tables.push(table);
      }
      table.push(splitRow(line));
      continue;
    }

    const step = STEP.exec(line);
    if (!step) continue;
    const keyword = step[1] ?? '';
    const kind = kindOf(keyword, inBackground || scenario ? previous : null);
    previous = kind;
    const target = inBackground ? background : steps;
    target.push({ kind, text: step[2] ?? '' });
  }

  flush();
  return examples;
}

/** Reads a Fernly feature file. Placeholders in Scenario Outlines are filled from each Examples row. */
export function readFeature(featurePath: string): FeatureExample[] {
  return parse(readFileSync(featurePath, 'utf8').replace(/^\uFEFF/, ''));
}
