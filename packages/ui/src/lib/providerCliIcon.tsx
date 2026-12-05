import type { SparkProvider } from "@spark/shared";
import { GlmMonochromeIcon } from "@/components/ui/GlmMonochromeIcon.js";

export function renderProviderCliIcon(_provider: SparkProvider = "glm", className?: string) {
  // Only the glm provider remains; keep the original logo outline and only gray-white it.
  // The earlier wireframing was "purer black and white" but hurt brand recognition too much;
  // with a uniform filter, the page still shows the original logo while the colors stay more restrained.
  return <GlmMonochromeIcon className={className} />;
}
