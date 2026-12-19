export type RemarkableSupportedFormat = "epub" | "pdf";
export type RemarkableTransportMode = "cloud" | "ssh";

export interface RemarkableSettings {
  configured: boolean;
  cloudConfigured: boolean;
  sshConfigured: boolean;
  transportMode: RemarkableTransportMode;
  enabled: boolean;
  targetFolder: string;
  sshHost: string;
  sshPort: number;
  sshUsername: string;
  sshHasPassword: boolean;
  lastSentAt: string | null;
  lastError: string | null;
}

export interface PairRemarkablePayload {
  code: string;
}

export interface UpdateRemarkableSettingsPayload {
  transportMode?: RemarkableTransportMode;
  enabled?: boolean;
  targetFolder?: string;
  sshHost?: string;
  sshPort?: number;
  sshUsername?: string;
  sshPassword?: string | null;
}

export interface SendToRemarkablePayload {
  bookId: number;
  fileId?: number;
  targetFolder?: string;
  transportMode?: RemarkableTransportMode;
}

export interface SendToRemarkableResult {
  bookId: number;
  fileId: number;
  format: RemarkableSupportedFormat;
  convertedFrom?: string;
  visibleName: string;
  targetFolder: string;
  transportMode: RemarkableTransportMode;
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

export interface RemarkableProgressSyncItem {
  bookId: number;
  fileId: number;
  visibleName: string;
  pageNumber: number;
  totalPages: number | null;
  percentage: number;
  status: "updated" | "superseded" | "skipped";
}

export interface RemarkableProgressSyncResult {
  scannedDocuments: number;
  matchedDocuments: number;
  updatedCount: number;
  skippedCount: number;
  items: RemarkableProgressSyncItem[];
  syncedAt: string;
}
