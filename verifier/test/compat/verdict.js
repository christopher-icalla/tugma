/**
 * The comparable part of a result: the status and the few facts each fixture
 * pins down. Library, CLI and browser results are all reduced to this shape,
 * so a difference between interfaces shows up as a plain inequality.
 */
export function verdict(fixture, result) {
  const e = fixture.expected;
  if (fixture.kind === "provenance") {
    const { archive, provenance } = result;
    return {
      status: archive.status,
      references: archive.counts,
      provenance: provenance?.summary ?? null,
    };
  }
  const v = { status: result.status, valid: result.valid };
  if ("latest_version" in e) v.latest_version = result.latest_version;
  if ("history_count" in e) v.history_count = result.history?.count;
  if ("signer" in e) v.signer = result.signature?.signer ?? null;
  return v;
}

/** What verdict() must return for a fixture. */
export function expectedVerdict(fixture) {
  const { exit, valid, status, ...rest } = fixture.expected;
  if (fixture.kind === "provenance") return { status, references: rest.references, provenance: rest.provenance };
  return { status, valid, ...rest };
}
