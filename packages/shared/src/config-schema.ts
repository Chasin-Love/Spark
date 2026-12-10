import type { z } from "zod";

/** Each field keeps its original schema, deriving only the defaults/null needed for coverage; nested structures are derived explicitly by the caller. */
export function sparseShape<T extends Record<string, z.ZodType>>(shape: T) {
  return Object.fromEntries(
    Object.entries(shape).map(([key, schema]) => [key, schema.nullable().optional()]),
  ) as { [K in keyof T]: z.ZodOptional<z.ZodNullable<T[K]>> };
}
