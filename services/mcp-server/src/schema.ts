// A strict validator for the small JSON Schema 2020-12 subset our tool inputSchemas use:
// type, properties, required, additionalProperties: false, enum, pattern, minLength, maxLength,
// minimum, maximum. Unknown keywords in our own schemas are a programming error, so the tool
// definitions are checked against this list in the tests. No $ref, no composition keywords.

export interface Schema {
  type?: 'object' | 'string' | 'integer' | 'number' | 'boolean' | 'array';
  description?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean;
  enum?: readonly (string | number)[];
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  default?: unknown;
}

export const SUPPORTED_KEYWORDS = new Set(['type', 'description', 'properties', 'required', 'additionalProperties', 'enum', 'pattern', 'minLength', 'maxLength', 'minimum', 'maximum', 'default']);

const regexCache = new Map<string, RegExp>();
// Patterns come only from this server's own tool definitions (tools.ts), never from callers.
// nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
const re = (p: string) => { let r = regexCache.get(p); if (!r) { r = new RegExp(p, 'u'); regexCache.set(p, r); } return r; };
const typeOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

export function validate(schema: Schema, value: unknown, path = ''): string[] {
  const where = path || '(arguments)';
  const errors: string[] = [];
  switch (schema.type) {
    case 'object': {
      if (typeOf(value) !== 'object') return [`${where} must be an object`];
      const obj = value as Record<string, unknown>;
      const props = schema.properties ?? {};
      for (const k of schema.required ?? []) if (!(k in obj) || obj[k] === undefined) errors.push(`${path ? path + '.' : ''}${k} is required`);
      for (const [k, v] of Object.entries(obj)) {
        const sub = props[k];
        if (!sub) { if (schema.additionalProperties === false) errors.push(`${path ? path + '.' : ''}${k.slice(0, 64)} is not an allowed property`); continue; }
        if (v === undefined) continue;
        errors.push(...validate(sub, v, path ? `${path}.${k}` : k));
      }
      return errors;
    }
    case 'string': {
      if (typeof value !== 'string') return [`${where} must be a string`];
      const len = [...value].length;
      if (schema.minLength !== undefined && len < schema.minLength) errors.push(`${where} must be at least ${schema.minLength} characters`);
      if (schema.maxLength !== undefined && len > schema.maxLength) errors.push(`${where} must be at most ${schema.maxLength} characters`);
      if (schema.pattern !== undefined && !re(schema.pattern).test(value)) errors.push(`${where} has an invalid format`);
      break;
    }
    case 'integer':
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return [`${where} must be a ${schema.type}`];
      if (schema.type === 'integer' && !Number.isInteger(value)) return [`${where} must be an integer`];
      if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${where} must be >= ${schema.minimum}`);
      if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${where} must be <= ${schema.maximum}`);
      break;
    }
    case 'boolean':
      if (typeof value !== 'boolean') return [`${where} must be a boolean`];
      break;
    default:
      return [`${where}: unsupported schema`];
  }
  if (schema.enum && !schema.enum.includes(value as string | number)) errors.push(`${where} must be one of: ${schema.enum.join(', ')}`);
  return errors;
}
