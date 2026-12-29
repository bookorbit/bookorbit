import type {
  ReadAloudDecisions,
  ReadAloudErrorCode,
  ReadAloudGranularity,
  ReadAloudJobEventLevel,
  ReadAloudModel,
  ReadAloudStageDetail,
  ReadAloudWorkerStage,
} from "@bookorbit/types";
import type { ResolvedCtcDevice } from "./accelerator.js";

export type EventData = Record<string, string | number | boolean | null>;

export type SourceFingerprint = {
  path: string;
  size: number;
  mtimeMs: number;
};

/** Everything the runner needs for one run. Paths are already resolved and checked by the control process. */
export type RunnerJob = {
  jobId: string;
  attempt: number;
  workDir: string;
  /**
   * Scratch space for unpacked working copies. It sits under READ_ALOUD_TMP_DIR, not in the job folder:
   * on a network share, a folder whose files were just closed can fail to delete (ENOTEMPTY).
   */
  scratchDir: string;
  epub: SourceFingerprint;
  audio: SourceFingerprint[];
  language: string;
  granularity: ReadAloudGranularity;
  model: ReadAloudModel;
  maxOutputBytes: number;
  decisions: ReadAloudDecisions;
  resumeFrom: ReadAloudWorkerStage | null;
  /** Leave the narration out of the output EPUB; only its timings are wanted. */
  omitAudio: boolean;
  device: ResolvedCtcDevice;
  dtype: "fp32" | "fp16" | null;
  batchSize: number | null;
  /** When set, emissions are computed by this server instead of in the runner. */
  ctcServer: CtcServer | null;
  /** Absolute folders replaced by placeholders in event messages and logs. */
  redactions: Redaction[];
};

export type Redaction = { path: string; placeholder: string };

/** A ghost-story emission server (`ghost-story serve`) that computes CTC emissions for this worker. */
export type CtcServer = { url: string; apiKey: string | null };

export type ControlToRunner = { type: "start"; job: RunnerJob } | { type: "cancel" };

export type RunnerToControl =
  | {
      type: "progress";
      stage: ReadAloudWorkerStage;
      overall: number;
      stageFraction: number;
      detail: ReadAloudStageDetail | null;
    }
  | {
      type: "event";
      level: Exclude<ReadAloudJobEventLevel, "error">;
      stage: ReadAloudWorkerStage | null;
      code: string;
      message: string;
      data: EventData | null;
    }
  | { type: "done"; outputBytes: number }
  | { type: "failed"; code: ReadAloudErrorCode; message: string };

export const MAX_EVENT_MESSAGE_LENGTH = 500;
