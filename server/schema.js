// Minimal JSON Schema validator for the keywords Smarto's own schemas use:
// type, const, enum, pattern, minLength, maxLength, minimum, maximum, maxItems, items, properties, required, additionalProperties:false, $ref (#/$defs/...).
// Unknown keywords throw, so a schema can never silently rely on something this validator ignores.
const KNOWN = new Set(['$schema', '$id', 'title', 'description', '$defs', 'type', 'const', 'enum', 'pattern', 'minLength', 'maxLength', 'minimum', 'maximum', 'maxItems', 'items', 'properties', 'required', 'additionalProperties', '$ref']);
const typeOf = v => v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v;
const typeOk = (t, v) => { const a = typeOf(v); return t === a || (t === 'number' && a === 'integer'); };

export function validate(schema, value, { maxErrors = 30 } = {}) {
  const errors = [];
  const walk = (s, v, at) => {
    if (errors.length >= maxErrors) return;
    for (const k of Object.keys(s)) if (!KNOWN.has(k)) throw new Error(`schema keyword not supported: ${k}`);
    if (s.$ref) { const name = s.$ref.replace(/^#\/\$defs\//, ''); if (!schema.$defs?.[name]) throw new Error(`bad $ref ${s.$ref}`); return walk(schema.$defs[name], v, at); }
    const err = m => errors.push(`${at || '/'}: ${m}`);
    if ('const' in s && v !== s.const) return err(`must be ${JSON.stringify(s.const)}`);
    if (s.type && ![].concat(s.type).some(t => typeOk(t, v))) return err(`must be ${[].concat(s.type).join(' or ')}`);
    if (s.enum && !s.enum.includes(v)) return err(`must be one of ${s.enum.join(', ')}`);
    if (typeof v === 'string') {
      if (s.minLength != null && [...v].length < s.minLength) err(`too short`);
      if (s.maxLength != null && [...v].length > s.maxLength) err(`too long (max ${s.maxLength})`);
      if (s.pattern && !new RegExp(s.pattern, 'u').test(v)) err(`does not match ${s.pattern}`);
    }
    if (typeof v === 'number') {
      if (s.minimum != null && v < s.minimum) err(`must be ≥ ${s.minimum}`);
      if (s.maximum != null && v > s.maximum) err(`must be ≤ ${s.maximum}`);
    }
    if (Array.isArray(v)) {
      if (s.maxItems != null && v.length > s.maxItems) err(`too many items (max ${s.maxItems})`);
      if (s.items) v.forEach((x, i) => walk(s.items, x, `${at}/${i}`));
    }
    if (typeOf(v) === 'object') {
      for (const r of s.required || []) if (!(r in v)) err(`missing "${r}"`);
      for (const [k, x] of Object.entries(v)) {
        if (s.properties?.[k]) walk(s.properties[k], x, `${at}/${k}`);
        else if (s.additionalProperties === false) err(`unknown field "${k}"`);
      }
    }
  };
  walk(schema, value, '');
  return errors;
}
