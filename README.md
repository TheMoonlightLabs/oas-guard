# oas-guard

Zero-dependency, installable Node.js 22 ES-module library, CLI, and Cloudflare Worker for **OpenAPI 3.x** and **JSON Schema** breaking-change detection.

## Features

- **Zero runtime dependencies** — uses only standard JavaScript and Node.js 22 built-ins.
- **OpenAPI 3.x & JSON Schema support** — resolves local `$ref` pointers (including circular references) and merges `allOf` schemas.
- **Direction-aware breaking-change rules**:
  - **Breaking:** removed paths/methods, new required parameters or request properties, optional parameters/fields becoming required, removed parameters/request bodies, removed response statuses/media types/fields, required response fields becoming optional, type narrowing, enum value removal, and tightened input constraints.
  - **Non-breaking:** added endpoints/methods, added optional parameters/request fields, added response fields/statuses, type widening (e.g. `integer` → `number`), enum value additions, and loosened constraints.
- **Multiple output formats:** structured JSON, human-readable Markdown (`formatMarkdown`), and SARIF v2.1.0 (`formatSarif`) for CI/CD code scanning.
- **Cloudflare Worker ready:** `worker.mjs` provides CORS-enabled `/health`, `/`, and `/diff` endpoints with a 512KB payload guard.

## Installation

```bash
npm install oas-guard
```

Or run directly from the repository with Node.js 22+:

```bash
node --version # >= 22.0.0
```

## Library Usage

```js
import { diffSpecs, formatMarkdown, formatSarif } from 'oas-guard';

const result = diffSpecs(oldSpec, newSpec);

console.log(result.summary);
// { breakingCount: 1, nonBreakingCount: 2, safe: false }

console.log(formatMarkdown(result));
console.log(formatSarif(result, { artifactUri: 'openapi.json' }));
```

### `diffSpecs(oldSpec, newSpec)`

Returns:

```js
{
  breaking: [
    {
      code: 'path-removed',
      severity: 'error',
      location: 'paths./legacy',
      message: 'Endpoint path "/legacy" was removed',
      details: { path: '/legacy' }
    }
  ],
  nonBreaking: [ ... ],
  summary: {
    breakingCount: 1,
    nonBreakingCount: 0,
    safe: false
  }
}
```

## CLI Usage

```bash
oas-guard <old.json> <new.json> [--format json|md|sarif] [--fail-on-breaking]
```

Examples:

```bash
# JSON report (default)
oas-guard old.json new.json

# Markdown report, exiting with code 1 if breaking changes exist
oas-guard old.json new.json --format md --fail-on-breaking

# SARIF v2.1.0 output for GitHub Code Scanning
oas-guard old.json new.json --format sarif > oas-guard.sarif
```

Exit codes:
- `0` — No breaking changes (or `--fail-on-breaking` not set)
- `1` — Breaking changes detected with `--fail-on-breaking`
- `2` — Invalid CLI arguments, unreadable files, or invalid JSON

## Cloudflare Worker API

Deploy `worker.mjs` to Cloudflare Workers (`export default { async fetch(request) { ... } }`).

### Endpoints

- `GET /health` — Health check (`{ ok: true, service: "oas-guard", version: "0.1.0" }`)
- `GET /` — JSON API documentation
- `POST /diff` — Compare `oldSpec` and `newSpec` (max payload size: `512KB`, CORS enabled)

Request body for `POST /diff`:

```json
{
  "oldSpec": { "openapi": "3.0.3", "paths": {} },
  "newSpec": { "openapi": "3.0.3", "paths": {} },
  "format": "json"
}
```

`format` may be `"json"` (default), `"md"`, or `"sarif"`. Requests exceeding 512KB return `413 Payload Too Large`.

Example:

```bash
curl -sS -X POST https://your-worker.workers.dev/diff \
  -H 'content-type: application/json' \
  -d '{"oldSpec":{"type":"object","properties":{"a":{"type":"string"}}},"newSpec":{"type":"object","required":["a","b"],"properties":{"a":{"type":"string"},"b":{"type":"string"}}},"format":"md"}'
```

## Running Tests

```bash
cd oas-guard
npm test
# or:
node --test test/*.test.mjs
```
