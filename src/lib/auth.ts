const encoder = new TextEncoder();

async function sha256(value: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return new Uint8Array(digest);
}

export async function isMaintainerRequest(
  providedHeader: string | undefined,
  expectedSecret: string | undefined,
): Promise<boolean> {
  if (!providedHeader || !expectedSecret) {
    return false;
  }

  const provided = providedHeader.trim();
  const expected = expectedSecret.trim();
  if (!provided || !expected) {
    return false;
  }

  const [providedHash, expectedHash] = await Promise.all([sha256(provided), sha256(expected)]);
  let diff = 0;
  for (let i = 0; i < expectedHash.length; i++) {
    diff |= (providedHash[i] ?? 0) ^ (expectedHash[i] ?? 0);
  }
  return diff === 0;
}
