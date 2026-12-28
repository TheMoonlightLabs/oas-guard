const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];
const TOOL_VERSION = '0.1.0';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function decodePointerToken(token) {
  let decoded = token;
  try {
    decoded = decodeURIComponent(token);
  } catch {
    // Malformed percent-encoding in $ref pointer; fall back to raw token
  }
  return decoded.replace(/~1/g, '/').replace(/~0/g, '~');
}

const REF_CACHE = new WeakMap();

function getRefCache(root) {
  let cache = REF_CACHE.get(root);
  if (!cache) {
    cache = new Map();
    REF_CACHE.set(root, cache);
  }
  return cache;
}

function resolveJsonPointer(root, ref) {
  if (typeof ref !== 'string' || !ref.startsWith('#/')) {
    return undefined;
  }
  const cache = isPlainObject(root) ? getRefCache(root) : null;
  if (cache && cache.has(ref)) {
    return cache.get(ref);
  }
  const parts = ref.slice(2).split('/');
  let current = root;
  for (let i = 0; i < parts.length; i++) {
    const raw = parts[i];
    const part = raw.indexOf('%') !== -1 || raw.indexOf('~') !== -1 ? decodePointerToken(raw) : raw;
    if (!isPlainObject(current) && !Array.isArray(current)) {
      if (cache) cache.set(ref, undefined);
      return undefined;
    }
    if (!(part in current)) {
      if (cache) cache.set(ref, undefined);
      return undefined;
    }
    current = current[part];
  }
  if (cache) cache.set(ref, current);
  return current;
}

function derefObject(node, root, seen = null) {
  if (!isPlainObject(node)) {
    return node;
  }
  const ref = node.$ref;
  if (typeof ref !== 'string' || !ref.startsWith('#/')) {
    return node;
  }
  if (seen && seen.has(ref)) {
    return { ...node, $circularRef: ref };
  }
  const target = resolveJsonPointer(root, ref);
  if (!isPlainObject(target)) {
    return node;
  }
  const nextSeen = seen ? new Set(seen) : new Set();
  nextSeen.add(ref);
  const resolvedTarget = derefObject(target, root, nextSeen);
  const keys = Object.keys(node);
  if (keys.length === 1) {
    return resolvedTarget;
  }
  const { $ref: _ignored, ...siblings } = node;
  return { ...resolvedTarget, ...siblings };
}

function canonicalDeepValue(val, depth = 0) {
  if (depth > 64) {
    return '"[MaxDepth]"';
  }
  if (Array.isArray(val)) {
    return `[${val.map((item) => canonicalDeepValue(item, depth + 1)).join(',')}]`;
  }
  if (isPlainObject(val)) {
    const keys = Object.keys(val).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalDeepValue(val[k], depth + 1)}`).join(',')}}`;
  }
  return JSON.stringify(val);
}

function intersectEnums(enumA, enumB) {
  const bKeys = new Set(enumB.map(canonicalDeepValue));
  return enumA.filter((item) => bKeys.has(canonicalDeepValue(item)));
}

function normalizeSchema(rawSchema, root, seen = null, depth = 0, budget = { count: 0, limit: 2000 }) {
  if (!isPlainObject(rawSchema) || depth > 64 || budget.count >= budget.limit) {
    return rawSchema;
  }
  budget.count += 1;
  const ref = rawSchema.$ref;
  if (typeof ref === 'string' && seen && seen.has(ref)) {
    return { ...rawSchema, $circularRef: ref };
  }
  const schema = derefObject(rawSchema, root, seen);
  if (!isPlainObject(schema) || !Array.isArray(schema.allOf)) {
    return schema;
  }
  const nextSeen = seen ? new Set(seen) : new Set();
  if (typeof ref === 'string') {
    nextSeen.add(ref);
  }

  const merged = { ...schema };
  delete merged.allOf;

  const mergedProps = isPlainObject(merged.properties) ? { ...merged.properties } : {};
  const mergedRequired = new Set(Array.isArray(merged.required) ? merged.required : []);
  let mergedEnum = Array.isArray(merged.enum) ? [...merged.enum] : null;

  for (const part of schema.allOf) {
    if (budget.count >= budget.limit) break;
    const resolvedPart = normalizeSchema(part, root, nextSeen, depth + 1, budget);
    if (!isPlainObject(resolvedPart)) continue;

    if (merged.type === undefined && resolvedPart.type !== undefined) {
      merged.type = resolvedPart.type;
    }
    if (resolvedPart.nullable === true) {
      merged.nullable = true;
    }
    if (isPlainObject(resolvedPart.properties)) {
      for (const [k, v] of Object.entries(resolvedPart.properties)) {
        mergedProps[k] = v;
      }
    }
    if (Array.isArray(resolvedPart.required)) {
      for (const req of resolvedPart.required) {
        mergedRequired.add(req);
      }
    }
    if (Array.isArray(resolvedPart.enum)) {
      mergedEnum = mergedEnum === null
        ? [...resolvedPart.enum]
        : intersectEnums(mergedEnum, resolvedPart.enum);
    }
    for (const minKey of ['minLength', 'minimum', 'minItems']) {
      if (typeof resolvedPart[minKey] === 'number') {
        merged[minKey] = typeof merged[minKey] === 'number'
          ? Math.max(merged[minKey], resolvedPart[minKey])
          : resolvedPart[minKey];
      }
    }
    for (const maxKey of ['maxLength', 'maximum', 'maxItems']) {
      if (typeof resolvedPart[maxKey] === 'number') {
        merged[maxKey] = typeof merged[maxKey] === 'number'
          ? Math.min(merged[maxKey], resolvedPart[maxKey])
          : resolvedPart[maxKey];
      }
    }
    if (merged.items === undefined && resolvedPart.items !== undefined) {
      merged.items = resolvedPart.items;
    }
    if (merged.additionalProperties === undefined && resolvedPart.additionalProperties !== undefined) {
      merged.additionalProperties = resolvedPart.additionalProperties;
    }
    if (merged.pattern === undefined && resolvedPart.pattern !== undefined) {
      merged.pattern = resolvedPart.pattern;
    }
  }

  if (Object.keys(mergedProps).length > 0) {
    merged.properties = mergedProps;
  }
  if (mergedRequired.size > 0) {
    merged.required = [...mergedRequired];
  }
  if (mergedEnum !== null) {
    merged.enum = mergedEnum;
  }
  return merged;
}

function extractTypes(schema) {
  if (!isPlainObject(schema)) {
    return new Set();
  }
  const types = new Set();
  if (typeof schema.type === 'string') {
    types.add(schema.type);
  } else if (Array.isArray(schema.type)) {
    for (const t of schema.type) {
      if (typeof t === 'string') types.add(t);
    }
  }
  if (types.size === 0) {
    if (isPlainObject(schema.properties) || Array.isArray(schema.required)) {
      types.add('object');
    } else if (schema.items !== undefined) {
      types.add('array');
    }
  }
  if (schema.nullable === true && types.size > 0) {
    types.add('null');
  }
  return types;
}

function isSubtype(sub, sup) {
  if (sub === sup) return true;
  if (sub === 'integer' && sup === 'number') return true;
  return false;
}

function isTypeCovered(type, targetSet) {
  for (const target of targetSet) {
    if (isSubtype(type, target)) return true;
  }
  return false;
}

function formatTypeSet(types) {
  if (types.size === 0) return 'any';
  return [...types].sort().join(' | ');
}

function createCollector() {
  const breaking = [];
  const nonBreaking = [];

  function addBreaking(code, location, message, details) {
    breaking.push({
      code,
      severity: 'error',
      location,
      message,
      ...(details !== undefined ? { details } : {}),
    });
  }

  function addNonBreaking(code, location, message, details) {
    nonBreaking.push({
      code,
      severity: 'note',
      location,
      message,
      ...(details !== undefined ? { details } : {}),
    });
  }

  return { breaking, nonBreaking, addBreaking, addNonBreaking };
}

class CycleGuard {
  constructor() {
    this.ids = new WeakMap();
    this.nextId = 1;
    this.activePairs = new Set();
  }

  getId(obj) {
    if (!isPlainObject(obj)) return String(obj);
    let id = this.ids.get(obj);
    if (!id) {
      id = this.nextId++;
      this.ids.set(obj, id);
    }
    return id;
  }

  enter(a, b) {
    const key = `${this.getId(a)}::${this.getId(b)}`;
    if (this.activePairs.has(key)) return null;
    this.activePairs.add(key);
    return key;
  }

  exit(key) {
    if (key) this.activePairs.delete(key);
  }
}

function diffNumericConstraint(oldVal, newVal, kind, name, location, mode, collector) {
  if (oldVal === newVal) return;
  const isLowerBound = kind === 'min';
  if (mode === 'response') {
    // In response schemas, tightening guarantees (raising min / lowering max) is safe for clients;
    // loosening bounds can surprise clients expecting the tighter range.
    if (oldVal === undefined && newVal !== undefined) {
      collector.addNonBreaking('constraint-tightened', location, `Response constraint "${name}" added (${newVal})`);
      return;
    }
    if (oldVal !== undefined && newVal === undefined) {
      collector.addBreaking('response-constraint-loosened', location, `Response constraint "${name}" removed (was ${oldVal})`);
      return;
    }
    const tightened = isLowerBound ? newVal > oldVal : newVal < oldVal;
    if (tightened) {
      collector.addNonBreaking('constraint-tightened', location, `Response constraint "${name}" tightened from ${oldVal} to ${newVal}`);
    } else {
      collector.addBreaking('response-constraint-loosened', location, `Response constraint "${name}" loosened from ${oldVal} to ${newVal}`);
    }
    return;
  }

  // Request / Parameter / Standalone schema mode
  if (oldVal === undefined && newVal !== undefined) {
    collector.addBreaking('constraint-tightened', location, `Constraint "${name}" added (${newVal})`, { oldVal: null, newVal });
    return;
  }
  if (oldVal !== undefined && newVal === undefined) {
    collector.addNonBreaking('constraint-loosened', location, `Constraint "${name}" removed (was ${oldVal})`, { oldVal, newVal: null });
    return;
  }
  const tightened = isLowerBound ? newVal > oldVal : newVal < oldVal;
  if (tightened) {
    collector.addBreaking('constraint-tightened', location, `Constraint "${name}" tightened from ${oldVal} to ${newVal}`, { oldVal, newVal });
  } else {
    collector.addNonBreaking('constraint-loosened', location, `Constraint "${name}" loosened from ${oldVal} to ${newVal}`, { oldVal, newVal });
  }
}

function diffSchemas(rawOld, rawNew, oldRoot, newRoot, location, mode, collector, guard) {
  if (!isPlainObject(rawOld) || !isPlainObject(rawNew)) return;

  const cycleKey = guard.enter(rawOld, rawNew);
  if (!cycleKey) return;

  try {
    const oldSchema = normalizeSchema(rawOld, oldRoot);
    const newSchema = normalizeSchema(rawNew, newRoot);
    if (!isPlainObject(oldSchema) || !isPlainObject(newSchema)) return;

    // 1. Type comparison
    const oldTypes = extractTypes(oldSchema);
    const newTypes = extractTypes(newSchema);

    if (oldTypes.size > 0 && newTypes.size > 0) {
      const removedFromOld = [...oldTypes].filter((t) => !isTypeCovered(t, newTypes));
      const addedToNew = [...newTypes].filter((t) => !isTypeCovered(t, oldTypes));

      if (mode === 'response') {
        const hasAnyOverlap =
          [...oldTypes].some((t) => isTypeCovered(t, newTypes)) ||
          [...newTypes].some((t) => isTypeCovered(t, oldTypes));

        if (!hasAnyOverlap) {
          collector.addBreaking(
            'type-changed',
            location,
            `Response type changed incompatibly from "${formatTypeSet(oldTypes)}" to "${formatTypeSet(newTypes)}"`,
            { oldType: formatTypeSet(oldTypes), newType: formatTypeSet(newTypes) },
          );
        } else {
          if (addedToNew.length > 0) {
            collector.addBreaking(
              'response-type-widened',
              location,
              `Response type widened from "${formatTypeSet(oldTypes)}" to "${formatTypeSet(newTypes)}"`,
              { oldType: formatTypeSet(oldTypes), newType: formatTypeSet(newTypes) },
            );
          }
          if (removedFromOld.length > 0 && addedToNew.length === 0) {
            collector.addNonBreaking(
              'response-type-narrowed',
              location,
              `Response type narrowed from "${formatTypeSet(oldTypes)}" to "${formatTypeSet(newTypes)}"`,
              { oldType: formatTypeSet(oldTypes), newType: formatTypeSet(newTypes) },
            );
          }
        }
      } else {
        if (removedFromOld.length > 0) {
          collector.addBreaking(
            'type-narrowed',
            location,
            `Type narrowed or changed incompatibly from "${formatTypeSet(oldTypes)}" to "${formatTypeSet(newTypes)}"`,
            { oldType: formatTypeSet(oldTypes), newType: formatTypeSet(newTypes) },
          );
        } else if (addedToNew.length > 0) {
          collector.addNonBreaking(
            'type-widened',
            location,
            `Type widened from "${formatTypeSet(oldTypes)}" to "${formatTypeSet(newTypes)}"`,
            { oldType: formatTypeSet(oldTypes), newType: formatTypeSet(newTypes) },
          );
        }
      }
    } else if (oldTypes.size === 0 && newTypes.size > 0 && mode !== 'response') {
      collector.addBreaking(
        'type-narrowed',
        location,
        `Schema constrained from unrestricted to type "${formatTypeSet(newTypes)}"`,
        { oldType: 'any', newType: formatTypeSet(newTypes) },
      );
    }

    // 2. Enum comparison
    const oldHasEnum = Array.isArray(oldSchema.enum);
    const newHasEnum = Array.isArray(newSchema.enum);

    if (oldHasEnum && newHasEnum) {
      const oldMap = new Map(oldSchema.enum.map((v) => [canonicalDeepValue(v), v]));
      const newMap = new Map(newSchema.enum.map((v) => [canonicalDeepValue(v), v]));

      for (const [key, val] of oldMap.entries()) {
        if (!newMap.has(key)) {
          collector.addBreaking(
            'enum-value-removed',
            location,
            `Enum value ${JSON.stringify(val)} was removed`,
            { value: val },
          );
        }
      }
      for (const [key, val] of newMap.entries()) {
        if (!oldMap.has(key)) {
          collector.addNonBreaking(
            'enum-value-added',
            location,
            `Enum value ${JSON.stringify(val)} was added`,
            { value: val },
          );
        }
      }
    } else if (!oldHasEnum && newHasEnum && mode !== 'response') {
      collector.addBreaking(
        'enum-constraint-added',
        location,
        `Enum restriction added (${newSchema.enum.map((v) => JSON.stringify(v)).join(', ')})`,
        { enum: newSchema.enum },
      );
    } else if (oldHasEnum && !newHasEnum) {
      collector.addNonBreaking(
        'enum-constraint-removed',
        location,
        'Enum restriction was removed',
      );
    }

    // 3. Constraints
    diffNumericConstraint(oldSchema.minLength, newSchema.minLength, 'min', 'minLength', location, mode, collector);
    diffNumericConstraint(oldSchema.maxLength, newSchema.maxLength, 'max', 'maxLength', location, mode, collector);
    diffNumericConstraint(oldSchema.minimum, newSchema.minimum, 'min', 'minimum', location, mode, collector);
    diffNumericConstraint(oldSchema.maximum, newSchema.maximum, 'max', 'maximum', location, mode, collector);
    diffNumericConstraint(oldSchema.minItems, newSchema.minItems, 'min', 'minItems', location, mode, collector);
    diffNumericConstraint(oldSchema.maxItems, newSchema.maxItems, 'max', 'maxItems', location, mode, collector);

    if (oldSchema.pattern !== newSchema.pattern && mode !== 'response') {
      if (newSchema.pattern !== undefined) {
        collector.addBreaking(
          'pattern-changed',
          location,
          `Regex pattern ${oldSchema.pattern === undefined ? 'added' : 'changed'} (${JSON.stringify(newSchema.pattern)})`,
          { oldPattern: oldSchema.pattern ?? null, newPattern: newSchema.pattern },
        );
      } else if (oldSchema.pattern !== undefined) {
        collector.addNonBreaking('pattern-removed', location, 'Regex pattern restriction was removed');
      }
    }

    if (mode !== 'response' && oldSchema.additionalProperties !== false && newSchema.additionalProperties === false) {
      collector.addBreaking(
        'additional-properties-disallowed',
        location,
        'additionalProperties changed to false (unknown fields now rejected)',
      );
    }

    // 4. Object properties & required
    const oldProps = isPlainObject(oldSchema.properties) ? oldSchema.properties : {};
    const newProps = isPlainObject(newSchema.properties) ? newSchema.properties : {};
    const oldReq = new Set(Array.isArray(oldSchema.required) ? oldSchema.required : []);
    const newReq = new Set(Array.isArray(newSchema.required) ? newSchema.required : []);

    const allPropNames = new Set([
      ...Object.keys(oldProps),
      ...Object.keys(newProps),
      ...oldReq,
      ...newReq,
    ]);

    for (const propName of allPropNames) {
      const propLoc = `${location}.properties.${propName}`;
      const inOldProps = Object.prototype.hasOwnProperty.call(oldProps, propName);
      const inNewProps = Object.prototype.hasOwnProperty.call(newProps, propName);
      const wasRequired = oldReq.has(propName);
      const isRequired = newReq.has(propName);

      if (mode === 'response') {
        if (inOldProps && !inNewProps) {
          collector.addBreaking(
            'response-property-removed',
            propLoc,
            `Response property "${propName}" was removed`,
            { property: propName },
          );
          continue;
        }
        if (!inOldProps && inNewProps) {
          collector.addNonBreaking(
            'response-property-added',
            propLoc,
            `Response property "${propName}" was added`,
            { property: propName, required: isRequired },
          );
          continue;
        }
        if (wasRequired && !isRequired) {
          collector.addBreaking(
            'response-property-became-optional',
            propLoc,
            `Response property "${propName}" is no longer required`,
            { property: propName },
          );
        } else if (!wasRequired && isRequired) {
          collector.addNonBreaking(
            'response-property-became-required',
            propLoc,
            `Response property "${propName}" became required`,
            { property: propName },
          );
        }
        if (inOldProps && inNewProps) {
          diffSchemas(oldProps[propName], newProps[propName], oldRoot, newRoot, propLoc, mode, collector, guard);
        }
      } else {
        // Request or standalone schema mode
        if ((inOldProps || wasRequired) && !inNewProps && !isRequired) {
          collector.addBreaking(
            'property-removed',
            propLoc,
            `Property "${propName}" was removed`,
            { property: propName },
          );
          continue;
        }
        if (!inOldProps && !wasRequired && (inNewProps || isRequired)) {
          if (isRequired) {
            collector.addBreaking(
              'required-property-added',
              propLoc,
              `New required property "${propName}" was added`,
              { property: propName },
            );
          } else {
            collector.addNonBreaking(
              'optional-property-added',
              propLoc,
              `New optional property "${propName}" was added`,
              { property: propName },
            );
          }
          continue;
        }
        if (!wasRequired && isRequired) {
          collector.addBreaking(
            'property-became-required',
            propLoc,
            `Existing property "${propName}" became required`,
            { property: propName },
          );
        } else if (wasRequired && !isRequired) {
          collector.addNonBreaking(
            'property-became-optional',
            propLoc,
            `Required property "${propName}" became optional`,
            { property: propName },
          );
        }
        if (inOldProps && inNewProps) {
          diffSchemas(oldProps[propName], newProps[propName], oldRoot, newRoot, propLoc, mode, collector, guard);
        }
      }
    }

    // 5. Array items
    if (isPlainObject(oldSchema.items) && isPlainObject(newSchema.items)) {
      diffSchemas(oldSchema.items, newSchema.items, oldRoot, newRoot, `${location}.items`, mode, collector, guard);
    }
  } finally {
    guard.exit(cycleKey);
  }
}

function collectOperationParameters(pathItem, operation, root) {
  const map = new Map();
  const addList = (list) => {
    if (!Array.isArray(list)) return;
    for (const rawParam of list) {
      const param = derefObject(rawParam, root);
      if (!isPlainObject(param) || !param.name || !param.in) continue;
      map.set(`${param.in}:${param.name}`, param);
    }
  };
  addList(pathItem?.parameters);
  addList(operation?.parameters);
  return map;
}

function diffParameters(oldPathItem, oldOp, newPathItem, newOp, oldRoot, newRoot, opLoc, collector, guard) {
  const oldParams = collectOperationParameters(oldPathItem, oldOp, oldRoot);
  const newParams = collectOperationParameters(newPathItem, newOp, newRoot);

  for (const [key, oldParam] of oldParams.entries()) {
    const paramLoc = `${opLoc}.parameters.${oldParam.in}.${oldParam.name}`;
    const newParam = newParams.get(key);
    if (!newParam) {
      collector.addBreaking(
        'parameter-removed',
        paramLoc,
        `Parameter "${oldParam.name}" (in ${oldParam.in}) was removed`,
        { name: oldParam.name, in: oldParam.in },
      );
      continue;
    }

    const oldRequired = oldParam.in === 'path' || Boolean(oldParam.required);
    const newRequired = newParam.in === 'path' || Boolean(newParam.required);

    if (!oldRequired && newRequired) {
      collector.addBreaking(
        'parameter-became-required',
        paramLoc,
        `Parameter "${newParam.name}" (in ${newParam.in}) became required`,
        { name: newParam.name, in: newParam.in },
      );
    } else if (oldRequired && !newRequired) {
      collector.addNonBreaking(
        'parameter-became-optional',
        paramLoc,
        `Parameter "${newParam.name}" (in ${newParam.in}) became optional`,
        { name: newParam.name, in: newParam.in },
      );
    }

    if (isPlainObject(oldParam.schema) && isPlainObject(newParam.schema)) {
      diffSchemas(oldParam.schema, newParam.schema, oldRoot, newRoot, `${paramLoc}.schema`, 'request', collector, guard);
    }
  }

  for (const [key, newParam] of newParams.entries()) {
    if (oldParams.has(key)) continue;
    const paramLoc = `${opLoc}.parameters.${newParam.in}.${newParam.name}`;
    const isRequired = newParam.in === 'path' || Boolean(newParam.required);
    if (isRequired) {
      collector.addBreaking(
        'required-parameter-added',
        paramLoc,
        `New required parameter "${newParam.name}" (in ${newParam.in}) was added`,
        { name: newParam.name, in: newParam.in },
      );
    } else {
      collector.addNonBreaking(
        'optional-parameter-added',
        paramLoc,
        `New optional parameter "${newParam.name}" (in ${newParam.in}) was added`,
        { name: newParam.name, in: newParam.in },
      );
    }
  }
}

function diffRequestBody(oldOp, newOp, oldRoot, newRoot, opLoc, collector, guard) {
  const rawOldBody = oldOp.requestBody;
  const rawNewBody = newOp.requestBody;
  const oldBody = isPlainObject(rawOldBody) ? derefObject(rawOldBody, oldRoot) : null;
  const newBody = isPlainObject(rawNewBody) ? derefObject(rawNewBody, newRoot) : null;
  const bodyLoc = `${opLoc}.requestBody`;

  if (!oldBody && !newBody) return;

  if (!oldBody && newBody) {
    if (newBody.required === true) {
      collector.addBreaking(
        'required-request-body-added',
        bodyLoc,
        'New required requestBody was added',
      );
    } else {
      collector.addNonBreaking(
        'optional-request-body-added',
        bodyLoc,
        'New optional requestBody was added',
      );
    }
    return;
  }

  if (oldBody && !newBody) {
    collector.addBreaking(
      'request-body-removed',
      bodyLoc,
      'Existing requestBody was removed',
    );
    return;
  }

  if (!oldBody.required && newBody.required === true) {
    collector.addBreaking(
      'request-body-became-required',
      bodyLoc,
      'Existing requestBody became required',
    );
  } else if (oldBody.required === true && !newBody.required) {
    collector.addNonBreaking(
      'request-body-became-optional',
      bodyLoc,
      'Required requestBody became optional',
    );
  }

  const oldContent = isPlainObject(oldBody.content) ? oldBody.content : {};
  const newContent = isPlainObject(newBody.content) ? newBody.content : {};

  for (const mediaType of Object.keys(oldContent)) {
    const mediaLoc = `${bodyLoc}.content.${mediaType}`;
    if (!Object.prototype.hasOwnProperty.call(newContent, mediaType)) {
      collector.addBreaking(
        'request-media-type-removed',
        mediaLoc,
        `Request media type "${mediaType}" was removed`,
        { mediaType },
      );
      continue;
    }
    const oldSchema = oldContent[mediaType]?.schema;
    const newSchema = newContent[mediaType]?.schema;
    if (isPlainObject(oldSchema) && isPlainObject(newSchema)) {
      diffSchemas(oldSchema, newSchema, oldRoot, newRoot, `${mediaLoc}.schema`, 'request', collector, guard);
    }
  }

  for (const mediaType of Object.keys(newContent)) {
    if (!Object.prototype.hasOwnProperty.call(oldContent, mediaType)) {
      collector.addNonBreaking(
        'request-media-type-added',
        `${bodyLoc}.content.${mediaType}`,
        `Request media type "${mediaType}" was added`,
        { mediaType },
      );
    }
  }
}

function diffResponses(oldOp, newOp, oldRoot, newRoot, opLoc, collector, guard) {
  const oldResponses = isPlainObject(oldOp.responses) ? oldOp.responses : {};
  const newResponses = isPlainObject(newOp.responses) ? newOp.responses : {};

  for (const statusCode of Object.keys(oldResponses)) {
    const respLoc = `${opLoc}.responses.${statusCode}`;
    if (!Object.prototype.hasOwnProperty.call(newResponses, statusCode)) {
      collector.addBreaking(
        'response-removed',
        respLoc,
        `Response status "${statusCode}" was removed`,
        { statusCode },
      );
      continue;
    }

    const oldResp = derefObject(oldResponses[statusCode], oldRoot);
    const newResp = derefObject(newResponses[statusCode], newRoot);
    if (!isPlainObject(oldResp) || !isPlainObject(newResp)) continue;

    const oldContent = isPlainObject(oldResp.content) ? oldResp.content : {};
    const newContent = isPlainObject(newResp.content) ? newResp.content : {};

    for (const mediaType of Object.keys(oldContent)) {
      const mediaLoc = `${respLoc}.content.${mediaType}`;
      if (!Object.prototype.hasOwnProperty.call(newContent, mediaType)) {
        collector.addBreaking(
          'response-media-type-removed',
          mediaLoc,
          `Response media type "${mediaType}" for status "${statusCode}" was removed`,
          { statusCode, mediaType },
        );
        continue;
      }
      const oldSchema = oldContent[mediaType]?.schema;
      const newSchema = newContent[mediaType]?.schema;
      if (isPlainObject(oldSchema) && isPlainObject(newSchema)) {
        diffSchemas(oldSchema, newSchema, oldRoot, newRoot, `${mediaLoc}.schema`, 'response', collector, guard);
      }
    }

    for (const mediaType of Object.keys(newContent)) {
      if (!Object.prototype.hasOwnProperty.call(oldContent, mediaType)) {
        collector.addNonBreaking(
          'response-media-type-added',
          `${respLoc}.content.${mediaType}`,
          `Response media type "${mediaType}" for status "${statusCode}" was added`,
          { statusCode, mediaType },
        );
      }
    }
  }

  for (const statusCode of Object.keys(newResponses)) {
    if (!Object.prototype.hasOwnProperty.call(oldResponses, statusCode)) {
      collector.addNonBreaking(
        'response-added',
        `${opLoc}.responses.${statusCode}`,
        `Response status "${statusCode}" was added`,
        { statusCode },
      );
    }
  }
}

function looksLikeOpenApiSpec(spec) {
  return (
    typeof spec.openapi === 'string' ||
    isPlainObject(spec.paths)
  );
}

/**
 * Compare two OpenAPI 3.x documents or JSON Schemas for breaking and non-breaking changes.
 * @param {object} oldSpec
 * @param {object} newSpec
 * @returns {{ breaking: Array, nonBreaking: Array, summary: { breakingCount: number, nonBreakingCount: number, safe: boolean } }}
 */
export function diffSpecs(oldSpec, newSpec) {
  if (!isPlainObject(oldSpec)) {
    throw new TypeError('oldSpec must be a non-null plain object');
  }
  if (!isPlainObject(newSpec)) {
    throw new TypeError('newSpec must be a non-null plain object');
  }

  const collector = createCollector();
  const guard = new CycleGuard();

  if (looksLikeOpenApiSpec(oldSpec) || looksLikeOpenApiSpec(newSpec)) {
    const oldPaths = isPlainObject(oldSpec.paths) ? oldSpec.paths : {};
    const newPaths = isPlainObject(newSpec.paths) ? newSpec.paths : {};

    for (const pathKey of Object.keys(oldPaths)) {
      const pathLoc = `paths.${pathKey}`;
      if (!Object.prototype.hasOwnProperty.call(newPaths, pathKey)) {
        collector.addBreaking(
          'path-removed',
          pathLoc,
          `Endpoint path "${pathKey}" was removed`,
          { path: pathKey },
        );
        continue;
      }

      const oldPathItem = derefObject(oldPaths[pathKey], oldSpec);
      const newPathItem = derefObject(newPaths[pathKey], newSpec);
      if (!isPlainObject(oldPathItem) || !isPlainObject(newPathItem)) continue;

      for (const method of HTTP_METHODS) {
        const oldHas = isPlainObject(oldPathItem[method]);
        const newHas = isPlainObject(newPathItem[method]);
        const opLoc = `${pathLoc}.${method}`;

        if (oldHas && !newHas) {
          collector.addBreaking(
            'operation-removed',
            opLoc,
            `Operation "${method.toUpperCase()} ${pathKey}" was removed`,
            { path: pathKey, method },
          );
          continue;
        }
        if (!oldHas && newHas) {
          collector.addNonBreaking(
            'operation-added',
            opLoc,
            `Operation "${method.toUpperCase()} ${pathKey}" was added`,
            { path: pathKey, method },
          );
          continue;
        }
        if (oldHas && newHas) {
          const oldOp = oldPathItem[method];
          const newOp = newPathItem[method];
          diffParameters(oldPathItem, oldOp, newPathItem, newOp, oldSpec, newSpec, opLoc, collector, guard);
          diffRequestBody(oldOp, newOp, oldSpec, newSpec, opLoc, collector, guard);
          diffResponses(oldOp, newOp, oldSpec, newSpec, opLoc, collector, guard);
        }
      }
    }

    for (const pathKey of Object.keys(newPaths)) {
      if (Object.prototype.hasOwnProperty.call(oldPaths, pathKey)) continue;
      const newPathItem = derefObject(newPaths[pathKey], newSpec);
      const methods = isPlainObject(newPathItem)
        ? HTTP_METHODS.filter((m) => isPlainObject(newPathItem[m]))
        : [];
      if (methods.length > 0) {
        for (const method of methods) {
          collector.addNonBreaking(
            'operation-added',
            `paths.${pathKey}.${method}`,
            `Endpoint "${method.toUpperCase()} ${pathKey}" was added`,
            { path: pathKey, method },
          );
        }
      } else {
        collector.addNonBreaking(
          'path-added',
          `paths.${pathKey}`,
          `Endpoint path "${pathKey}" was added`,
          { path: pathKey },
        );
      }
    }
  } else {
    diffSchemas(oldSpec, newSpec, oldSpec, newSpec, '$', 'schema', collector, guard);
  }

  return {
    breaking: collector.breaking,
    nonBreaking: collector.nonBreaking,
    summary: {
      breakingCount: collector.breaking.length,
      nonBreakingCount: collector.nonBreaking.length,
      safe: collector.breaking.length === 0,
    },
  };
}

function escapeMarkdownCell(text) {
  return String(text).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/**
 * Format a diffSpecs() result as a human-readable Markdown report.
 * @param {{ breaking: Array, nonBreaking: Array, summary: { breakingCount: number, nonBreakingCount: number, safe: boolean } }} result
 * @returns {string}
 */
export function formatMarkdown(result) {
  if (!isPlainObject(result) || !isPlainObject(result.summary)) {
    throw new TypeError('result must be a diffSpecs() output object');
  }

  const breaking = Array.isArray(result.breaking) ? result.breaking : [];
  const nonBreaking = Array.isArray(result.nonBreaking) ? result.nonBreaking : [];
  const statusLabel = result.summary.safe ? 'SAFE (No Breaking Changes)' : 'BREAKING CHANGES DETECTED';

  const lines = [
    '# OpenAPI / Schema Diff Report',
    '',
    `**Status:** ${statusLabel}`,
    `- **Breaking changes:** ${result.summary.breakingCount}`,
    `- **Non-breaking changes:** ${result.summary.nonBreakingCount}`,
    '',
  ];

  lines.push('## Breaking Changes', '');
  if (breaking.length === 0) {
    lines.push('_None._', '');
  } else {
    lines.push('| Code | Location | Message |', '| --- | --- | --- |');
    for (const item of breaking) {
      lines.push(`| \`${escapeMarkdownCell(item.code)}\` | \`${escapeMarkdownCell(item.location)}\` | ${escapeMarkdownCell(item.message)} |`);
    }
    lines.push('');
  }

  lines.push('## Non-Breaking Changes', '');
  if (nonBreaking.length === 0) {
    lines.push('_None._', '');
  } else {
    lines.push('| Code | Location | Message |', '| --- | --- | --- |');
    for (const item of nonBreaking) {
      lines.push(`| \`${escapeMarkdownCell(item.code)}\` | \`${escapeMarkdownCell(item.location)}\` | ${escapeMarkdownCell(item.message)} |`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * Format a diffSpecs() result as a SARIF v2.1.0 JSON string.
 * @param {{ breaking: Array, nonBreaking: Array, summary: { breakingCount: number, nonBreakingCount: number, safe: boolean } }} result
 * @param {{ artifactUri?: string }} [options]
 * @returns {string}
 */
export function formatSarif(result, options = {}) {
  if (!isPlainObject(result) || !isPlainObject(result.summary)) {
    throw new TypeError('result must be a diffSpecs() output object');
  }

  const artifactUri = typeof options.artifactUri === 'string' && options.artifactUri.length > 0
    ? options.artifactUri
    : 'openapi.json';

  const allChanges = [
    ...(Array.isArray(result.breaking) ? result.breaking : []),
    ...(Array.isArray(result.nonBreaking) ? result.nonBreaking : []),
  ];

  const rulesMap = new Map();
  for (const item of allChanges) {
    if (!rulesMap.has(item.code)) {
      rulesMap.set(item.code, {
        id: item.code,
        name: item.code,
        shortDescription: {
          text: item.code.replace(/-/g, ' '),
        },
        defaultConfiguration: {
          level: item.severity === 'error' ? 'error' : 'note',
        },
      });
    }
  }

  const sarifLog = {
    $schema: 'https://raw.githubusercontent.com/oasis-tcs/sarif-spec/main/sarif-2.1/schema/sarif-schema-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'oas-guard',
            version: TOOL_VERSION,
            rules: [...rulesMap.values()],
          },
        },
        results: allChanges.map((item) => ({
          ruleId: item.code,
          level: item.severity === 'error' ? 'error' : 'note',
          message: {
            text: `${item.message} (${item.location})`,
          },
          locations: [
            {
              physicalLocation: {
                artifactLocation: {
                  uri: artifactUri,
                },
              },
              logicalLocations: [
                {
                  fullyQualifiedName: item.location,
                  kind: 'api-element',
                },
              ],
            },
          ],
        })),
      },
    ],
  };

  return JSON.stringify(sarifLog, null, 2);
}
