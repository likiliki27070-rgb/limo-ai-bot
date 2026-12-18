import crypto from "node:crypto";

const UPI_VPA_REGEX = /^[a-zA-Z0-9._-]{2,255}@[a-zA-Z]{2,64}$/;

export const DEFAULT_UPI_ID: string | null =
  process.env.LIMO_DEFAULT_UPI_ID?.trim() || null;

export function isValidUpiVpa(vpa: string): boolean {
  return UPI_VPA_REGEX.test(vpa.trim());
}

export function normalizeUpiVpa(vpa: string): string {
  const clean = vpa.trim().toLowerCase();
  if (!isValidUpiVpa(clean)) {
    throw new Error(
      `Invalid UPI VPA format "${vpa}". Expected format like name@bank.`
    );
  }
  return clean;
}

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function getMasterKeyBytes(): Buffer {
  const configured = process.env.LIMO_VAULT_MASTER_KEY;
  if (!configured || configured.trim().length < 16) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "LIMO_VAULT_MASTER_KEY must be configured with at least 16 characters in production."
      );
    }
    // Development/test ephemeral fallback derived from process secret if unset locally
    return crypto
      .createHash("sha256")
      .update(process.env.NEXT_PUBLIC_SUPABASE_URL || "limo-local-dev-vault")
      .digest();
  }

  const trimmed = configured.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  return crypto.createHash("sha256").update(trimmed, "utf8").digest();
}

function deriveUserVaultKey(userId: string): Buffer {
  const master = getMasterKeyBytes();
  return Buffer.from(
    crypto.hkdfSync(
      "sha256",
      master,
      Buffer.from(`limo-vault:${userId}`, "utf8"),
      Buffer.from("aes-256-gcm-v1", "utf8"),
      32
    )
  );
}

export interface EncryptedVaultBlob {
  encryptedSecret: string;
  iv: string;
  authTag: string;
  keyHint: string;
}

export function buildKeyHint(secret: string): string {
  const clean = secret.trim();
  if (clean.length <= 8) {
    return `${clean.slice(0, 2)}••••`;
  }
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

export function encryptVaultSecret(
  userId: string,
  plaintextSecret: string
): EncryptedVaultBlob {
  const clean = plaintextSecret.trim();
  if (!clean) {
    throw new Error("Credential secret cannot be empty.");
  }
  const key = deriveUserVaultKey(userId);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(userId, "utf8"));
  const encrypted = Buffer.concat([
    cipher.update(clean, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return {
    encryptedSecret: encrypted.toString("base64"),
    iv: iv.toString("base64"),
    authTag: authTag.toString("base64"),
    keyHint: buildKeyHint(clean),
  };
}

export function decryptVaultSecret(
  userId: string,
  blob: { encrypted_secret: string; iv: string; auth_tag: string }
): string {
  const key = deriveUserVaultKey(userId);
  const iv = Buffer.from(blob.iv, "base64");
  const authTag = Buffer.from(blob.auth_tag, "base64");
  const ciphertext = Buffer.from(blob.encrypted_secret, "base64");

  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.from(userId, "utf8"));
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}
