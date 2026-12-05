import { readFile } from "node:fs/promises";
import { clearAppData } from "#e2e/helpers/desktop-app";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";
import { registerMentionSelectionCases } from "#e2e/helpers/mention-selection-cases";

// E2E_MENTION_SELECTION: edits the draft only; sends no prompt, so no synthetic provider response is needed.
describe("mention selection and canonical clipboard", () => {
  before(async () => {
    await prepareV4ConversationE2E();
    await assertNoProviderRequests();
  });
  afterEach(async () => {
    await assertNoProviderRequests();
  });
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });
  registerMentionSelectionCases();
});

async function assertNoProviderRequests() {
  const capturePath = process.env.E2E_PROVIDER_CAPTURE_PATH?.trim();
  if (!capturePath)
    throw new Error("Provider capture path is required for the no-request assertion");
  // A missing forensic file must not be treated as zero requests, otherwise fixture isolation could pass falsely.
  const capture = JSON.parse(await readFile(capturePath, "utf8"));
  expect(capture.records).toEqual([]);
}
