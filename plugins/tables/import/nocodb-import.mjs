// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * Import a NocoDB base into any tables/v1 provider that supports caller-chosen
 * ids (the native provider). Both sides are plain tables/v1 services, so the
 * source is `createNocodbTables(...)` and the target is `createTablesPlugin(...).tables`.
 *
 * Idempotent and resumable: target ids are derived from source ids
 * (`nc_<tableId>`, `nc_<tableId>_<rowId>`), every step first checks what the
 * target already holds, and a failed row is reported and skipped rather than
 * aborting the run. Re-running after an interruption continues where it
 * stopped; re-running after a clean run changes nothing.
 *
 * By default rows that already exist in the target are left alone, so edits
 * made natively after a first import are never overwritten. Pass
 * `updateExisting: true` to re-sync them from NocoDB (until cutover).
 *
 * `dryRun: true` reads the source, reads the target, writes nothing, and
 * returns the same report shape as a real run (counts are "would"). Use
 * formatReport(report) for the text plan.
 */

import { TablesError, valuesEqual } from '../interface.mjs';

const PAGE = 500;

export const tableIdFor = (sourceTableId) => `nc_${sourceTableId}`;
export const rowIdFor = (sourceTableId, sourceRowId) => `nc_${sourceTableId}_${sourceRowId}`;

async function readAll(service, tableId) {
  const out = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await service.listRows(tableId, { limit: PAGE, offset });
    out.push(...page.rows);
    if (out.length >= page.total || page.rows.length === 0) return out;
  }
}

const cleanField = (f) => ({ name: f.name, type: f.type, options: f.options ?? {} });
const sameChoices = (a, b) => JSON.stringify(a.options?.choices ?? null) === JSON.stringify(b.options?.choices ?? null);

export async function runImport({
  source,
  target,
  dryRun = false,
  updateExisting = false,
  actor = 'nocodb-import',
  tables: only,
  onProgress,
} = {}) {
  if (!source || !target) throw new TypeError('runImport needs source and target tables/v1 services');
  const targetCaps = await target.capabilities();
  if (!targetCaps.callerIds) {
    throw new TablesError('unsupported', 'import target must support caller-chosen ids (capability callerIds)');
  }

  const report = {
    dryRun,
    updateExisting,
    tables: [],
    totals: { tables: 0, rowsCreated: 0, rowsUpdated: 0, rowsUnchanged: 0, rowsExisting: 0, rowsFailed: 0, fieldsUnmapped: 0 },
    notes: [
      'Row history is not imported: NocoDB exposes no audit log through the adapter. Native history starts at import.',
      'Link, formula, lookup, rollup and other unmapped columns are listed per table and are not imported.',
      'Attachment values are copied as references to the NocoDB-hosted files, not as file contents. Copy the files before decommissioning NocoDB.',
    ],
  };

  const sourceTables = (await source.listTables()).filter(
    (t) => !only || only.includes(t.name) || only.includes(t.id),
  );
  const targetTables = new Map((await target.listTables()).map((t) => [t.id, t]));
  const targetNames = new Map([...targetTables.values()].map((t) => [t.name, t.id]));

  for (const src of sourceTables) {
    const targetId = tableIdFor(src.id);
    const entry = {
      source: { id: src.id, name: src.name },
      targetId,
      action: 'exists',
      fieldsToAdd: [],
      fieldConflicts: [],
      unmappedFields: src.unmappedFields ?? [],
      rows: { source: 0, create: 0, update: 0, unchanged: 0, existing: 0, failed: 0 },
      errors: [],
    };
    report.tables.push(entry);
    report.totals.tables += 1;
    report.totals.fieldsUnmapped += entry.unmappedFields.length;

    let dest = targetTables.get(targetId);
    const wanted = src.fields.map(cleanField);
    if (!dest) {
      const clash = targetNames.get(src.name);
      if (clash) {
        entry.action = 'skip';
        entry.errors.push({ stage: 'table', message: `target already has a different table named "${src.name}" (${clash}); rename it and re-run` });
        continue;
      }
      entry.action = 'create';
      entry.fieldsToAdd = wanted;
    } else {
      for (const f of wanted) {
        const have = dest.fields.find((x) => x.name === f.name);
        if (!have) entry.fieldsToAdd.push(f);
        else if (have.type !== f.type || !sameChoices(have, f)) {
          entry.fieldConflicts.push({ name: f.name, source: f.type, target: have.type });
        }
      }
    }

    if (!dryRun) {
      try {
        if (entry.action === 'create') dest = await target.createTable({ id: targetId, name: src.name, fields: wanted });
        else for (const f of entry.fieldsToAdd) dest = await target.addField(targetId, f);
        targetTables.set(targetId, dest);
      } catch (e) {
        entry.action = 'skip';
        entry.errors.push({ stage: 'table', message: String(e.message) });
        continue;
      }
    }

    const conflicted = new Set(entry.fieldConflicts.map((c) => c.name));
    const importable = src.fields.filter((f) => !conflicted.has(f.name));
    const sourceRows = await readAll(source, src.id);
    entry.rows.source = sourceRows.length;

    let existing = new Map();
    if (dest) existing = new Map((await readAll(target, targetId)).map((r) => [r.id, r]));
    // In a dry run the not-yet-created fields hold no data, so treat them as null.
    let done = 0;

    for (const row of sourceRows) {
      const id = rowIdFor(src.id, row.id);
      const values = {};
      for (const f of importable) values[f.name] = row.values[f.name] ?? null;
      const have = existing.get(id);
      try {
        if (!have) {
          entry.rows.create += 1;
          if (!dryRun) {
            const nonNull = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null));
            await target.createRow(targetId, nonNull, { id, actor });
          }
        } else if (!updateExisting) {
          entry.rows.existing += 1;
        } else {
          const patch = {};
          for (const f of importable) if (!valuesEqual(values[f.name], have.values[f.name])) patch[f.name] = values[f.name];
          if (Object.keys(patch).length === 0) entry.rows.unchanged += 1;
          else {
            entry.rows.update += 1;
            if (!dryRun) await target.updateRow(targetId, id, patch, { actor });
          }
        }
      } catch (e) {
        // Undo the optimistic count; the row is reported, the run continues.
        if (!have) entry.rows.create -= 1;
        else if (updateExisting) entry.rows.update -= 1;
        entry.rows.failed += 1;
        entry.errors.push({ stage: 'row', row: row.id, message: String(e.message) });
      }
      done += 1;
      if (onProgress && done % 100 === 0) onProgress({ table: src.name, done, total: sourceRows.length });
    }

    report.totals.rowsCreated += entry.rows.create;
    report.totals.rowsUpdated += entry.rows.update;
    report.totals.rowsUnchanged += entry.rows.unchanged;
    report.totals.rowsExisting += entry.rows.existing;
    report.totals.rowsFailed += entry.rows.failed;
  }
  return report;
}

/** Human-readable plan/result. Same text for dry runs and real runs, worded accordingly. */
export function formatReport(report) {
  const verb = report.dryRun ? 'would' : 'did';
  const lines = [`NocoDB import ${report.dryRun ? '(dry run, nothing written)' : '(applied)'}`];
  for (const t of report.tables) {
    lines.push('', `${t.source.name} [${t.source.id}] -> ${t.targetId}: ${t.action}`);
    if (t.fieldsToAdd.length) lines.push(`  fields ${verb} add: ${t.fieldsToAdd.map((f) => `${f.name}:${f.type}`).join(', ')}`);
    for (const c of t.fieldConflicts) lines.push(`  CONFLICT field "${c.name}": source ${c.source}, target ${c.target}; values not imported`);
    for (const u of t.unmappedFields) lines.push(`  UNMAPPED "${u.name}" (${u.nocodbType}): ${u.reason}`);
    const r = t.rows;
    lines.push(
      `  rows: ${r.source} in source; ${verb} create ${r.create}, update ${r.update}, unchanged ${r.unchanged}, already present ${r.existing}, failed ${r.failed}`,
    );
    for (const e of t.errors) lines.push(`  ERROR ${e.stage}${e.row ? ` ${e.row}` : ''}: ${e.message}`);
  }
  const s = report.totals;
  lines.push(
    '',
    `Totals: ${s.tables} tables; rows create ${s.rowsCreated}, update ${s.rowsUpdated}, unchanged ${s.rowsUnchanged}, already present ${s.rowsExisting}, failed ${s.rowsFailed}; ${s.fieldsUnmapped} unmapped fields`,
    '',
    ...report.notes.map((n) => `Note: ${n}`),
  );
  return lines.join('\n');
}
