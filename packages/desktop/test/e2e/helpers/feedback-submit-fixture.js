import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { FeedbackSubmitForm } from "@/feedback/FeedbackSubmitForm.js";
import { useFeedbackStore } from "@/feedback/feedbackStore.js";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { RemoteConnectionConnectingStep } from "@/remote-connection/RemoteConnectionConnectingStep.js";
import {
  getFeedbackSubmissionJob,
  getFeedbackSubmissionJobsSnapshot,
} from "@/feedback/feedbackSubmissionJob.js";
import { TabStoreProvider } from "@/store/TabStoreProvider.js";
import { SparkIntlProvider } from "@/i18n/IntlProvider.js";

// Used only for the isolated window: the real form/helper/job calls the in-memory service, creating no real ticket and reading no local logs.
const calls = { create: 0, prepare: 0, upload: [], cleanup: 0 };
const createInputs = [];
let rejectNextCreate = false;
const feedbackService = {
  getDeviceSnapshot: async () => ({}),
  create: async (input) => {
    createInputs.push(structuredClone(input));
    calls.create += 1;
    if (rejectNextCreate) {
      rejectNextCreate = false;
      throw new Error("E2E_FEEDBACK_CREATE_FAILED");
    }
    return { id: `E2E_FEEDBACK_${calls.create}` };
  },
  prepareCompactLogArchive: async () => {
    calls.prepare += 1;
    return { path: "E2E_SYNTHETIC_LOG.zip", size: 4 };
  },
  uploadAttachmentWithProgress: async (_id, kind) => {
    calls.upload.push(kind);
    return {};
  },
  cleanupPreparedLogArchive: async () => {
    calls.cleanup += 1;
  },
  onDynamicUploadProgress: () => () => ({ dispose() {} }),
  cancelCreate: async () => {},
};
const container = document.createElement("main");
document.body.append(container);
const root = createRoot(container);
let generation = 0;
function FixtureContent({ submissionJobId }) {
  const draft = useFeedbackStore((state) => state.submitDraft);
  const kind = new URLSearchParams(window.location.hash.slice(1)).get("remoteKind");
  // Enter the form through the real connect feedback button, preventing only the form defaults from being verified while the entry draft's coverage is missed.
  if (kind && !draft && !submissionJobId) {
    return createElement(RemoteConnectionConnectingStep, {
      kind,
      loading: false,
      errorMessage: "E2E_REMOTE_FEEDBACK_FAILED",
      logs: [
        { id: "1", level: "error", message: "E2E_REMOTE_CONNECTION_LOG", timestamp: "12:00:00" },
      ],
      onBack() {},
      onRetry() {},
    });
  }
  return createElement(FeedbackSubmitForm, {
    feedbackService,
    platform: {},
    submissionJobId,
    initialDraft: draft ?? undefined,
    onSubmitted() {
      if (kind) useFeedbackStore.getState().close();
    },
    onViewTickets() {},
    onCancel() {},
  });
}

function mount(submissionJobId) {
  root.render(
    createElement(
      SparkIntlProvider,
      { initialLocale: "en-US" },
      createElement(
        TabStoreProvider,
        null,
        createElement(
          PlatformProvider,
          { platform: {} },
          createElement(FixtureContent, { key: ++generation, submissionJobId }),
        ),
      ),
    ),
  );
}
const fixture = {
  failNextCreate() {
    rejectNextCreate = true;
  },
  restore(jobId) {
    mount(jobId);
  },
  snapshot() {
    return {
      calls,
      createInputs,
      jobs: getFeedbackSubmissionJobsSnapshot().map((state) => ({
        id: state.id,
        status: state.status,
        includeLogs: getFeedbackSubmissionJob(state.id)?.formDraft.includeLogs,
      })),
    };
  },
};
window.feedbackSubmitFixture = fixture;
mount();
