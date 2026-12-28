import type { Attestation, ChainReader, EvidencePackage, PackageResult, PackageStatus, SignatureCheck, StellarSdk } from "./index.js";

// ---------------------------------------------------------------- batch

export interface BatchEntry {
  name: string;
  bundle?: unknown;
  error?: string;
}

export interface BatchRow {
  name: string;
  status: PackageStatus;
  valid: boolean;
  error: string | null;
  result: PackageResult | null;
}

export interface BatchResult {
  total: number;
  valid: number;
  all_valid: boolean;
  counts: Partial<Record<PackageStatus, number>>;
  rows: BatchRow[];
}

export declare function verifyMany(entries: BatchEntry[], chain: ChainReader): Promise<BatchResult>;
export declare function describeRow(row: BatchRow): string;

// ---------------------------------------------------------------- diff

export interface ListDiff {
  key: string;
  added: string[];
  removed: string[];
  changed: { id: string; before: string | null; after: string | null }[];
}

export interface ManifestDiff {
  identical: boolean;
  lists: ListDiff[];
  fields: { field: string; before: unknown; after: unknown }[];
}

export interface PackageSide {
  package_id: string | null;
  recomputed_hash: string;
  matches_declared: boolean;
  attestation?: { version: number; package_id: string; attested_at: string | null; countersigned: boolean } | null;
}

export declare function diffManifests(before: unknown, after: unknown): ManifestDiff;
export declare function diffPackages(before: unknown, after: unknown, chain?: ChainReader | null): Promise<{ ok: boolean; error?: string; before?: PackageSide; after?: PackageSide } & Partial<ManifestDiff>>;

// ---------------------------------------------------------------- signers

export declare const MAX_AUDIT_VERSIONS: number;

export interface SignerAudit {
  org: string;
  package_id: string;
  version_count: number;
  omitted: number;
  ok: boolean;
  problems: string[];
  notes: string[];
  versions: {
    version: number;
    hash: string;
    attester: string;
    attested_at: string | null;
    attested_ledger: number;
    verifier: string | null;
    verified_at: string | null;
    multisig: MultisigResult | null;
    issues: string[];
  }[];
  wallets: { address: string; attested: number[]; countersigned: number[]; authorized_now: boolean | null }[];
  signer_changes: unknown;
  contract_id: string;
}

export declare function auditSigners(chain: ChainReader, org: string, packageId: string, options?: { events?: boolean }): Promise<SignerAudit>;

// ---------------------------------------------------------------- two-party attestations

export declare const MULTISIG_LABELS: Readonly<{ tugma: string; reviewer: string }>;

export type MultisigStatus = "TWO_PARTY" | "INSUFFICIENT" | "SINGLE_KEY" | "NOT_ATTEST" | "TX_NOT_FOUND";

export interface MultisigResult {
  multisig: true;
  status: MultisigStatus;
  ok: boolean;
  account_id: string;
  thresholds?: { low: number; med: number; high: number };
  required_weight?: number;
  signed_weight?: number;
  signers: { key: string; weight: number; role: string | null; label: string; signed: boolean }[];
  master_weight?: number;
  unknown_signatures?: number;
  transaction?: { hash: string; ledger: number };
  problems: string[];
  note?: string;
}

export declare function isMultisigAccount(account: unknown): boolean;
export declare function checkAttestationSigners(
  sdk: StellarSdk,
  input: { account: unknown; transaction: { hash: string; ledger: number; envelope_xdr: string }; attestation: Attestation; contractId: string; networkPassphrase: string },
): MultisigResult;
export declare function createHorizonSigners(
  sdk: StellarSdk,
  options: { horizonUrl: string; contractId: string; networkPassphrase: string },
  fetchJson?: (url: string) => Promise<unknown>,
): (attestation: Attestation) => Promise<MultisigResult | { multisig: false }>;
export declare function readAttestationSigners(chain: ChainReader, attestation: Attestation): Promise<{ signers?: MultisigResult; error?: string }>;

// ---------------------------------------------------------------- signed exports

export declare function exportMessage(fields: { package_id: string; org: string; canonical_hash: string; network_passphrase: string; exported_at: string }): string;
export declare function parseExportMessage(message: string): Record<string, string> | null;
export declare function checkExportSignature(bundle: EvidencePackage, recomputedHash: string, chain: ChainReader): Promise<SignatureCheck | null>;
