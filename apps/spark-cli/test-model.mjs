import { createAnthropic } from '@ai-sdk/anthropic';

if (!process.env.SPARK_TEST_MODEL_BASE_URL) {
  console.error("Set SPARK_TEST_MODEL_BASE_URL (and SPARK_API_KEY) to the endpoint you want to test.");
  process.exit(1);
}

const client = createAnthropic({
  apiKey: process.env.SPARK_API_KEY,
  baseURL: process.env.SPARK_TEST_MODEL_BASE_URL,
});

const result = await client('glm-4.7').generateText({
  prompt: 'say hello in 3 words',
});

console.log('Result:', result);
