import type { PrismaClient } from "@prisma/client";
import { createCipheriv, createDecipheriv, randomBytes } from "crypto";

// A stored token is "enc:v1:" and the base64 of a 12-byte IV, a 16-byte tag and the AES-256-GCM text
const PREFIX = "enc:v1:";

export function encryptionKey() {
  const key = process.env.TOKEN_ENCRYPTION_KEY ?? "";
  if (!/^[0-9a-f]{64}$/i.test(key)) {
    throw new Error(
      "TOKEN_ENCRYPTION_KEY must be 64 hex characters, for example from openssl rand -hex 32"
    );
  }
  return Buffer.from(key, "hex");
}

export function encryptToken(token: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const text = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return (
    PREFIX + Buffer.concat([iv, cipher.getAuthTag(), text]).toString("base64")
  );
}

/** Gives a value stored before encryption back as it is. */
export function decryptToken(stored: string): string {
  if (!stored.startsWith(PREFIX)) return stored;
  const bytes = Buffer.from(stored.slice(PREFIX.length), "base64");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    encryptionKey(),
    bytes.subarray(0, 12),
    { authTagLength: 16 }
  );
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([
    decipher.update(bytes.subarray(28)),
    decipher.final(),
  ]).toString("utf8");
}

type Row = Record<string, unknown>;

function encryptTokens(row: Row): Row {
  const encrypted = { ...row };
  for (const field of ["accessToken", "refreshToken"]) {
    // an update may also say { set: value }
    const value = (row[field] as { set?: unknown } | null)?.set ?? row[field];
    if (typeof value === "string") encrypted[field] = encryptToken(value);
  }
  return encrypted;
}

/**
 * The client with the tokens of connected calendar accounts (for CalDAV the access token is the password)
 * encrypted in the database when TOKEN_ENCRYPTION_KEY is set, and decrypted wherever they are read, also
 * through another record (include: { account: true }).
 *
 * shortcut: an account written inside another record's write (user.update({ data: { connectedAccounts } }))
 * is stored as given, walk those writes too once something writes that way.
 */
export function withEncryptedTokens(client: PrismaClient): PrismaClient {
  return client.$extends({
    query: {
      connectedAccount: {
        $allOperations({ args, query }) {
          if (!process.env.TOKEN_ENCRYPTION_KEY) return query(args);
          const stored = { ...args } as Record<string, Row | Row[]>;
          for (const part of ["data", "create", "update"]) {
            const rows = stored[part];
            if (!rows) continue;
            stored[part] = Array.isArray(rows)
              ? rows.map(encryptTokens)
              : encryptTokens(rows);
          }
          return query(stored as typeof args);
        },
      },
    },
    result: {
      connectedAccount: {
        accessToken: {
          needs: { accessToken: true },
          compute: ({ accessToken }) => decryptToken(accessToken),
        },
        refreshToken: {
          needs: { refreshToken: true },
          compute: ({ refreshToken }) =>
            refreshToken && decryptToken(refreshToken),
        },
      },
    },
    // both fields keep their types, so the client keeps its own
  }) as unknown as PrismaClient;
}
