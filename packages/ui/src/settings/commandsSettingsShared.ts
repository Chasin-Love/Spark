import {
  SPARK_AGENT_PROVIDER,
  SPARK_COMMAND_AGENT_SOURCES,
  type SparkProvider,
  type CommandAgentSource,
} from "@spark/shared";

export const COMMAND_AGENT_SOURCES = [
  ...SPARK_COMMAND_AGENT_SOURCES,
] as const satisfies readonly CommandAgentSource[];

export const COMMAND_AGENT_SOURCE_META: Record<
  CommandAgentSource,
  {
    labelId: string;
    provider: SparkProvider;
    pathHint: string;
  }
> = {
  sparkAgent: {
    labelId: "settings.commands.source.sparkAgent",
    pathHint: "~/.spark/commands",
    provider: SPARK_AGENT_PROVIDER,
  },
};
