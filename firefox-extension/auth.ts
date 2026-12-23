function buf2hex(buffer: ArrayBuffer) {
  return Array.from(new Uint8Array(buffer))
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
}

function hex2buf(hex: string) {
  return Uint8Array.from(hex.match(/../g) ?? [], (byte) => parseInt(byte, 16));
}

async function importKey(
  secretKey: string,
  usage: "sign" | "verify"
): Promise<CryptoKey> {
  if (secretKey.length === 0) {
    throw new Error("Secret key is empty");
  }

  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secretKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [usage]
  );
}

export function createNonce(): string {
  return buf2hex(crypto.getRandomValues(new Uint8Array(32)).buffer);
}

export async function getMessageSignature(
  message: string,
  secretKey: string
): Promise<string> {
  const rawSignature = await crypto.subtle.sign(
    { name: "HMAC" },
    await importKey(secretKey, "sign"),
    new TextEncoder().encode(message)
  );

  return buf2hex(rawSignature);
}

export async function verifyMessageSignature(
  message: string,
  signature: unknown,
  secretKey: string
): Promise<boolean> {
  if (typeof signature !== "string" || !/^[a-f0-9]{64}$/.test(signature)) {
    return false;
  }

  return crypto.subtle.verify(
    { name: "HMAC" },
    await importKey(secretKey, "verify"),
    hex2buf(signature),
    new TextEncoder().encode(message)
  );
}
