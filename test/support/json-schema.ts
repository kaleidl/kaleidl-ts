/**
 * A small JSON Schema 2020-12 validator for the MCP tests
 * (kaleidl/kaleidl-ts#162): validates real `tools/call` outputs against
 * each tool's `outputSchema` without adding a dependency (the package
 * keeps its dependency surface small — AGENTS.md, Dependencies).
 *
 * Supports the keywords the output schemas use: `type` (a type name or
 * a union array), `properties`, `required`, `additionalProperties`
 * (boolean or schema), `items`, `enum`, `const`, `minimum`, `maximum`,
 * `minLength`, `maxLength`, `minItems` and `maxItems`. Annotation
 * keywords (`$schema`, `title`, `description`, `$comment`, `default`)
 * are ignored. Any other keyword is reported as an error, so a schema
 * cannot silently fall outside what is checked here; schema keyword
 * shapes are validated the same way.
 */
import { isDeepStrictEqual } from "node:util";

const ANNOTATION_KEYWORDS = new Set([
  "$schema",
  "title",
  "description",
  "$comment",
  "default",
]);

const VALIDATION_KEYWORDS = new Set([
  "type",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "const",
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
]);

const TYPE_NAMES = new Set([
  "object",
  "array",
  "string",
  "integer",
  "number",
  "boolean",
  "null",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function jsonTypeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function matchesType(type: string, value: unknown): boolean {
  switch (type) {
    case "object":
      return isPlainObject(value);
    case "array":
      return Array.isArray(value);
    case "string":
      return typeof value === "string";
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    default:
      return false;
  }
}

function isNonNegativeInteger(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function checkSchemaShape(schema: unknown, path: string, errors: string[]): void {
  if (typeof schema === "boolean") return;
  if (!isPlainObject(schema)) {
    errors.push(`${path}: schema must be an object or a boolean`);
    return;
  }
  for (const key of Object.keys(schema)) {
    if (!ANNOTATION_KEYWORDS.has(key) && !VALIDATION_KEYWORDS.has(key)) {
      errors.push(`${path}: unsupported JSON Schema keyword ${JSON.stringify(key)}`);
    }
  }
  if (schema.$schema !== undefined && typeof schema.$schema !== "string") {
    errors.push(`${path}: "$schema" must be a string`);
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (
      types.length === 0 ||
      types.some((type) => typeof type !== "string" || !TYPE_NAMES.has(type))
    ) {
      errors.push(
        `${path}: "type" must be a JSON Schema type name or a non-empty array of them`,
      );
    }
  }
  if (schema.enum !== undefined) {
    if (!Array.isArray(schema.enum) || schema.enum.length === 0) {
      errors.push(`${path}: "enum" must be a non-empty array`);
    }
  }
  for (const key of ["minimum", "maximum"]) {
    if (
      schema[key] !== undefined &&
      (typeof schema[key] !== "number" || !Number.isFinite(schema[key]))
    ) {
      errors.push(`${path}: ${JSON.stringify(key)} must be a finite number`);
    }
  }
  for (const key of ["minLength", "maxLength", "minItems", "maxItems"]) {
    if (schema[key] !== undefined && !isNonNegativeInteger(schema[key])) {
      errors.push(`${path}: ${JSON.stringify(key)} must be a non-negative integer`);
    }
  }
  if (schema.properties !== undefined) {
    if (!isPlainObject(schema.properties)) {
      errors.push(`${path}: "properties" must be an object`);
    } else {
      for (const [key, subschema] of Object.entries(schema.properties)) {
        checkSchemaShape(subschema, `${path}.properties.${key}`, errors);
      }
    }
  }
  if (schema.required !== undefined) {
    if (
      !Array.isArray(schema.required) ||
      schema.required.some((name) => typeof name !== "string")
    ) {
      errors.push(`${path}: "required" must be an array of strings`);
    }
  }
  if (schema.additionalProperties !== undefined) {
    if (
      typeof schema.additionalProperties !== "boolean" &&
      !isPlainObject(schema.additionalProperties)
    ) {
      errors.push(`${path}: "additionalProperties" must be a boolean or a schema`);
    } else if (typeof schema.additionalProperties !== "boolean") {
      checkSchemaShape(schema.additionalProperties, `${path}.additionalProperties`, errors);
    }
  }
  if (schema.items !== undefined) {
    if (!isPlainObject(schema.items) && typeof schema.items !== "boolean") {
      errors.push(`${path}: "items" must be a schema (tuple items are not supported)`);
    } else {
      checkSchemaShape(schema.items, `${path}.items`, errors);
    }
  }
}

function checkValue(
  schema: unknown,
  value: unknown,
  path: string,
  errors: string[],
): void {
  if (typeof schema === "boolean") {
    if (!schema) errors.push(`${path}: rejected by false schema`);
    return;
  }
  const record = schema as Record<string, unknown>;
  if (record.type !== undefined) {
    const types = Array.isArray(record.type)
      ? (record.type as string[])
      : [record.type as string];
    if (!types.some((type) => matchesType(type, value))) {
      errors.push(
        `${path}: expected type ${JSON.stringify(record.type)}, got ${jsonTypeOf(value)}`,
      );
      return;
    }
  }
  if (record.enum !== undefined) {
    if (!(record.enum as unknown[]).some((candidate) => isDeepStrictEqual(candidate, value))) {
      errors.push(`${path}: value is not one of ${JSON.stringify(record.enum)}`);
    }
  }
  if (
    Object.prototype.hasOwnProperty.call(record, "const") &&
    !isDeepStrictEqual(record.const, value)
  ) {
    errors.push(`${path}: value is not equal to const ${JSON.stringify(record.const)}`);
  }
  if (typeof value === "string") {
    if (typeof record.minLength === "number" && value.length < record.minLength) {
      errors.push(`${path}: string is shorter than minLength ${record.minLength}`);
    }
    if (typeof record.maxLength === "number" && value.length > record.maxLength) {
      errors.push(`${path}: string is longer than maxLength ${record.maxLength}`);
    }
  }
  if (typeof value === "number") {
    if (typeof record.minimum === "number" && value < record.minimum) {
      errors.push(`${path}: number ${value} is less than minimum ${record.minimum}`);
    }
    if (typeof record.maximum === "number" && value > record.maximum) {
      errors.push(`${path}: number ${value} is greater than maximum ${record.maximum}`);
    }
  }
  if (Array.isArray(value)) {
    if (typeof record.minItems === "number" && value.length < record.minItems) {
      errors.push(`${path}: array is shorter than minItems ${record.minItems}`);
    }
    if (typeof record.maxItems === "number" && value.length > record.maxItems) {
      errors.push(`${path}: array is longer than maxItems ${record.maxItems}`);
    }
    if (record.items !== undefined) {
      value.forEach((item, index) => {
        checkValue(record.items, item, `${path}[${index}]`, errors);
      });
    }
  }
  if (isPlainObject(value)) {
    const properties = (record.properties ?? {}) as Record<string, unknown>;
    if (Array.isArray(record.required)) {
      for (const name of record.required as string[]) {
        if (!Object.prototype.hasOwnProperty.call(value, name)) {
          errors.push(`${path}: missing required property ${JSON.stringify(name)}`);
        }
      }
    }
    for (const [key, subschema] of Object.entries(properties)) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        checkValue(subschema, value[key], `${path}.${key}`, errors);
      }
    }
    if (record.additionalProperties !== undefined) {
      const extra = Object.keys(value).filter(
        (key) => !Object.prototype.hasOwnProperty.call(properties, key),
      );
      if (record.additionalProperties === false) {
        for (const key of extra) {
          errors.push(`${path}: unexpected property ${JSON.stringify(key)}`);
        }
      } else if (record.additionalProperties !== true) {
        for (const key of extra) {
          checkValue(
            record.additionalProperties,
            value[key],
            `${path}.${key}`,
            errors,
          );
        }
      }
    }
  }
}

/** Validates `value` against the JSON Schema `schema`; returns the list
 * of validation errors (empty when the value conforms and the schema is
 * well-formed). */
export function validateJsonSchema(schema: unknown, value: unknown): string[] {
  const errors = validateJsonSchemaDefinition(schema);
  if (errors.length > 0) return errors;
  checkValue(schema, value, "$", errors);
  return errors;
}

/** Checks that `schema` is well-formed for the keyword subset this
 * validator implements (no instance value needed). */
export function validateJsonSchemaDefinition(schema: unknown): string[] {
  const errors: string[] = [];
  checkSchemaShape(schema, "#", errors);
  return errors;
}
