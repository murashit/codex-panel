import { definedProp } from "../../../../domain/objects/optional-properties";
import type { PendingMcpElicitationField, PendingMcpElicitationOption } from "../../domain/pending-requests/model";
import { asRecordOrNull, nonEmptyString, nullableString } from "../value-readers";

export function decodeElicitationFields(schema: unknown): PendingMcpElicitationField[] | null {
  const record = asRecordOrNull(schema);
  const properties = asRecordOrNull(record?.["properties"]);
  if (record?.["type"] !== "object" || !properties) return null;
  const required = new Set(
    Array.isArray(record["required"]) ? record["required"].filter((item): item is string => typeof item === "string") : [],
  );
  if ([...required].some((id) => !Object.hasOwn(properties, id))) return null;
  const fields: PendingMcpElicitationField[] = [];
  for (const [id, fieldSchema] of Object.entries(properties)) {
    const field = decodeField(id, fieldSchema, required.has(id));
    if (!field) return null;
    fields.push(field);
  }
  return fields;
}

function decodeField(id: string, value: unknown, required: boolean): PendingMcpElicitationField | null {
  const schema = asRecordOrNull(value);
  if (!schema) return null;
  const base = { id, required, title: nonEmptyString(schema["title"]) ?? id, description: nonEmptyString(schema["description"]) };
  const valueType = schema["type"];
  switch (valueType) {
    case "boolean":
      return { ...base, type: valueType, value: schema["default"] === true };
    case "number":
    case "integer": {
      const bounds = optionalBounds(schema, "minimum", "maximum", optionalMcpNumber);
      const value = optionalMcpNumber(schema["default"]);
      return bounds && { ...base, ...bounds, type: valueType, value: value == null ? "" : String(value) };
    }
    case "array":
      return multiSelectField(base, schema);
    case "string":
      return stringField(base, schema);
    default:
      return null;
  }
}

type FieldBase = Pick<PendingMcpElicitationField, "id" | "title" | "description" | "required">;

function multiSelectField(base: FieldBase, schema: Record<string, unknown>): PendingMcpElicitationField | null {
  const bounds = optionalBounds(schema, "minItems", "maxItems", optionalMcpCardinality);
  const items = asRecordOrNull(schema["items"]);
  const options = selectOptions(items?.["anyOf"], items?.["enum"]);
  if (!bounds || !options || (base.required && !options.length && (bounds.minItems ?? 0n) > 0n)) return null;
  const allowed = new Set(options.map((option) => option.value));
  const defaults = schema["default"];
  const value = Array.isArray(defaults)
    ? [...new Set(defaults.filter((item): item is string => typeof item === "string" && allowed.has(item)))]
    : [];
  return { ...base, ...bounds, type: "multi-select", options, value };
}

function stringField(base: FieldBase, schema: Record<string, unknown>): PendingMcpElicitationField | null {
  const bounds = optionalBounds(schema, "minLength", "maxLength", optionalMcpLength);
  if (!bounds) return null;
  const value = nullableString(schema["default"]);
  if (schema["oneOf"] === undefined && schema["enum"] === undefined) return { ...base, ...bounds, type: "string", value: value ?? "" };
  const options = selectOptions(schema["oneOf"], schema["enum"]);
  if (!options || (base.required && !options.length)) return null;
  return { ...base, ...bounds, type: "single-select", options, value: options.some((option) => option.value === value) ? value : null };
}

function optionalBounds<Key extends string, Value>(
  schema: Record<string, unknown>,
  lower: Key,
  upper: Key,
  decode: (value: unknown) => Value | undefined | null,
) {
  const minimum = decode(schema[lower]);
  const maximum = decode(schema[upper]);
  if (minimum === null || maximum === null) return null;
  return { ...definedProp(lower, minimum), ...definedProp(upper, maximum) };
}

function optionalMcpNumber(value: unknown): number | undefined | null {
  if (value === undefined) return undefined;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function optionalMcpLength(value: unknown): number | undefined | null {
  if (value === undefined) return undefined;
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function optionalMcpCardinality(value: unknown): bigint | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value === "bigint") return value >= 0n ? value : null;
  // JSON transport supplies numbers even though the generated Rust u64 binding is bigint.
  const count = optionalMcpLength(value);
  return count === null || count === undefined ? count : BigInt(count);
}

function selectOptions(choices: unknown, enumValues: unknown): PendingMcpElicitationOption[] | null {
  if (choices !== undefined) {
    if (!Array.isArray(choices) || choices.length === 0) return null;
    const options: PendingMcpElicitationOption[] = [];
    for (const choice of choices) {
      const option = selectOption(choice);
      if (!option) return null;
      options.push(option);
    }
    return options;
  }
  if (!Array.isArray(enumValues) || !enumValues.every((value): value is string => typeof value === "string")) return null;
  return enumValues.map((value) => ({ value, label: value }));
}

function selectOption(value: unknown): PendingMcpElicitationOption | null {
  const record = asRecordOrNull(value);
  const optionValue = nullableString(record?.["const"]);
  if (optionValue === null) return null;
  return { value: optionValue, label: nonEmptyString(record?.["title"]) ?? optionValue };
}
