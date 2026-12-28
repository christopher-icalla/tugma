import type { Check, ChainReader, StellarSdk } from "./index.js";

// ---------------------------------------------------------------- transaction references

export declare const REFERENCE_FORMAT: "tugma.reference";
export declare const REFERENCE_FORMAT_VERSION: 1;

/** Refusal codes, shared with the collector and the TUGMA API. */
export type RejectCode =
  | "WRONG_NETWORK"
  | "WRONG_CONTRACT"
  | "PACKAGE_MISMATCH"
  | "HASH_MISMATCH"
  | "LEDGER_MISMATCH"
  | "EVENT_MISMATCH"
  | "MISSING_TRANSACTION"
  | "ENVELOPE_CHANGED"
  | "ENVELOPE_MISMATCH"
  | "NOT_SUCCESSFUL"
  | "CALL_METADATA_MISMATCH"
  | "MALFORMED";

export declare const REJECT: Readonly<{ [K in RejectCode]: K }>;

/** A transaction reference (collector/schema/reference.v1.schema.json). */
export interface TransactionReference {
  format: typeof REFERENCE_FORMAT;
  format_version: typeof REFERENCE_FORMAT_VERSION;
  network_passphrase: string;
  contract_id: string;
  org: string;
  package_id: string;
  version: number;
  canonical_hash: string;
  ledger: number;
  transaction_hash: string;
  event_id: string;
  event: { topics_xdr: string[]; value_xdr: string };
  transaction: { envelope_xdr: string; result_xdr: string; ledger: number; successful: boolean; [key: string]: unknown } | null;
  provenance?: Record<string, unknown>;
}

/** What the contract holds for the version a reference should be for. */
export interface ExpectedVersion {
  org: string;
  package_id: string;
  version: number;
  canonical_hash: string;
  ledger: number;
}

export type ReferenceCheck = { ok: true; code: null; detail: string } | { ok: false; code: RejectCode | "NO_ATTESTATION"; detail: string };

export declare function checkReference(
  sdk: StellarSdk,
  ref: unknown,
  network: { networkPassphrase: string; contractId: string },
  expected?: ExpectedVersion | null,
): Promise<ReferenceCheck>;

// ---------------------------------------------------------------- archives and provenance

export declare const REFERENCE_ARCHIVE_FORMAT: "tugma.reference-archive";
export declare const REFERENCE_ARCHIVE_FORMAT_VERSION: 1;

export type ProvenanceSource = "TRUSTED_CAPTURE" | "CORROBORATED_IMPORT" | "IMPORT";

export interface ArchiveSource {
  /** SHA-256 of the archive's data file, worked out from its bytes */
  sha256: string;
  event_id: string | null;
  corroborated_by: string | null;
}

export type ReferenceProvenance =
  | { status: "CONFIRMED"; source: "TRUSTED_CAPTURE" | "CORROBORATED_IMPORT"; note: null; archive: ArchiveSource }
  | { status: "UNCONFIRMED"; source: "IMPORT"; note: string; archive: ArchiveSource }
  | { status: "REJECTED"; source: null; note: string; archive: ArchiveSource };

export interface ArchivedReference {
  org: string;
  package_id: string;
  version: number;
  canonical_hash: string;
  ledger: number;
  transaction_hash: string;
  check: ReferenceCheck;
  provenance: ReferenceProvenance;
}

export type ArchiveStatus = "TRUSTED" | "UNTRUSTED" | "INVALID";

export interface ArchiveResult {
  status: ArchiveStatus;
  /** every integrity check passed (the archive may still be untrusted) */
  ok: boolean;
  trusted: boolean;
  sha256: string | null;
  checks: Check[];
  manifest: Record<string, unknown> | null;
  references: ArchivedReference[];
  counts: { CONFIRMED: number; UNCONFIRMED: number; REJECTED: number };
}

/** A network copy of a transaction, used to corroborate an unpinned archive. */
export interface NetworkTransaction {
  envelope_xdr: string;
  result_xdr: string;
  ledger: number;
  successful: boolean;
  endpoint?: string;
}

export interface ArchiveOptions {
  networkPassphrase: string;
  contractId: string;
  /** SHA-256 checksums of archives you captured yourself (case-insensitive) */
  trustedSha256?: string[];
  /** check every reference against what the contract holds */
  chain?: Pick<ChainReader, "get"> | null;
  corroborate?: ((transactionHash: string) => Promise<NetworkTransaction | null>) | null;
}

export declare function verifyReferenceArchive(
  sdk: StellarSdk,
  archive: { manifest: string | Record<string, unknown>; data: string },
  options: ArchiveOptions,
): Promise<ArchiveResult>;

export declare function horizonTransactions(
  horizonUrl: string,
  fetchJson?: (url: string) => Promise<unknown>,
): (transactionHash: string) => Promise<NetworkTransaction | null>;

export type VersionProvenance =
  | { status: "CONFIRMED"; source: "TRUSTED_CAPTURE" | "CORROBORATED_IMPORT"; transaction_hash: string; archive: ArchiveSource; note: string | null }
  | { status: "UNCONFIRMED"; source: ProvenanceSource; transaction_hash: string; archive: ArchiveSource; note: string | null }
  | { status: "GAP"; source: null; transaction_hash: null; archive: null; note: string };

export interface ProvenanceResult {
  org: string;
  package_id: string;
  version_count: number;
  versions: { version: number; canonical_hash: string; ledger: number; provenance: VersionProvenance }[];
  summary: { CONFIRMED: number; UNCONFIRMED: number; GAP: number };
  contract_id: string;
}

export declare function referenceProvenance(
  chain: Pick<ChainReader, "versionCount" | "get" | "contractId">,
  org: string,
  packageId: string,
  archives?: ArchiveResult[],
): Promise<ProvenanceResult>;
