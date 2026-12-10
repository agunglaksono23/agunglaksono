import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function loadThreeSModules() {
  const ctx: Record<string, any> = {
    console,
    Date,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Error,
    RegExp,
    Promise,
    setTimeout,
    clearTimeout,
    ThreeS: {}
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;

  // Stub minimal Database for import-json.js and search.js module guards
  const files = ['schema.js', 'database.js', 'import-json.js', 'search.js'];
  for (const file of files) {
    const code = fs.readFileSync(path.resolve(process.cwd(), 'public/js', file), 'utf8');
    vm.runInNewContext(code, ctx, { filename: file });
  }
  return ctx.ThreeS;
}

const ThreeS = loadThreeSModules();

test('Schema.buildRecordEnvelope preserves rawRecord, extraProperties, and relationshipIds', () => {
  const input = {
    id: 'TEST-D-001',
    category: 'SDKI',
    code: 'T.0001',
    name: 'Uji Teknis Entri Pertama',
    kategori: 'Kategori Teknis A',
    subkategori: 'Subkategori Teknis 1',
    content: {
      BagianSatu: 'Teks persis dengan tanda baca — 100%.',
      DaftarUrut: ['Butir pertama', 'Butir kedua', 'Butir ketiga']
    },
    relationships: {
      sdkI: [],
      slki: ['TEST-L-001'],
      siki: ['TEST-I-001', 'TEST-I-002']
    },
    sourceReference: { page: 42, section: 'Bab Uji' }
  };

  const env = ThreeS.Schema.buildRecordEnvelope('SDKI', input);
  assert.equal(env.recordId, 'SDKI::TEST-D-001');
  assert.equal(env.code, 'T.0001');
  assert.equal(env.name, 'Uji Teknis Entri Pertama');
  assert.deepEqual(Array.from(env.relationshipIds), ['TEST-L-001', 'TEST-I-001', 'TEST-I-002']);
  assert.equal(env.extraProperties.kategori, 'Kategori Teknis A');
  assert.equal(env.extraProperties.subkategori, 'Subkategori Teknis 1');
  assert.deepEqual(JSON.parse(JSON.stringify(env.rawRecord)), input);
});

test('ImportJSON.validateContract checks required batch contract structure', () => {
  const invalidRes = ThreeS.ImportJSON.validateContract([]);
  assert.equal(invalidRes.ok, false);

  const missingRecords = ThreeS.ImportJSON.validateContract({ format: '3s-nursing-reference' });
  assert.equal(missingRecords.ok, false);

  const valid = ThreeS.ImportJSON.validateContract({
    format: '3s-nursing-reference',
    schemaVersion: 1,
    batch: { batchId: 'BATCH-TECH-01', category: 'SDKI' },
    records: [{ id: 'TEST-1', category: 'SDKI', name: 'Sampel Teknis' }]
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.issues.length, 0);
});

test('ImportJSON.computeContentHash detects array order changes and ignores object key order', () => {
  const hashA = ThreeS.ImportJSON.computeContentHash({
    id: 'TEST-1',
    name: 'Alpha',
    content: { items: ['satu', 'dua'] }
  });
  const hashB = ThreeS.ImportJSON.computeContentHash({
    content: { items: ['satu', 'dua'] },
    name: 'Alpha',
    id: 'TEST-1'
  });
  const hashDiffOrder = ThreeS.ImportJSON.computeContentHash({
    id: 'TEST-1',
    name: 'Alpha',
    content: { items: ['dua', 'satu'] }
  });

  assert.equal(hashA, hashB);
  assert.notEqual(hashA, hashDiffOrder);
});

test('Search.parseQuery and Search.matchRecord match codes, exact phrases, and tokens accurately', () => {
  const q1 = ThreeS.Search.parseQuery('T.0001 "tanda baca"');
  assert.deepEqual(Array.from(q1.codes), ['T.0001']);
  assert.deepEqual(Array.from(q1.phrases), ['tanda baca']);

  const record = {
    recordId: 'SDKI::TEST-D-001',
    category: 'SDKI',
    code: 'T.0001',
    name: 'Uji Teknis Entri Pertama',
    searchText: 'T.0001 Uji Teknis Entri Pertama Teks persis dengan tanda baca',
    rawRecord: {
      id: 'TEST-D-001',
      code: 'T.0001',
      name: 'Uji Teknis Entri Pertama',
      content: { BagianSatu: 'Teks persis dengan tanda baca — 100%.' }
    }
  };

  const matched = ThreeS.Search.matchRecord(record, q1);
  assert.ok(matched && matched.score > 0);

  const qMiss = ThreeS.Search.parseQuery('"tidak pernah ada"');
  assert.equal(ThreeS.Search.matchRecord(record, qMiss), null);

  const snippet = ThreeS.Search.buildSnippet(record, q1);
  assert.ok(snippet && snippet.path === 'content.BagianSatu');
});
