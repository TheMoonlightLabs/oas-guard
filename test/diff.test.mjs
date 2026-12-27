import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import { diffSpecs, formatMarkdown, formatSarif } from '../src/index.mjs';
import worker from '../worker.mjs';

const execFileAsync = promisify(execFile);
const CLI_PATH = fileURLToPath(new URL('../bin/oas-guard.mjs', import.meta.url));

function makeBaseSpec() {
  return {
    openapi: '3.0.3',
    info: { title: 'Users API', version: '1.0.0' },
    paths: {
      '/users': {
        get: {
          parameters: [
            { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1 } },
          ],
          responses: {
            200: {
              description: 'OK',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['items'],
                    properties: {
                      items: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/User' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        post: {
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CreateUserInput' },
              },
            },
          },
          responses: {
            201: {
              description: 'Created',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/User' },
                },
              },
            },
          },
        },
      },
      '/legacy': {
        get: {
          responses: { 200: { description: 'OK' } },
        },
      },
    },
    components: {
      schemas: {
        User: {
          type: 'object',
          required: ['id', 'email', 'role'],
          properties: {
            id: { type: 'string' },
            email: { type: 'string' },
            role: { type: 'string', enum: ['admin', 'member', 'guest'] },
          },
        },
        CreateUserInput: {
          type: 'object',
          required: ['email'],
          properties: {
            email: { type: 'string', maxLength: 200 },
            displayName: { type: 'string' },
            age: { type: 'number' },
            role: { type: 'string', enum: ['admin', 'member', 'guest'] },
          },
        },
      },
    },
  };
}

test('detects identical specs as safe with zero changes', () => {
  const spec = makeBaseSpec();
  const result = diffSpecs(spec, structuredClone(spec));
  assert.equal(result.summary.safe, true);
  assert.equal(result.summary.breakingCount, 0);
  assert.equal(result.summary.nonBreakingCount, 0);
  assert.deepEqual(result.breaking, []);
  assert.deepEqual(result.nonBreaking, []);
});

test('detects breaking changes across paths, methods, params, request/response schemas, types, and enums', () => {
  const oldSpec = makeBaseSpec();
  const newSpec = makeBaseSpec();

  // 1. Removed path
  delete newSpec.paths['/legacy'];

  // 2. Removed method
  delete newSpec.paths['/users'].post;

  // 3. New required query param + existing optional param made required
  newSpec.paths['/users'].get.parameters[0].required = true;
  newSpec.paths['/users'].get.parameters.push({
    name: 'tenantId',
    in: 'header',
    required: true,
    schema: { type: 'string' },
  });

  // 4. Removed response field + response required field made optional + enum value removed
  delete newSpec.components.schemas.User.properties.email;
  newSpec.components.schemas.User.required = ['id'];
  newSpec.components.schemas.User.properties.role.enum = ['admin', 'member'];

  const result = diffSpecs(oldSpec, newSpec);
  const codes = new Set(result.breaking.map((b) => b.code));

  assert.equal(result.summary.safe, false);
  assert.ok(codes.has('path-removed'));
  assert.ok(codes.has('operation-removed'));
  assert.ok(codes.has('parameter-became-required'));
  assert.ok(codes.has('required-parameter-added'));
  assert.ok(codes.has('response-property-removed'));
  assert.ok(codes.has('response-property-became-optional'));
  assert.ok(codes.has('enum-value-removed'));
  assert.equal(result.summary.breakingCount, result.breaking.length);
});

test('detects request breaking changes: new required field, type narrowing, enum removal, constraint tightening', () => {
  const oldSpec = makeBaseSpec();
  const newSpec = makeBaseSpec();

  const reqSchema = newSpec.components.schemas.CreateUserInput;
  // New required property
  reqSchema.properties.orgId = { type: 'string' };
  reqSchema.required.push('orgId', 'displayName'); // displayName became required
  // Type narrowing: number -> integer
  reqSchema.properties.age.type = 'integer';
  // Enum value removal
  reqSchema.properties.role.enum = ['admin', 'member'];
  // Constraint tightening: maxLength 200 -> 100
  reqSchema.properties.email.maxLength = 100;

  const result = diffSpecs(oldSpec, newSpec);
  const codes = new Set(result.breaking.map((b) => b.code));

  assert.equal(result.summary.safe, false);
  assert.ok(codes.has('required-property-added'));
  assert.ok(codes.has('property-became-required'));
  assert.ok(codes.has('type-narrowed'));
  assert.ok(codes.has('enum-value-removed'));
  assert.ok(codes.has('constraint-tightened'));
});

test('detects non-breaking changes: added endpoints, optional fields, response fields, widened types, added enum values', () => {
  const oldSpec = makeBaseSpec();
  const newSpec = makeBaseSpec();

  // Added endpoint
  newSpec.paths['/health'] = {
    get: { responses: { 200: { description: 'OK' } } },
  };
  // Added method on existing path
  newSpec.paths['/users'].delete = {
    responses: { 204: { description: 'Deleted' } },
  };
  // Added optional query param
  newSpec.paths['/users'].get.parameters.push({
    name: 'cursor',
    in: 'query',
    required: false,
    schema: { type: 'string' },
  });
  // Added optional request field + enum value added
  newSpec.components.schemas.CreateUserInput.properties.nickname = { type: 'string' };
  newSpec.components.schemas.CreateUserInput.properties.role.enum.push('owner');
  // Added response field + response status
  newSpec.components.schemas.User.properties.avatarUrl = { type: 'string' };
  newSpec.paths['/users'].get.responses['206'] = { description: 'Partial' };

  const result = diffSpecs(oldSpec, newSpec);
  const nbCodes = new Set(result.nonBreaking.map((n) => n.code));

  assert.equal(result.summary.safe, true);
  assert.equal(result.summary.breakingCount, 0);
  assert.ok(nbCodes.has('operation-added'));
  assert.ok(nbCodes.has('optional-parameter-added'));
  assert.ok(nbCodes.has('optional-property-added'));
  assert.ok(nbCodes.has('enum-value-added'));
  assert.ok(nbCodes.has('response-property-added'));
  assert.ok(nbCodes.has('response-added'));
});

test('handles standalone JSON Schema diffing, allOf, and circular $ref safely', () => {
  const oldSchema = {
    type: 'object',
    allOf: [
      {
        properties: {
          id: { type: 'string' },
          tags: { type: ['string', 'null'] },
        },
        required: ['id'],
      },
    ],
    properties: {
      child: { $ref: '#/definitions/Node' },
    },
    definitions: {
      Node: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          next: { $ref: '#/definitions/Node' },
        },
      },
    },
  };

  const newSchema = structuredClone(oldSchema);
  newSchema.allOf[0].properties.tags = { type: 'string' }; // removed null (type narrowing)
  newSchema.allOf[0].properties.optionalNote = { type: 'string' }; // added optional field

  const result = diffSpecs(oldSchema, newSchema);
  assert.equal(result.summary.safe, false);
  assert.ok(result.breaking.some((b) => b.code === 'type-narrowed'));
  assert.ok(result.nonBreaking.some((n) => n.code === 'optional-property-added'));
});

test('throws TypeError for non-object inputs', () => {
  assert.throws(() => diffSpecs(null, {}), TypeError);
  assert.throws(() => diffSpecs({}, []), TypeError);
  assert.throws(() => diffSpecs('bad', {}), TypeError);
});

test('formatMarkdown and formatSarif produce valid formatted outputs', () => {
  const oldSpec = makeBaseSpec();
  const newSpec = makeBaseSpec();
  delete newSpec.paths['/legacy'];
  newSpec.paths['/metrics'] = { get: { responses: { 200: { description: 'OK' } } } };

  const result = diffSpecs(oldSpec, newSpec);

  const md = formatMarkdown(result);
  assert.match(md, /# OpenAPI \/ Schema Diff Report/);
  assert.match(md, /BREAKING CHANGES DETECTED/);
  assert.match(md, /`path-removed`/);
  assert.match(md, /`operation-added`/);

  const sarifText = formatSarif(result, { artifactUri: 'specs/new.json' });
  const sarif = JSON.parse(sarifText);
  assert.equal(sarif.version, '2.1.0');
  assert.equal(sarif.runs.length, 1);
  assert.equal(sarif.runs[0].tool.driver.name, 'oas-guard');
  assert.equal(sarif.runs[0].results.length, 2);

  const errResult = sarif.runs[0].results.find((r) => r.ruleId === 'path-removed');
  const noteResult = sarif.runs[0].results.find((r) => r.ruleId === 'operation-added');
  assert.equal(errResult.level, 'error');
  assert.equal(noteResult.level, 'note');
  assert.equal(errResult.locations[0].physicalLocation.artifactLocation.uri, 'specs/new.json');
  assert.equal(errResult.locations[0].logicalLocations[0].fullyQualifiedName, 'paths./legacy');
});

test('CLI supports json/md/sarif formats, --fail-on-breaking, and error exit codes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'oas-guard-cli-'));
  try {
    const oldFile = join(dir, 'old.json');
    const newSafeFile = join(dir, 'new-safe.json');
    const newBreakingFile = join(dir, 'new-breaking.json');

    const oldSpec = makeBaseSpec();
    const safeSpec = makeBaseSpec();
    safeSpec.paths['/v2/ping'] = { get: { responses: { 200: { description: 'OK' } } } };

    const breakingSpec = makeBaseSpec();
    delete breakingSpec.paths['/legacy'];

    await Promise.all([
      writeFile(oldFile, JSON.stringify(oldSpec)),
      writeFile(newSafeFile, JSON.stringify(safeSpec)),
      writeFile(newBreakingFile, JSON.stringify(breakingSpec)),
    ]);

    // Safe with --fail-on-breaking -> exit 0
    const safeRun = await execFileAsync('node', [CLI_PATH, oldFile, newSafeFile, '--fail-on-breaking']);
    const safeJson = JSON.parse(safeRun.stdout);
    assert.equal(safeJson.summary.safe, true);

    // Markdown format
    const mdRun = await execFileAsync('node', [CLI_PATH, oldFile, newBreakingFile, '--format', 'md']);
    assert.match(mdRun.stdout, /BREAKING CHANGES DETECTED/);

    // SARIF format
    const sarifRun = await execFileAsync('node', [CLI_PATH, oldFile, newBreakingFile, '--format=sarif']);
    const sarifParsed = JSON.parse(sarifRun.stdout);
    assert.equal(sarifParsed.version, '2.1.0');

    // Breaking with --fail-on-breaking -> exit 1
    await assert.rejects(
      execFileAsync('node', [CLI_PATH, oldFile, newBreakingFile, '--fail-on-breaking']),
      (err) => err.code === 1,
    );

    // Bad flag -> exit 2
    await assert.rejects(
      execFileAsync('node', [CLI_PATH, oldFile, newSafeFile, '--unknown-flag']),
      (err) => err.code === 2,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Cloudflare Worker handles /health, /, OPTIONS, POST /diff formats, and 512KB limit', async () => {
  // GET /health
  const healthRes = await worker.fetch(new Request('https://example.workers.dev/health'));
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.headers.get('access-control-allow-origin'), '*');
  const healthJson = await healthRes.json();
  assert.equal(healthJson.ok, true);
  assert.equal(healthJson.service, 'oas-guard');

  // GET /
  const rootRes = await worker.fetch(new Request('https://example.workers.dev/'));
  assert.equal(rootRes.status, 200);
  const rootJson = await rootRes.json();
  assert.equal(rootJson.limits.maxPayloadBytes, 512 * 1024);

  // OPTIONS /diff
  const optRes = await worker.fetch(new Request('https://example.workers.dev/diff', { method: 'OPTIONS' }));
  assert.equal(optRes.status, 204);
  assert.equal(optRes.headers.get('access-control-allow-origin'), '*');

  // POST /diff (json, md, sarif)
  const oldSpec = makeBaseSpec();
  const newSpec = makeBaseSpec();
  delete newSpec.paths['/legacy'];

  const jsonDiffRes = await worker.fetch(new Request('https://example.workers.dev/diff', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ oldSpec, newSpec, format: 'json' }),
  }));
  assert.equal(jsonDiffRes.status, 200);
  const diffBody = await jsonDiffRes.json();
  assert.equal(diffBody.summary.safe, false);

  const mdDiffRes = await worker.fetch(new Request('https://example.workers.dev/diff', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ oldSpec, newSpec, format: 'md' }),
  }));
  assert.equal(mdDiffRes.status, 200);
  assert.match(mdDiffRes.headers.get('content-type'), /text\/markdown/);
  assert.match(await mdDiffRes.text(), /`path-removed`/);

  const sarifDiffRes = await worker.fetch(new Request('https://example.workers.dev/diff', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ oldSpec, newSpec, format: 'sarif' }),
  }));
  assert.equal(sarifDiffRes.status, 200);
  assert.match(sarifDiffRes.headers.get('content-type'), /application\/sarif\+json/);
  const sarifBody = await sarifDiffRes.json();
  assert.equal(sarifBody.version, '2.1.0');

  // Payload > 512KB -> 413
  const oversizedPadding = 'x'.repeat(512 * 1024 + 100);
  const oversizedRes = await worker.fetch(new Request('https://example.workers.dev/diff', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ oldSpec, newSpec, pad: oversizedPadding }),
  }));
  assert.equal(oversizedRes.status, 413);

  // Invalid format -> 400
  const badFormatRes = await worker.fetch(new Request('https://example.workers.dev/diff', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ oldSpec, newSpec, format: 'xml' }),
  }));
  assert.equal(badFormatRes.status, 400);

  // 404 & 405
  const notFoundRes = await worker.fetch(new Request('https://example.workers.dev/unknown'));
  assert.equal(notFoundRes.status, 404);
  const wrongMethodRes = await worker.fetch(new Request('https://example.workers.dev/diff', { method: 'GET' }));
  assert.equal(wrongMethodRes.status, 405);
});
