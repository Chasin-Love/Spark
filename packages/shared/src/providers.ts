import { z } from "zod";

/**
 * The single source of truth for Spark agent providers.
 *
 * The type SparkProvider and the runtime schema sparkProviderSchema are both derived from here,
 * to avoid inline z.enum([...]) copies elsewhere drifting as providers are added/removed.
 * This module depends only on zod (a leaf), and can be referenced acyclically by validation / zcode-protocol and so on.
 */
export const SPARK_PROVIDERS = ["glm"] as const;

export const sparkProviderSchema = z.enum(SPARK_PROVIDERS);

export type SparkProvider = (typeof SPARK_PROVIDERS)[number];
