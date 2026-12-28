/**
 * Browser entry point for @tugma/verify: everything in the Node.js entry except
 * the helpers that import the Stellar SDK themselves. Pass the SDK's browser
 * build (globalThis.StellarSdk) to createChainReader.
 *
 *   import { createChainReader, verifyPackage, TESTNET } from "@tugma/verify/browser";
 *   const chain = createChainReader(StellarSdk, TESTNET);
 */
export { canonicalJson } from "./canonical.js";
export { sha256Hex } from "./hash.js";
export { createChainReader, createFailover, normalizeAttestation, withRetry } from "./chain.js";
export { verifyMany, describeRow } from "./bulk.js";
export { diffManifests, diffPackages } from "./diff.js";
export { auditSigners, MAX_AUDIT_VERSIONS } from "./signers.js";
export { checkAttestationSigners, createHorizonSigners, isMultisigAccount, readAttestationSigners, LABELS as MULTISIG_LABELS } from "./multisig.js";
export { verifyEvidence, EVIDENCE_FORMAT } from "./evidence.js";
export { exportMessage, parseExportMessage, checkExportSignature } from "./signature.js";
export { checkReference, REJECT, REFERENCE_FORMAT, REFERENCE_FORMAT_VERSION } from "./reference.js";
export { verifyReferenceArchive, horizonTransactions, REFERENCE_ARCHIVE_FORMAT, REFERENCE_ARCHIVE_FORMAT_VERSION } from "./archive.js";
export { referenceProvenance } from "./provenance.js";
export { verifyPackage, versionHistory, MAX_VERSIONS, LIMITATION, EXPORT_FORMAT, EXPORT_FORMAT_VERSION } from "./verify.js";
export { TESTNET } from "./network.js";
