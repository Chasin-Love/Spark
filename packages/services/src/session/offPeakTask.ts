import type {
  OffPeakCodingPlanSupport,
  OffPeakTaskCreateResult,
  OffPeakTakeNumberAvailability,
  SparkOffPeakTask,
  SparkOffPeakTaskCreateParams,
  ModelSelection,
} from "@spark/shared";
import { ServiceChannels } from "@spark/shared";
import { createServiceDescriptor } from "../descriptors.js";

// Off-peak task management service channel (not shared with the automation service surface).
// The renderer connects directly via ProxyChannel (same paradigm as codingPlanSubscription);
// polling/ticket-taking/settling are driven inside the service, not exposed to the renderer.

export interface OffPeakUpdateTaskParams {
  title?: string;
  prompt?: string;
  permissionMode?: string;
  /** undefined = no change; an Off-Peak Submission is not allowed to be cleared to follow-default. */
  modelSelection?: ModelSelection | null;
}

export interface IOffPeakTaskService {
  /** Redacted support snapshot of the current selected provider/connection; secrets never cross renderer RPC. */
  getCodingPlanSupport(): Promise<OffPeakCodingPlanSupport>;
  /** Instant snapshot of the server-side ticket quota; only controls the creation entry, POST /ticket remains the final admission authority. */
  getTakeNumberAvailability(): Promise<OffPeakTakeNumberAvailability>;
  /** Create = take a ticket (persist only on success); failure returns a stable classification, never a raw error across RPC. */
  createTask(params: SparkOffPeakTaskCreateParams): Promise<OffPeakTaskCreateResult>;
  cancelTask(offPeakTaskId: string): Promise<SparkOffPeakTask | null>;
  pauseTask(offPeakTaskId: string): Promise<SparkOffPeakTask | null>;
  continueTask(offPeakTaskId: string): Promise<SparkOffPeakTask | null>;
  deleteTask(offPeakTaskId: string): Promise<void>;
  /** Only hide the local History row; task/session/execution fields are not deleted. */
  deleteHistory(offPeakTaskId: string): Promise<SparkOffPeakTask | null>;
  updateTask(
    offPeakTaskId: string,
    params: OffPeakUpdateTaskParams,
  ): Promise<SparkOffPeakTask | null>;
  list(): Promise<SparkOffPeakTask[]>;
  get(offPeakTaskId: string): Promise<SparkOffPeakTask | null>;
}

export const IOffPeakTaskService = createServiceDescriptor<IOffPeakTaskService>(
  ServiceChannels.OffPeakTask,
);
