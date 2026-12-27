import { diffSpecs, formatMarkdown, formatSarif } from './src/index.mjs';

const VERSION = '0.1.0';
const MAX_BODY_BYTES = 512 * 1024; // 512 KB

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
  'access-control-max-age': '86400',
};

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function readLimitedText(request, maxBytes) {
  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      return { tooLarge: true, text: '' };
    }
  }

  if (!request.body) {
    const buf = new Uint8Array(await request.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      return { tooLarge: true, text: '' };
    }
    return { tooLarge: false, text: new TextDecoder().decode(buf) };
  }

  const reader = request.body.getReader();
  const chunks = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          return { tooLarge: true, text: '' };
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { tooLarge: false, text: new TextDecoder().decode(merged) };
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method.toUpperCase();

    if (method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (pathname === '/health') {
      if (method !== 'GET') {
        return jsonResponse({ error: 'Method not allowed' }, 405, { allow: 'GET, OPTIONS' });
      }
      return jsonResponse({
        ok: true,
        service: 'oas-guard',
        version: VERSION,
      });
    }

    if (pathname === '/') {
      if (method !== 'GET') {
        return jsonResponse({ error: 'Method not allowed' }, 405, { allow: 'GET, OPTIONS' });
      }
      return jsonResponse({
        service: 'oas-guard',
        version: VERSION,
        description: 'OpenAPI 3.x and JSON-Schema breaking-change detector.',
        limits: {
          maxPayloadBytes: MAX_BODY_BYTES,
          maxPayloadHuman: '512KB',
        },
        endpoints: {
          'GET /health': 'Service health check.',
          'GET /': 'API documentation.',
          'POST /diff': {
            description: 'Compare oldSpec and newSpec for breaking and non-breaking changes.',
            requestBody: {
              oldSpec: 'object (required) - Old OpenAPI 3.x document or JSON Schema',
              newSpec: 'object (required) - New OpenAPI 3.x document or JSON Schema',
              format: 'string (optional) - "json" (default), "md", or "sarif"',
            },
            responses: {
              200: 'Diff report in requested format',
              400: 'Invalid JSON, missing/invalid specs, or unsupported format',
              413: 'Payload exceeds 512KB limit',
            },
          },
        },
      });
    }

    if (pathname === '/diff') {
      if (method !== 'POST') {
        return jsonResponse({ error: 'Method not allowed' }, 405, { allow: 'POST, OPTIONS' });
      }

      const { tooLarge, text } = await readLimitedText(request, MAX_BODY_BYTES);
      if (tooLarge) {
        return jsonResponse(
          { error: `Payload exceeds maximum allowed size of ${MAX_BODY_BYTES} bytes (512KB).` },
          413,
        );
      }

      let payload;
      try {
        payload = JSON.parse(text);
      } catch {
        return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
      }

      if (!isPlainObject(payload)) {
        return jsonResponse({ error: 'Request body must be a JSON object.' }, 400);
      }

      const { oldSpec, newSpec, format = 'json' } = payload;

      if (!isPlainObject(oldSpec) || !isPlainObject(newSpec)) {
        return jsonResponse(
          { error: 'Both "oldSpec" and "newSpec" must be non-null JSON objects.' },
          400,
        );
      }

      const normalizedFormat = format === 'markdown' ? 'md' : format;
      if (!['json', 'md', 'sarif'].includes(normalizedFormat)) {
        return jsonResponse(
          { error: `Unsupported format "${String(format)}". Expected "json", "md", or "sarif".` },
          400,
        );
      }

      let result;
      try {
        result = diffSpecs(oldSpec, newSpec);
      } catch (err) {
        return jsonResponse({ error: err.message }, 400);
      }

      if (normalizedFormat === 'md') {
        return new Response(formatMarkdown(result), {
          status: 200,
          headers: {
            'content-type': 'text/markdown; charset=utf-8',
            ...CORS_HEADERS,
          },
        });
      }

      if (normalizedFormat === 'sarif') {
        return new Response(formatSarif(result), {
          status: 200,
          headers: {
            'content-type': 'application/sarif+json; charset=utf-8',
            ...CORS_HEADERS,
          },
        });
      }

      return jsonResponse(result, 200);
    }

    return jsonResponse({ error: 'Not found' }, 404);
  },
};
