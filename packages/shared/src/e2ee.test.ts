import { describe, expect, it } from "vitest";
import {
  ARGON2_MAX_ITERATIONS,
  ARGON2_MAX_MEMORY_KIB,
  ARGON2_MIN_ITERATIONS,
  ARGON2_MIN_MEMORY_KIB,
  base64DecodedByteLength,
  decodeBase64Bytes,
  E2EE_BODY_MAX_BYTES,
  E2EE_DEVICE_ID_MAX_LENGTH,
  E2EE_IV_BYTES,
  E2EE_KEY_VERSION_INITIAL,
  E2EE_KEY_VERSION_MAX,
  E2EE_MAX_DOCUMENTS_PER_WORKSPACE,
  E2EE_MAX_UPDATES_PER_DOCUMENT,
  E2EE_SNAPSHOT_MAX_BYTES,
  E2EE_UPDATE_MAX_BYTES,
  E2EE_UPDATES_DEFAULT_LIMIT,
  E2EE_UPDATES_MAX_LIMIT,
  PBKDF2_MAX_ITERATIONS,
  PBKDF2_MIN_ITERATIONS,
  validateAesGcmIv,
  validateBase64,
  validateCreateEncryptionKeyRecordRequest,
  validateE2eeDeviceId,
  validateE2eeDocName,
  validateE2eeDocumentUpdateRequest,
  validateE2eeKeyVersion,
  validateE2eeSeq,
  validateE2eeSnapshotRequest,
  validateE2eeUpdatesQuery,
  validateKdfParams,
  validateUpdateEncryptionKeyRecordRequest,
} from "./e2ee";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const encodeBase64 = (bytes: Uint8Array): string => {
  let out = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const b0 = bytes[index] ?? 0;
    const b1 = bytes[index + 1];
    const b2 = bytes[index + 2];
    const combined = (b0 << 16) | ((b1 ?? 0) << 8) | (b2 ?? 0);
    out += ALPHABET.charAt((combined >> 18) & 63);
    out += ALPHABET.charAt((combined >> 12) & 63);
    out += b1 === undefined ? "=" : ALPHABET.charAt((combined >> 6) & 63);
    out += b2 === undefined ? "=" : ALPHABET.charAt(combined & 63);
  }
  return out;
};

const bytesOfLength = (length: number): Uint8Array =>
  Uint8Array.from({ length }, (_, index) => (index * 31 + 7) % 256);

const base64OfLength = (length: number): string => encodeBase64(bytesOfLength(length));

const oversizedBase64 = (maxBytes: number): string => {
  const byteLength = maxBytes + 1;
  const padding = byteLength % 3 === 0 ? 0 : byteLength % 3 === 1 ? 2 : 1;
  const totalChars = Math.ceil(byteLength / 3) * 4;
  return "A".repeat(totalChars - padding) + "=".repeat(padding);
};

const IV = base64OfLength(E2EE_IV_BYTES);
const WRAPPED_KEY = base64OfLength(48);
const SALT = base64OfLength(16);
const PBKDF2_PARAMS = { algorithm: "PBKDF2-SHA256", iterations: 210_000 } as const;
const ARGON2_PARAMS = {
  algorithm: "Argon2id",
  memoryKiB: 65_536,
  iterations: 3,
  parallelism: 1,
} as const;

const keyMaterial = {
  wrappedAccountKey: WRAPPED_KEY,
  passphraseSalt: SALT,
  passphraseParams: PBKDF2_PARAMS,
  passphraseIv: IV,
  wrappedRecoveryKey: WRAPPED_KEY,
  recoverySalt: SALT,
  recoveryParams: ARGON2_PARAMS,
  recoveryIv: IV,
};

describe("E2EE base64, IV and KDF validation", () => {
  it("accepts strict canonical base64 and rejects malformed or non-canonical input", () => {
    for (const length of [1, 2, 3, 4, 12, 16, 48]) {
      const encoded = base64OfLength(length);
      expect(validateBase64(encoded)).toEqual({ ok: true, value: encoded });
      expect(base64DecodedByteLength(encoded)).toBe(length);
      expect(Array.from(decodeBase64Bytes(encoded))).toEqual(Array.from(bytesOfLength(length)));
    }

    for (const invalid of [
      "",
      "not base64!",
      "AA",
      "AAA",
      "AAAAA",
      "AB==",
      "AAB=",
      "AA=A",
      "AAAA\n",
      "-_-_",
      "AA==AAAA",
      "====",
      null,
      42,
    ]) {
      expect(validateBase64(invalid).ok).toBe(false);
    }
  });

  it("enforces base64 decoded byte bounds", () => {
    expect(validateBase64(base64OfLength(4), { minBytes: 4, maxBytes: 4 })).toEqual({
      ok: true,
      value: base64OfLength(4),
    });
    expect(validateBase64(base64OfLength(3), { minBytes: 4 }).ok).toBe(false);
    expect(validateBase64(base64OfLength(5), { maxBytes: 4 }).ok).toBe(false);
  });

  it("requires a 12-byte AES-GCM IV", () => {
    expect(validateAesGcmIv(IV)).toEqual({ ok: true, value: IV });
    expect(validateAesGcmIv(base64OfLength(11)).ok).toBe(false);
    expect(validateAesGcmIv(base64OfLength(13)).ok).toBe(false);
    expect(validateAesGcmIv("").ok).toBe(false);
    expect(validateAesGcmIv("not-base64").ok).toBe(false);
  });

  it("validates PBKDF2-SHA256 and Argon2id KDF parameters with safe bounds", () => {
    expect(validateKdfParams(PBKDF2_PARAMS)).toEqual({ ok: true, value: PBKDF2_PARAMS });
    expect(validateKdfParams(ARGON2_PARAMS)).toEqual({ ok: true, value: ARGON2_PARAMS });
    expect(
      validateKdfParams({ algorithm: "PBKDF2-SHA256", iterations: PBKDF2_MIN_ITERATIONS }).ok,
    ).toBe(true);
    expect(
      validateKdfParams({ algorithm: "PBKDF2-SHA256", iterations: PBKDF2_MAX_ITERATIONS }).ok,
    ).toBe(true);
    expect(
      validateKdfParams({
        algorithm: "Argon2id",
        memoryKiB: ARGON2_MIN_MEMORY_KIB,
        iterations: ARGON2_MIN_ITERATIONS,
        parallelism: 1,
      }).ok,
    ).toBe(true);
    expect(
      validateKdfParams({
        algorithm: "Argon2id",
        memoryKiB: ARGON2_MAX_MEMORY_KIB,
        iterations: ARGON2_MAX_ITERATIONS,
        parallelism: 16,
      }).ok,
    ).toBe(true);

    for (const invalid of [
      null,
      [],
      {},
      { algorithm: "scrypt", iterations: 210_000 },
      { algorithm: "PBKDF2-SHA256", iterations: PBKDF2_MIN_ITERATIONS - 1 },
      { algorithm: "PBKDF2-SHA256", iterations: PBKDF2_MAX_ITERATIONS + 1 },
      { algorithm: "PBKDF2-SHA256", iterations: 210_000.5 },
      { algorithm: "PBKDF2-SHA256", iterations: "210000" },
      { algorithm: "PBKDF2-SHA256", iterations: 210_000, memoryKiB: 1024 },
      {
        algorithm: "Argon2id",
        memoryKiB: ARGON2_MIN_MEMORY_KIB - 1,
        iterations: 3,
        parallelism: 1,
      },
      {
        algorithm: "Argon2id",
        memoryKiB: ARGON2_MAX_MEMORY_KIB + 1,
        iterations: 3,
        parallelism: 1,
      },
      {
        algorithm: "Argon2id",
        memoryKiB: 65_536,
        iterations: ARGON2_MAX_ITERATIONS + 1,
        parallelism: 1,
      },
      {
        algorithm: "Argon2id",
        memoryKiB: 65_536,
        iterations: 3,
        parallelism: 0,
      },
      {
        algorithm: "Argon2id",
        memoryKiB: 65_536,
        iterations: 3,
        parallelism: 17,
      },
      {
        algorithm: "Argon2id",
        memoryKiB: 65_536,
        iterations: 3,
        parallelism: 1,
        salt: SALT,
      },
      { algorithm: "Argon2id", memoryKiB: 65_536, iterations: 3 },
    ]) {
      expect(validateKdfParams(invalid).ok).toBe(false);
    }
  });
});

describe("E2EE identity and document name validation", () => {
  it("accepts only supported document names with bounded ids", () => {
    const longId = "a".repeat(128);
    for (const valid of [
      "workspace:abc",
      "project:A_b-1",
      "task:123",
      "note:note_id-2",
      "view:MyView",
      `workspace:${longId}`,
    ]) {
      expect(validateE2eeDocName(valid)).toEqual({ ok: true, value: valid });
    }
    for (const invalid of [
      "",
      "unknown:abc",
      "workspace:",
      `workspace:${"a".repeat(129)}`,
      "Workspace:abc",
      "workspace:a/b",
      "workspace:a b",
      "workspace:a:b",
      "project",
      null,
    ]) {
      expect(validateE2eeDocName(invalid).ok).toBe(false);
    }
  });

  it("validates device ids and sequences", () => {
    expect(validateE2eeDeviceId("device-1")).toEqual({ ok: true, value: "device-1" });
    expect(validateE2eeDeviceId("Laptop_A:1.2")).toEqual({
      ok: true,
      value: "Laptop_A:1.2",
    });
    expect(validateE2eeDeviceId("a".repeat(E2EE_DEVICE_ID_MAX_LENGTH)).ok).toBe(true);
    for (const invalid of [
      "",
      "a".repeat(E2EE_DEVICE_ID_MAX_LENGTH + 1),
      "device 1",
      "device/1",
      " device",
      null,
    ]) {
      expect(validateE2eeDeviceId(invalid).ok).toBe(false);
    }

    expect(validateE2eeSeq(0)).toEqual({ ok: true, value: 0 });
    expect(validateE2eeSeq(42)).toEqual({ ok: true, value: 42 });
    expect(validateE2eeSeq(Number.MAX_SAFE_INTEGER)).toEqual({
      ok: true,
      value: Number.MAX_SAFE_INTEGER,
    });
    for (const invalid of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, "1", null, Number.NaN]) {
      expect(validateE2eeSeq(invalid).ok).toBe(false);
    }
    expect(validateE2eeSeq(5, { min: 5, max: 5 }).ok).toBe(true);
    expect(validateE2eeSeq(4, { min: 5 }).ok).toBe(false);

    expect(validateE2eeKeyVersion(E2EE_KEY_VERSION_INITIAL)).toEqual({ ok: true, value: 1 });
    for (const invalid of [0, -1, 1.2, "1", null]) {
      expect(validateE2eeKeyVersion(invalid).ok).toBe(false);
    }
  });
});

describe("E2EE request validators", () => {
  it("validates encryption key initialization and update requests", () => {
    expect(
      validateCreateEncryptionKeyRecordRequest({
        keyVersion: 1,
        ...keyMaterial,
      }),
    ).toEqual({
      ok: true,
      value: { keyVersion: 1, ...keyMaterial },
    });
    expect(validateCreateEncryptionKeyRecordRequest({ ...keyMaterial }).ok).toBe(false);
    expect(
      validateCreateEncryptionKeyRecordRequest({
        keyVersion: 2,
        ...keyMaterial,
      }).ok,
    ).toBe(false);
    expect(
      validateCreateEncryptionKeyRecordRequest({
        keyVersion: 1,
        ...keyMaterial,
        extra: true,
      }).ok,
    ).toBe(false);
    expect(
      validateCreateEncryptionKeyRecordRequest({
        keyVersion: 1,
        ...keyMaterial,
        passphraseIv: base64OfLength(11),
      }).ok,
    ).toBe(false);
    expect(
      validateCreateEncryptionKeyRecordRequest({
        keyVersion: 1,
        ...keyMaterial,
        wrappedRecoveryKey: base64OfLength(15),
      }).ok,
    ).toBe(false);
    expect(
      validateCreateEncryptionKeyRecordRequest({
        keyVersion: 1,
        ...keyMaterial,
        wrappedAccountKey: oversizedBase64(1024),
      }).ok,
    ).toBe(false);
    expect(
      validateCreateEncryptionKeyRecordRequest({
        keyVersion: 1,
        ...keyMaterial,
        recoverySalt: "not-base64",
      }).ok,
    ).toBe(false);

    const rewrap = { expectedVersion: 1, keyVersion: 1, wrappedAccountKey: WRAPPED_KEY };
    expect(validateUpdateEncryptionKeyRecordRequest(rewrap)).toEqual({ ok: true, value: rewrap });
    expect(validateUpdateEncryptionKeyRecordRequest({ expectedVersion: 1, keyVersion: 1 }).ok).toBe(
      false,
    );

    const recoveryRewrap = {
      expectedVersion: 1,
      keyVersion: 1,
      wrappedRecoveryKey: base64OfLength(48),
      recoverySalt: base64OfLength(16),
      recoveryParams: ARGON2_PARAMS,
      recoveryIv: IV,
    };
    expect(validateUpdateEncryptionKeyRecordRequest(recoveryRewrap)).toEqual({
      ok: true,
      value: recoveryRewrap,
    });
    expect(
      validateUpdateEncryptionKeyRecordRequest({
        expectedVersion: 1,
        keyVersion: 1,
        recoverySalt: base64OfLength(7),
      }).ok,
    ).toBe(false);
    expect(
      validateUpdateEncryptionKeyRecordRequest({
        expectedVersion: 1,
        keyVersion: 1,
        wrappedRecoveryKey: "not-base64",
      }).ok,
    ).toBe(false);
    expect(
      validateUpdateEncryptionKeyRecordRequest({
        expectedVersion: 1,
        keyVersion: 2,
        wrappedRecoveryKey: WRAPPED_KEY,
      }).ok,
    ).toBe(false);

    const rotate = { expectedVersion: 1, keyVersion: 2, ...keyMaterial };
    expect(validateUpdateEncryptionKeyRecordRequest(rotate)).toEqual({
      ok: true,
      value: rotate,
    });
    expect(
      validateUpdateEncryptionKeyRecordRequest({
        expectedVersion: 1,
        keyVersion: 2,
        wrappedAccountKey: WRAPPED_KEY,
      }).ok,
    ).toBe(false);
    expect(
      validateUpdateEncryptionKeyRecordRequest({
        expectedVersion: 1,
        keyVersion: 3,
        ...keyMaterial,
      }).ok,
    ).toBe(false);
    expect(
      validateUpdateEncryptionKeyRecordRequest({
        expectedVersion: 0,
        keyVersion: 1,
        ...keyMaterial,
      }).ok,
    ).toBe(false);
    expect(
      validateUpdateEncryptionKeyRecordRequest({
        expectedVersion: 1,
        keyVersion: 1,
        ...keyMaterial,
        extra: true,
      }).ok,
    ).toBe(false);
  });

  it("validates document update and snapshot requests with byte limits", () => {
    const update = {
      deviceId: "device-1",
      keyVersion: 1,
      ciphertext: base64OfLength(32),
      iv: IV,
    };
    expect(validateE2eeDocumentUpdateRequest(update)).toEqual({ ok: true, value: update });
    expect(validateE2eeDocumentUpdateRequest({ ...update, deviceId: "" }).ok).toBe(false);
    expect(validateE2eeDocumentUpdateRequest({ ...update, keyVersion: 0 }).ok).toBe(false);
    expect(validateE2eeDocumentUpdateRequest({ ...update, ciphertext: "bad" }).ok).toBe(false);
    expect(validateE2eeDocumentUpdateRequest({ ...update, iv: base64OfLength(11) }).ok).toBe(false);
    expect(validateE2eeDocumentUpdateRequest({ ...update, extra: 1 }).ok).toBe(false);
    expect(validateE2eeDocumentUpdateRequest({ ...update, ciphertext: "" }).ok).toBe(false);
    expect(
      validateE2eeDocumentUpdateRequest({
        ...update,
        ciphertext: oversizedBase64(E2EE_UPDATE_MAX_BYTES),
      }).ok,
    ).toBe(false);
    expect(
      validateE2eeDocumentUpdateRequest({
        ...update,
        ciphertext: base64OfLength(E2EE_UPDATE_MAX_BYTES),
      }).ok,
    ).toBe(true);

    const snapshot = {
      keyVersion: 2,
      ciphertext: base64OfLength(64),
      iv: IV,
      coveredSeq: 7,
    };
    expect(validateE2eeSnapshotRequest(snapshot)).toEqual({ ok: true, value: snapshot });
    expect(validateE2eeSnapshotRequest({ ...snapshot, coveredSeq: -1 }).ok).toBe(false);
    expect(validateE2eeSnapshotRequest({ ...snapshot, coveredSeq: 1.5 }).ok).toBe(false);
    expect(validateE2eeSnapshotRequest({ ...snapshot, keyVersion: 0 }).ok).toBe(false);
    expect(validateE2eeSnapshotRequest({ ...snapshot, iv: base64OfLength(10) }).ok).toBe(false);
    expect(validateE2eeSnapshotRequest({ ...snapshot, extra: true }).ok).toBe(false);
    expect(
      validateE2eeSnapshotRequest({
        ...snapshot,
        ciphertext: oversizedBase64(E2EE_SNAPSHOT_MAX_BYTES),
      }).ok,
    ).toBe(false);
  });

  it("parses sinceSeq and limit query parameters", () => {
    expect(validateE2eeUpdatesQuery()).toEqual({
      ok: true,
      value: { sinceSeq: 0, limit: E2EE_UPDATES_DEFAULT_LIMIT },
    });
    expect(validateE2eeUpdatesQuery({ sinceSeq: "", limit: "" })).toEqual({
      ok: true,
      value: { sinceSeq: 0, limit: E2EE_UPDATES_DEFAULT_LIMIT },
    });
    expect(validateE2eeUpdatesQuery({ sinceSeq: "5", limit: "10" })).toEqual({
      ok: true,
      value: { sinceSeq: 5, limit: 10 },
    });
    expect(validateE2eeUpdatesQuery({ sinceSeq: 0, limit: E2EE_UPDATES_MAX_LIMIT }).ok).toBe(true);

    for (const invalid of [
      { sinceSeq: -1 },
      { sinceSeq: "1.5" },
      { sinceSeq: "abc" },
      { limit: "0" },
      { limit: E2EE_UPDATES_MAX_LIMIT + 1 },
      { limit: "nope" },
    ]) {
      expect(validateE2eeUpdatesQuery(invalid).ok).toBe(false);
    }
  });

  it("exposes safe shared limits", () => {
    expect(E2EE_MAX_DOCUMENTS_PER_WORKSPACE).toBe(5000);
    expect(E2EE_MAX_UPDATES_PER_DOCUMENT).toBe(10000);
    expect(E2EE_UPDATES_DEFAULT_LIMIT).toBe(200);
    expect(E2EE_UPDATES_MAX_LIMIT).toBe(500);
    expect(E2EE_UPDATE_MAX_BYTES).toBe(1024 * 1024);
    expect(E2EE_SNAPSHOT_MAX_BYTES).toBe(8 * 1024 * 1024);
    expect(E2EE_BODY_MAX_BYTES).toBe(12 * 1024 * 1024);
    expect(E2EE_BODY_MAX_BYTES).toBeGreaterThan((E2EE_SNAPSHOT_MAX_BYTES * 4) / 3);
    expect(E2EE_DEVICE_ID_MAX_LENGTH).toBe(128);
    expect(E2EE_KEY_VERSION_INITIAL).toBe(1);
    expect(E2EE_KEY_VERSION_MAX).toBe(1_000_000);
  });

  it("enforces exact wrapped key, salt and key version bounds", () => {
    const baseKey = { keyVersion: 1, ...keyMaterial };
    expect(
      validateCreateEncryptionKeyRecordRequest({
        ...baseKey,
        wrappedAccountKey: base64OfLength(16),
        wrappedRecoveryKey: base64OfLength(1024),
      }).ok,
    ).toBe(true);
    expect(
      validateCreateEncryptionKeyRecordRequest({
        ...baseKey,
        wrappedAccountKey: base64OfLength(15),
      }).ok,
    ).toBe(false);
    expect(
      validateCreateEncryptionKeyRecordRequest({
        ...baseKey,
        wrappedAccountKey: base64OfLength(1025),
      }).ok,
    ).toBe(false);
    expect(
      validateCreateEncryptionKeyRecordRequest({
        ...baseKey,
        passphraseSalt: base64OfLength(8),
        recoverySalt: base64OfLength(256),
      }).ok,
    ).toBe(true);
    expect(
      validateCreateEncryptionKeyRecordRequest({
        ...baseKey,
        passphraseSalt: base64OfLength(7),
      }).ok,
    ).toBe(false);
    expect(
      validateCreateEncryptionKeyRecordRequest({
        ...baseKey,
        recoverySalt: base64OfLength(257),
      }).ok,
    ).toBe(false);
    expect(validateE2eeKeyVersion(E2EE_KEY_VERSION_MAX).ok).toBe(true);
    expect(validateE2eeKeyVersion(E2EE_KEY_VERSION_MAX + 1).ok).toBe(false);
    expect(
      validateUpdateEncryptionKeyRecordRequest({
        expectedVersion: E2EE_KEY_VERSION_MAX,
        keyVersion: E2EE_KEY_VERSION_MAX + 1,
        ...keyMaterial,
      }).ok,
    ).toBe(false);
    expect(validateE2eeUpdatesQuery({ limit: E2EE_UPDATES_MAX_LIMIT })).toEqual({
      ok: true,
      value: { sinceSeq: 0, limit: E2EE_UPDATES_MAX_LIMIT },
    });
    expect(validateE2eeUpdatesQuery({ limit: E2EE_UPDATES_MAX_LIMIT + 1 }).ok).toBe(false);
  });
});
