import type { ValidationResult } from "./auth";

export const E2EE_DOC_NAME_PATTERN = /^(workspace|project|task|note|view):[A-Za-z0-9_-]{1,128}$/;
export const E2EE_DOC_NAME_PREFIXES = ["workspace", "project", "task", "note", "view"] as const;
export type E2eeDocumentPrefix = (typeof E2EE_DOC_NAME_PREFIXES)[number];

export const E2EE_IV_BYTES = 12;
export const E2EE_WRAPPED_KEY_MIN_BYTES = 16;
export const E2EE_WRAPPED_KEY_MAX_BYTES = 1024;
export const E2EE_SALT_MIN_BYTES = 8;
export const E2EE_SALT_MAX_BYTES = 256;
export const E2EE_CIPHERTEXT_MIN_BYTES = 1;
export const E2EE_UPDATE_MAX_BYTES = 1024 * 1024;
export const E2EE_SNAPSHOT_MAX_BYTES = 8 * 1024 * 1024;
export const E2EE_BODY_MAX_BYTES = 12 * 1024 * 1024;
export const E2EE_UPDATES_DEFAULT_LIMIT = 200;
export const E2EE_UPDATES_MAX_LIMIT = 500;
export const E2EE_MAX_DOCUMENTS_PER_WORKSPACE = 5000;
export const E2EE_MAX_UPDATES_PER_DOCUMENT = 10000;
export const E2EE_DEVICE_ID_MAX_LENGTH = 128;
export const E2EE_DEVICE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
export const E2EE_KEY_VERSION_INITIAL = 1;
export const E2EE_KEY_VERSION_MAX = 1_000_000;

export const PBKDF2_MIN_ITERATIONS = 100_000;
export const PBKDF2_MAX_ITERATIONS = 10_000_000;
export const ARGON2_MIN_MEMORY_KIB = 8192;
export const ARGON2_MAX_MEMORY_KIB = 1_048_576;
export const ARGON2_MIN_ITERATIONS = 1;
export const ARGON2_MAX_ITERATIONS = 20;
export const ARGON2_MIN_PARALLELISM = 1;
export const ARGON2_MAX_PARALLELISM = 16;

export interface Pbkdf2KdfParams {
  algorithm: "PBKDF2-SHA256";
  iterations: number;
}

export interface Argon2idKdfParams {
  algorithm: "Argon2id";
  memoryKiB: number;
  iterations: number;
  parallelism: number;
}

export type KdfParams = Pbkdf2KdfParams | Argon2idKdfParams;

export interface EncryptionKeyRecordDto {
  userId: string;
  keyVersion: number;
  wrappedAccountKey: string;
  passphraseSalt: string;
  passphraseParams: KdfParams;
  passphraseIv: string;
  wrappedRecoveryKey: string;
  recoverySalt: string;
  recoveryParams: KdfParams;
  recoveryIv: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateEncryptionKeyRecordRequest {
  keyVersion: number;
  wrappedAccountKey: string;
  passphraseSalt: string;
  passphraseParams: KdfParams;
  passphraseIv: string;
  wrappedRecoveryKey: string;
  recoverySalt: string;
  recoveryParams: KdfParams;
  recoveryIv: string;
}

export interface UpdateEncryptionKeyRecordRequest {
  expectedVersion: number;
  keyVersion: number;
  wrappedAccountKey?: string;
  passphraseSalt?: string;
  passphraseParams?: KdfParams;
  passphraseIv?: string;
  wrappedRecoveryKey?: string;
  recoverySalt?: string;
  recoveryParams?: KdfParams;
  recoveryIv?: string;
}

export interface E2eeKeyRecordGetResponse {
  keyRecord: EncryptionKeyRecordDto | null;
}

export interface E2eeKeyRecordResponse {
  keyRecord: EncryptionKeyRecordDto;
}

export type EncryptionKeyRecordGetResponse = E2eeKeyRecordGetResponse;
export type EncryptionKeyRecordResponse = E2eeKeyRecordResponse;
export type CreateEncryptionKeyRecordResponse = E2eeKeyRecordResponse;
export type UpdateEncryptionKeyRecordResponse = E2eeKeyRecordResponse;

export interface E2eeDocumentSummaryDto {
  docName: string;
  snapshotSeq: number;
  snapshotByteLength: number | null;
  snapshotKeyVersion: number | null;
  latestSeq: number;
  updateCount: number;
  updatedAt: string;
}

export interface E2eeDocumentListResponse {
  documents: E2eeDocumentSummaryDto[];
}

export interface E2eeDocumentStateDto {
  docName: string;
  workspaceId: string;
  snapshotCiphertext: string | null;
  snapshotIv: string | null;
  snapshotKeyVersion: number | null;
  snapshotChecksum: string | null;
  snapshotByteLength: number | null;
  snapshotSeq: number;
  createdAt: string;
  updatedAt: string;
}

export interface E2eeDocumentUpdateDto {
  seq: number;
  docName: string;
  workspaceId: string;
  deviceId: string;
  keyVersion: number;
  ciphertext: string;
  iv: string;
  byteLength: number;
  checksum: string;
  createdAt: string;
}

export interface CreateE2eeDocumentUpdateRequest {
  deviceId: string;
  keyVersion: number;
  ciphertext: string;
  iv: string;
}

export interface CreateE2eeSnapshotRequest {
  keyVersion: number;
  ciphertext: string;
  iv: string;
  coveredSeq: number;
}

export interface E2eeDocumentGetResponse {
  document: E2eeDocumentStateDto;
  updates: E2eeDocumentUpdateDto[];
  latestSeq: number;
}

export type E2eeDocumentResponse = E2eeDocumentGetResponse;

export interface E2eeDocumentUpdateResponse {
  update: E2eeDocumentUpdateDto;
}

export interface E2eeDocumentSnapshotResponse {
  document: E2eeDocumentStateDto;
  prunedUpdates: number;
}

export interface E2eeDocumentDeleteResponse {
  ok: true;
}

export interface E2eeUpdatesQuery {
  sinceSeq?: unknown;
  limit?: unknown;
}

export interface ParsedE2eeUpdatesQuery {
  sinceSeq: number;
  limit: number;
}

export interface Base64ValidationOptions {
  minBytes?: number;
  maxBytes?: number;
}

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const BASE64_CANONICAL_TWO_CHARS = "AQgw";
const BASE64_CANONICAL_THREE_CHARS = "AEIMQUYcgkosw048";
const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const hasOwn = (obj: Record<string, unknown>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(obj, key);

const hasOnlyKeys = (obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean =>
  Object.keys(obj).every((key) => allowed.has(key));

export function base64DecodedByteLength(value: string): number {
  if (value.length === 0) {
    return 0;
  }
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}

export function decodeBase64Bytes(value: string): Uint8Array {
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const byteLength = (value.length / 4) * 3 - padding;
  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (let index = 0; index < value.length; index += 4) {
    const a = BASE64_ALPHABET.indexOf(value.charAt(index));
    const b = BASE64_ALPHABET.indexOf(value.charAt(index + 1));
    const cChar = value.charAt(index + 2);
    const dChar = value.charAt(index + 3);
    const c = cChar === "=" ? 0 : BASE64_ALPHABET.indexOf(cChar);
    const d = dChar === "=" ? 0 : BASE64_ALPHABET.indexOf(dChar);
    const triplet = (a << 18) | (b << 12) | (c << 6) | d;
    if (offset < byteLength) {
      bytes[offset] = (triplet >> 16) & 0xff;
      offset += 1;
    }
    if (offset < byteLength) {
      bytes[offset] = (triplet >> 8) & 0xff;
      offset += 1;
    }
    if (offset < byteLength) {
      bytes[offset] = triplet & 0xff;
      offset += 1;
    }
  }
  return bytes;
}

export function validateBase64(
  value: unknown,
  options: Base64ValidationOptions = {},
): ValidationResult<string> {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length % 4 !== 0 ||
    !BASE64_PATTERN.test(value)
  ) {
    return { ok: false, error: "base64_invalid" };
  }
  if (value.endsWith("==")) {
    const char = value.charAt(value.length - 3);
    if (!BASE64_CANONICAL_TWO_CHARS.includes(char)) {
      return { ok: false, error: "base64_invalid" };
    }
  } else if (value.endsWith("=")) {
    const char = value.charAt(value.length - 2);
    if (!BASE64_CANONICAL_THREE_CHARS.includes(char)) {
      return { ok: false, error: "base64_invalid" };
    }
  }
  const byteLength = base64DecodedByteLength(value);
  if (options.minBytes !== undefined && byteLength < options.minBytes) {
    return { ok: false, error: "base64_too_short" };
  }
  if (options.maxBytes !== undefined && byteLength > options.maxBytes) {
    return { ok: false, error: "base64_too_long" };
  }
  return { ok: true, value };
}

export function validateAesGcmIv(value: unknown): ValidationResult<string> {
  const result = validateBase64(value, {
    minBytes: E2EE_IV_BYTES,
    maxBytes: E2EE_IV_BYTES,
  });
  if (!result.ok) {
    return { ok: false, error: "iv_invalid" };
  }
  return result;
}

export function validateKdfParams(value: unknown): ValidationResult<KdfParams> {
  if (!isPlainObject(value)) {
    return { ok: false, error: "kdf_params_invalid" };
  }
  const keys = Object.keys(value);
  if (value.algorithm === "PBKDF2-SHA256") {
    if (keys.length !== 2 || !hasOwn(value, "iterations")) {
      return { ok: false, error: "kdf_params_invalid" };
    }
    const iterations = value.iterations;
    if (
      typeof iterations !== "number" ||
      !Number.isSafeInteger(iterations) ||
      iterations < PBKDF2_MIN_ITERATIONS ||
      iterations > PBKDF2_MAX_ITERATIONS
    ) {
      return { ok: false, error: "kdf_params_invalid" };
    }
    return { ok: true, value: { algorithm: "PBKDF2-SHA256", iterations } };
  }
  if (value.algorithm === "Argon2id") {
    if (
      keys.length !== 4 ||
      !hasOwn(value, "memoryKiB") ||
      !hasOwn(value, "iterations") ||
      !hasOwn(value, "parallelism")
    ) {
      return { ok: false, error: "kdf_params_invalid" };
    }
    const memoryKiB = value.memoryKiB;
    const iterations = value.iterations;
    const parallelism = value.parallelism;
    if (
      typeof memoryKiB !== "number" ||
      !Number.isSafeInteger(memoryKiB) ||
      memoryKiB < ARGON2_MIN_MEMORY_KIB ||
      memoryKiB > ARGON2_MAX_MEMORY_KIB ||
      typeof iterations !== "number" ||
      !Number.isSafeInteger(iterations) ||
      iterations < ARGON2_MIN_ITERATIONS ||
      iterations > ARGON2_MAX_ITERATIONS ||
      typeof parallelism !== "number" ||
      !Number.isSafeInteger(parallelism) ||
      parallelism < ARGON2_MIN_PARALLELISM ||
      parallelism > ARGON2_MAX_PARALLELISM
    ) {
      return { ok: false, error: "kdf_params_invalid" };
    }
    return {
      ok: true,
      value: { algorithm: "Argon2id", memoryKiB, iterations, parallelism },
    };
  }
  return { ok: false, error: "kdf_params_invalid" };
}

export function validateE2eeDocName(value: unknown): ValidationResult<string> {
  if (typeof value !== "string" || !E2EE_DOC_NAME_PATTERN.test(value)) {
    return { ok: false, error: "e2ee_doc_name_invalid" };
  }
  return { ok: true, value };
}

export function validateE2eeDeviceId(value: unknown): ValidationResult<string> {
  if (typeof value !== "string" || !E2EE_DEVICE_ID_PATTERN.test(value)) {
    return { ok: false, error: "e2ee_device_id_invalid" };
  }
  return { ok: true, value };
}

export interface SeqValidationOptions {
  min?: number;
  max?: number;
}

export function validateE2eeSeq(
  value: unknown,
  options: SeqValidationOptions = {},
): ValidationResult<number> {
  const min = options.min ?? 0;
  const max = options.max ?? Number.MAX_SAFE_INTEGER;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    return { ok: false, error: "e2ee_seq_invalid" };
  }
  return { ok: true, value };
}

export function validateE2eeKeyVersion(value: unknown): ValidationResult<number> {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < E2EE_KEY_VERSION_INITIAL ||
    value > E2EE_KEY_VERSION_MAX
  ) {
    return { ok: false, error: "e2ee_key_version_invalid" };
  }
  return { ok: true, value };
}

export function validateE2eeExpectedVersion(value: unknown): ValidationResult<number> {
  const result = validateE2eeKeyVersion(value);
  if (!result.ok) {
    return { ok: false, error: "e2ee_expected_version_invalid" };
  }
  return result;
}

const WRAPPED_KEY_OPTIONS = {
  minBytes: E2EE_WRAPPED_KEY_MIN_BYTES,
  maxBytes: E2EE_WRAPPED_KEY_MAX_BYTES,
};
const SALT_OPTIONS = {
  minBytes: E2EE_SALT_MIN_BYTES,
  maxBytes: E2EE_SALT_MAX_BYTES,
};

const KEY_MATERIAL_FIELDS = [
  "wrappedAccountKey",
  "passphraseSalt",
  "passphraseParams",
  "passphraseIv",
  "wrappedRecoveryKey",
  "recoverySalt",
  "recoveryParams",
  "recoveryIv",
] as const;

type KeyMaterialField = (typeof KEY_MATERIAL_FIELDS)[number];

type KeyMaterial = Pick<CreateEncryptionKeyRecordRequest, KeyMaterialField>;

const validateKeyMaterialField = (
  field: KeyMaterialField,
  value: unknown,
): ValidationResult<unknown> => {
  switch (field) {
    case "wrappedAccountKey":
    case "wrappedRecoveryKey": {
      const result = validateBase64(value, WRAPPED_KEY_OPTIONS);
      return result.ok ? result : { ok: false, error: `${field}_invalid` };
    }
    case "passphraseSalt":
    case "recoverySalt": {
      const result = validateBase64(value, SALT_OPTIONS);
      return result.ok ? result : { ok: false, error: `${field}_invalid` };
    }
    case "passphraseParams":
    case "recoveryParams":
      return validateKdfParams(value);
    case "passphraseIv":
    case "recoveryIv": {
      const result = validateAesGcmIv(value);
      return result.ok ? result : { ok: false, error: `${field}_invalid` };
    }
    default:
      return { ok: false, error: "e2ee_key_material_invalid" };
  }
};

const validateKeyMaterial = (
  input: Record<string, unknown>,
  required: boolean,
): ValidationResult<Partial<KeyMaterial>> => {
  const material: Partial<KeyMaterial> = {};
  for (const field of KEY_MATERIAL_FIELDS) {
    const present = hasOwn(input, field);
    if (!present) {
      if (required) {
        return { ok: false, error: `${field}_required` };
      }
      continue;
    }
    const result = validateKeyMaterialField(field, input[field]);
    if (!result.ok) {
      return result;
    }
    Object.assign(material, { [field]: result.value });
  }
  return { ok: true, value: material };
};

const CREATE_KEY_FIELDS = new Set<string>(["keyVersion", ...KEY_MATERIAL_FIELDS]);

export function validateCreateEncryptionKeyRecordRequest(
  input: Record<string, unknown>,
): ValidationResult<CreateEncryptionKeyRecordRequest> {
  if (!isPlainObject(input) || !hasOnlyKeys(input, CREATE_KEY_FIELDS)) {
    return { ok: false, error: "e2ee_key_request_invalid" };
  }
  if (!hasOwn(input, "keyVersion")) {
    return { ok: false, error: "e2ee_key_version_required" };
  }
  const keyVersion = validateE2eeKeyVersion(input.keyVersion);
  if (!keyVersion.ok) {
    return keyVersion;
  }
  if (keyVersion.value !== E2EE_KEY_VERSION_INITIAL) {
    return { ok: false, error: "e2ee_key_version_invalid" };
  }
  const material = validateKeyMaterial(input, true);
  if (!material.ok) {
    return material;
  }
  const value = material.value as KeyMaterial;
  return {
    ok: true,
    value: {
      keyVersion: keyVersion.value,
      wrappedAccountKey: value.wrappedAccountKey,
      passphraseSalt: value.passphraseSalt,
      passphraseParams: value.passphraseParams,
      passphraseIv: value.passphraseIv,
      wrappedRecoveryKey: value.wrappedRecoveryKey,
      recoverySalt: value.recoverySalt,
      recoveryParams: value.recoveryParams,
      recoveryIv: value.recoveryIv,
    },
  };
}

const UPDATE_KEY_FIELDS = new Set<string>([
  "expectedVersion",
  "keyVersion",
  ...KEY_MATERIAL_FIELDS,
]);

export function validateUpdateEncryptionKeyRecordRequest(
  input: Record<string, unknown>,
): ValidationResult<UpdateEncryptionKeyRecordRequest> {
  if (!isPlainObject(input) || !hasOnlyKeys(input, UPDATE_KEY_FIELDS)) {
    return { ok: false, error: "e2ee_key_request_invalid" };
  }
  if (!hasOwn(input, "expectedVersion") || !hasOwn(input, "keyVersion")) {
    return { ok: false, error: "e2ee_key_version_required" };
  }
  const expectedVersion = validateE2eeExpectedVersion(input.expectedVersion);
  if (!expectedVersion.ok) {
    return expectedVersion;
  }
  const keyVersion = validateE2eeKeyVersion(input.keyVersion);
  if (!keyVersion.ok) {
    return keyVersion;
  }
  if (
    keyVersion.value !== expectedVersion.value &&
    keyVersion.value !== expectedVersion.value + 1
  ) {
    return { ok: false, error: "e2ee_key_version_invalid" };
  }
  const rotating = keyVersion.value === expectedVersion.value + 1;
  const material = validateKeyMaterial(input, rotating);
  if (!material.ok) {
    return material;
  }
  if (!rotating && Object.keys(material.value).length === 0) {
    return { ok: false, error: "e2ee_key_material_required" };
  }
  return {
    ok: true,
    value: {
      expectedVersion: expectedVersion.value,
      keyVersion: keyVersion.value,
      ...material.value,
    },
  };
}

const UPDATE_REQUEST_FIELDS = new Set<string>(["deviceId", "keyVersion", "ciphertext", "iv"]);

export function validateE2eeDocumentUpdateRequest(
  input: Record<string, unknown>,
): ValidationResult<CreateE2eeDocumentUpdateRequest> {
  if (!isPlainObject(input) || !hasOnlyKeys(input, UPDATE_REQUEST_FIELDS)) {
    return { ok: false, error: "e2ee_update_request_invalid" };
  }
  const deviceId = validateE2eeDeviceId(input.deviceId);
  if (!deviceId.ok) {
    return deviceId;
  }
  const keyVersion = validateE2eeKeyVersion(input.keyVersion);
  if (!keyVersion.ok) {
    return keyVersion;
  }
  const ciphertext = validateBase64(input.ciphertext, {
    minBytes: E2EE_CIPHERTEXT_MIN_BYTES,
    maxBytes: E2EE_UPDATE_MAX_BYTES,
  });
  if (!ciphertext.ok) {
    return { ok: false, error: "ciphertext_invalid" };
  }
  const iv = validateAesGcmIv(input.iv);
  if (!iv.ok) {
    return iv;
  }
  return {
    ok: true,
    value: {
      deviceId: deviceId.value,
      keyVersion: keyVersion.value,
      ciphertext: ciphertext.value,
      iv: iv.value,
    },
  };
}

const SNAPSHOT_REQUEST_FIELDS = new Set<string>(["keyVersion", "ciphertext", "iv", "coveredSeq"]);

export function validateE2eeSnapshotRequest(
  input: Record<string, unknown>,
): ValidationResult<CreateE2eeSnapshotRequest> {
  if (!isPlainObject(input) || !hasOnlyKeys(input, SNAPSHOT_REQUEST_FIELDS)) {
    return { ok: false, error: "e2ee_snapshot_request_invalid" };
  }
  const keyVersion = validateE2eeKeyVersion(input.keyVersion);
  if (!keyVersion.ok) {
    return keyVersion;
  }
  const ciphertext = validateBase64(input.ciphertext, {
    minBytes: E2EE_CIPHERTEXT_MIN_BYTES,
    maxBytes: E2EE_SNAPSHOT_MAX_BYTES,
  });
  if (!ciphertext.ok) {
    return { ok: false, error: "ciphertext_invalid" };
  }
  const iv = validateAesGcmIv(input.iv);
  if (!iv.ok) {
    return iv;
  }
  const coveredSeq = validateE2eeSeq(input.coveredSeq);
  if (!coveredSeq.ok) {
    return coveredSeq;
  }
  return {
    ok: true,
    value: {
      keyVersion: keyVersion.value,
      ciphertext: ciphertext.value,
      iv: iv.value,
      coveredSeq: coveredSeq.value,
    },
  };
}

const parseQueryInteger = (
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number | null => {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  let parsed: number;
  if (typeof value === "number") {
    parsed = value;
  } else if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    parsed = Number(value.trim());
  } else {
    return null;
  }
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    return null;
  }
  return parsed;
};

export function validateE2eeUpdatesQuery(
  input: E2eeUpdatesQuery = {},
): ValidationResult<ParsedE2eeUpdatesQuery> {
  const sinceSeq = parseQueryInteger(input.sinceSeq, 0, 0, Number.MAX_SAFE_INTEGER);
  if (sinceSeq === null) {
    return { ok: false, error: "e2ee_since_seq_invalid" };
  }
  const limit = parseQueryInteger(
    input.limit,
    E2EE_UPDATES_DEFAULT_LIMIT,
    1,
    E2EE_UPDATES_MAX_LIMIT,
  );
  if (limit === null) {
    return { ok: false, error: "e2ee_limit_invalid" };
  }
  return { ok: true, value: { sinceSeq, limit } };
}
