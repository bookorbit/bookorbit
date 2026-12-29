/** The package brings no types. Only what is used here. */
declare module 'web-push' {
  export interface PushSubscription {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  }

  export interface RequestOptions {
    vapidDetails: { subject: string; publicKey: string; privateKey: string };
    /** In seconds. */
    TTL: number;
    contentEncoding: 'aes128gcm';
    topic?: string;
  }

  export function generateRequestDetails(
    subscription: PushSubscription,
    payload: string,
    options: RequestOptions,
  ): { method: 'POST'; headers: Record<string, string | number>; body: Buffer; endpoint: string };
}
