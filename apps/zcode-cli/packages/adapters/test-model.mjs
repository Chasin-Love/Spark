import { createAnthropic } from "@ai-sdk/anthropic";
import { generateText } from "ai";

if (!process.env.SPARK_TEST_MODEL_BASE_URL) {
  console.error("Set SPARK_TEST_MODEL_BASE_URL (and SPARK_API_KEY) to the endpoint you want to test.");
  process.exit(1);
}

const client = createAnthropic({
  apiKey: process.env.SPARK_API_KEY,
  baseURL: process.env.SPARK_TEST_MODEL_BASE_URL,
});

const result = await generateText({
  model: client("glm-4"),
  prompt: "say hello in 3 words",
});

console.log("Result:", result);
