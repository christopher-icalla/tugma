#!/usr/bin/env node
/**
 * Prepares a local, throwaway TUGMA database for the archive recovery demo and
 * recording (docs/validation/reference-recovery): the demonstration
 * organization stands in for the synthetic one of event archive v1.0.0, and
 * its six synthetic packages are added, so "Sync from chain" reads their real
 * versions from the separate Testnet contract.
 *
 * Run the API with STELLAR_CONTRACT_ID=CDAAGUZXRMOUR5DUQ7OIZRPTIQIGXEMYE7IIX6NUSO4SWIYAWJWML6I3.
 * Refuses a database whose name doesn't contain "demo" or "test".
 *
 *   DATABASE_URL=postgresql://…/tugma_demo node scripts/reference-recovery-demo.js
 */
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { PrismaClient } = require('@prisma/client');

const DEMO_ORG_ID = 'org-tugma-demo-psp';
const url = process.env.DATABASE_URL ?? '';
if (!/demo|test/i.test(new URL(url).pathname)) {
  console.error(`Refusing to change a database whose name has neither "demo" nor "test": ${new URL(url).pathname}`);
  process.exit(1);
}

const refs = readFileSync(join(__dirname, '..', '..', 'docs', 'events', 'references', 'v1.0.0', 'references.jsonl'), 'utf8')
  .trim().split('\n').map((l) => JSON.parse(l));

async function main() {
  const prisma = new PrismaClient();
  try {
    const org = await prisma.organization.findUnique({ where: { id: DEMO_ORG_ID } });
    if (!org) throw new Error('Start the API once first, so it seeds the demonstration organization.');
    await prisma.organization.update({ where: { id: DEMO_ORG_ID }, data: { chain_org_id: refs[0].org } });
    for (const pkg of [...new Set(refs.map((r) => r.package_id))]) {
      const latest = refs.filter((r) => r.package_id === pkg).sort((a, b) => b.version - a.version)[0];
      const day = pkg.slice(4, 14);
      await prisma.evidencePackage.upsert({
        where: { id: pkg }, update: {},
        create: {
          id: pkg, organization_id: DEMO_ORG_ID, name: `Synthetic package ${day} (archive v1.0.0)`, period_start: day, period_end: day,
          controls_count: 0, transactions_count: 0, exceptions_count: 0, evidence_count: 0, completeness_score: 100,
          canonical_hash: latest.canonical_hash, generated_at: new Date('2026-12-16T07:00:00Z'), status: 'FINALIZED',
        },
      });
    }
    console.log(`Organization now known on-chain as ${refs[0].org}; 6 synthetic packages ready. Sync each from chain in Reports.`);
  } finally {
    await prisma.$disconnect();
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
