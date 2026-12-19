export type RemarkableSupportedFormat = "epub" | "pdf";

export interface RemarkableSettings {
  configured: boolean;
  enabled: boolean;
  targetFolder: string;
  lastSentAt: string | null;
  lastError: string | null;
}

export interface PairRemarkablePayload {
  code: string;
}

export interface UpdateRemarkableSettingsPayload {
  enabled?: boolean;
  targetFolder?: string;
}

export interface SendToRemarkablePayload {
  bookId: number;
  fileId?: number;
  targetFolder?: string;
}

export interface SendToRemarkableResult {
  bookId: number;
  fileId: number;
  format: RemarkableSupportedFormat;
  convertedFrom?: string;
  visibleName: string;
  targetFolder: string;
  remoteId: string;
  sentAt: string;
}

export interface RemarkableFolder {
  id: string;
  visibleName: string;
  path: string;
}

export interface RemarkableConnectionTestResult {
  ok: boolean;
  message?: string;
}
