import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, verify } from 'crypto';

/** The browser's half of Web Push, from the text of RFC 8188, 8291 and 8292 and with nothing of `web-push`. */
export function startBrowser() {
  const curve = createECDH('prime256v1');
  curve.generateKeys();
  const auth = randomBytes(16);
  return {
    keys: { p256dh: curve.getPublicKey('base64url'), auth: auth.toString('base64url') },
    /** The text in a message, or an error when it was not made for this browser. */
    read(body: Buffer): string {
      const salt = body.subarray(0, 16);
      const senderKey = body.subarray(21, 21 + body[20]);
      const sealed = body.subarray(21 + body[20]);
      const shared = hkdf(auth, curve.computeSecret(senderKey), Buffer.concat([Buffer.from('WebPush: info\0'), curve.getPublicKey(), senderKey]), 32);
      const key = hkdf(salt, shared, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
      const nonce = hkdf(salt, shared, Buffer.from('Content-Encoding: nonce\0'), 12);
      const cipher = createDecipheriv('aes-128-gcm', key, nonce);
      cipher.setAuthTag(sealed.subarray(-16));
      const padded = Buffer.concat([cipher.update(sealed.subarray(0, -16)), cipher.final()]);
      const end = padded.lastIndexOf(2);
      if (end < 0 || padded.subarray(end + 1).some((byte) => byte !== 0)) throw new Error('This is not the last record');
      return padded.subarray(0, end).toString('utf8');
    },
  };
}

function hkdf(salt: Buffer, secret: Buffer, info: Buffer, length: number): Buffer {
  const extracted = createHmac('sha256', salt).update(secret).digest();
  return createHmac('sha256', extracted)
    .update(Buffer.concat([info, Buffer.from([1])]))
    .digest()
    .subarray(0, length);
}

/** Who a push service is told the message is from. Throws when the signature is not the one of the key. */
export function readSignature(authorization: string | undefined): { key: string; claims: { aud: string; exp: number; sub: string } } {
  const [, token = '', key = ''] = /^vapid t=([^,]+), k=(.+)$/.exec(authorization ?? '') ?? [];
  const [head, claims, signature] = token.split('.');
  const point = Buffer.from(key, 'base64url');
  const publicKey = createPublicKey({
    format: 'jwk',
    key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') },
  });
  const signed = verify(
    'sha256',
    Buffer.from(`${head}.${claims}`),
    { key: publicKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(signature, 'base64url'),
  );
  if (!signed) throw new Error('The signature does not belong to the key');
  return { key, claims: JSON.parse(Buffer.from(claims, 'base64url').toString()) as { aud: string; exp: number; sub: string } };
}
