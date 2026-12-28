/**
 * @tugma/verify public API (format version 1).
 *
 * Every function checks TUGMA evidence exports against the attestation contract
 * on Stellar through Soroban RPC, and never calls TUGMA's API. A VALID result
 * establishes package integrity only: the file is byte-for-byte the package
 * attested on Stellar, not that its contents are true.
 */

/** The Stellar SDK module (import * as sdk from "@stellar/stellar-sdk", or globalThis.StellarSdk in a browser). */
export type StellarSdk = any;

// ---------------------------------------------------------------- formats

export declare const EXPORT_FORMAT: "tugma.evidence-package";
export declare const EXPORT_FORMAT_VERSION: 1;
export declare const EVIDENCE_FORMAT: "tugma.evidence-item";
export declare const MAX_VERSIONS: number;
export declare const LIMITATION: string;

/** An evidence package as TUGMA exports it (GET /api/evidence-packages/:id/export). */
export interface EvidencePackage {
  format: typeof EXPORT_FORMAT;
  format_version: typeof EXPORT_FORMAT_VERSION;
  package_id: string;
  org: string;
  period_start: string;
  period_end: string;
  canonical_hash: string;
  hash_algorithm?: "sha256";
  canonicalization?: string;
  network?: { name?: string; passphrase?: string; contract_id?: string };
  manifest: PackageManifest;
  canonical_manifest?: string;
  export_signature?: ExportSignature;
  [key: string]: unknown;
}

export interface PackageManifest {
  period: [string, string];
  evidence?: string[];
  counts?: Record<string, number>;
  [key: string]: unknown;
}

/** One exported evidence record (an evidence item export). */
export interface EvidenceItem {
  format: typeof EVIDENCE_FORMAT;
  format_version: 1;
  evidence_id: string;
  org?: string;
  content_hash: string;
  hash_input: unknown;
  canonical_hash_input?: string;
  [key: string]: unknown;
}

/** A SEP-53 signature by the exporting wallet over the package's hash. */
export interface ExportSignature {
  scheme: "sep53";
  signer: string;
  message: string;
  signature: string;
}

// ---------------------------------------------------------------- network

export interface NetworkConfig {
  /** One Soroban RPC endpoint. */
  rpcUrl: string;
  /** Several endpoints, tried in order (failover); used instead of rpcUrl when given. */
  rpcUrls?: string[];
  contractId: string;
  networkPassphrase: string;
  horizonUrl?: string;
}

/** TUGMA's public Stellar Testnet deployment. */
export declare const TESTNET: Readonly<Required<NetworkConfig>>;

/** One attested version of a package, as the contract stores it. */
export interface Attestation {
  org: string;
  package_id: string;
  version: number;
  /** canonical SHA-256, 64 lowercase hex characters */
  hash: string;
  period_start: string;
  period_end: string;
  attester: string;
  attested_at: string | null;
  attested_ledger: number;
  verifier: string | null;
  verified_at: string | null;
}

/**
 * Read-only access to the attestation contract. createChainReader() returns
 * one; tests and offline tools can pass any object with these methods.
 */
export interface ChainReader {
  contractId: string;
  networkPassphrase?: string;
  horizonUrl?: string | null;
  /** The Soroban RPC endpoints, in the order they are tried. */
  rpcUrls?: string[];
  /** The endpoint that answered the last read (null before the first). */
  readonly rpcEndpoint?: string | null;
  verify(hashHex: string): Promise<Attestation | null>;
  versionCount(org: string, packageId: string): Promise<number>;
  get(org: string, packageId: string, version: number): Promise<Attestation | null>;
  isSigner(org: string, address: string): Promise<boolean>;
  verifySignedMessage(address: string, message: string, signatureB64: string): boolean;
  signerChanges?(org: string, options?: { maxPages?: number }): Promise<unknown>;
  attestationSigners?(attestation: Attestation): Promise<MultisigResult | { multisig: false }>;
}

export declare function createChainReader(
  sdk: StellarSdk,
  options: Omit<NetworkConfig, "rpcUrl"> & { rpcUrl?: string },
  server?: unknown | unknown[],
  horizon?: { fetchJson?: (url: string) => Promise<unknown> },
): ChainReader;

/** A chain reader for TUGMA's Testnet contract, any field overridden (Node.js entry only). */
export declare function testnetReader(overrides?: Partial<NetworkConfig>): ChainReader;

/** Calls endpoint after endpoint until one answers (each retried first); the one that answered is tried first next time. */
export declare function createFailover<S>(
  endpoints: { url: string; server: S }[],
  options?: { attempts?: number; delayMs?: number },
): { readonly last: string | null; call<T>(fn: (server: S) => Promise<T>): Promise<T> };

export declare function normalizeAttestation(raw: unknown): Attestation | null;
export declare function withRetry<T>(fn: () => Promise<T>, attempts?: number, delayMs?: number): Promise<T>;

// ---------------------------------------------------------------- hashing

/** Canonical JSON: keys sorted at every level, arrays in order, no whitespace. */
export declare function canonicalJson(value: unknown): string;
/** SHA-256 of a UTF-8 string, lowercase hex (Web Crypto). */
export declare function sha256Hex(text: string): Promise<string>;

// ---------------------------------------------------------------- results

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

export type PackageStatus = "VALID" | "TAMPERED" | "NOT_ATTESTED" | "MISMATCH" | "BAD_SIGNATURE" | "INVALID_FILE";

export interface HistoryVersion {
  version: number;
  hash: string;
  attested_at: string | null;
  attested_ledger: number;
  countersigned: boolean;
  matches_file: boolean;
}

export interface VersionHistory {
  count: number;
  versions: HistoryVersion[];
  /** older versions not listed (only the newest MAX_VERSIONS are) */
  omitted: number;
}

export type SignatureCheck =
  | { ok: true; signer: string; exported_at: string; authorized_signer: boolean }
  | { ok: false; signer: string | null; problems: string[] };

export interface PackageResult {
  status: PackageStatus;
  valid: boolean;
  checks: Check[];
  warnings: string[];
  limitation: string;
  contract_id: string;
  recomputed_hash?: string;
  declared_hash?: string | null;
  package_id?: string | null;
  attestation?: Attestation | null;
  latest_version?: number;
  history?: VersionHistory | null;
  signature?: SignatureCheck | null;
  multisig?: MultisigResult | null;
}

export declare function verifyPackage(bundle: unknown, chain: ChainReader): Promise<PackageResult>;
export declare function versionHistory(chain: ChainReader, org: string, packageId: string, hash: string): Promise<VersionHistory>;

export type EvidenceStatus = "VALID" | "TAMPERED" | "NOT_IN_PACKAGE" | "PACKAGE_NOT_VALID" | "INVALID_FILE";

export interface EvidenceResult {
  status: EvidenceStatus;
  valid: boolean;
  checks: Check[];
  evidence_id?: string;
  recomputed_hash?: string;
  manifest_entry?: string;
  package?: PackageResult;
  note?: string;
  limitation?: string;
}

export declare function verifyEvidence(item: unknown, bundle: unknown, chain: ChainReader): Promise<EvidenceResult>;

export * from "./more.js";
export * from "./provenance.js";
import type { MultisigResult } from "./more.js";
