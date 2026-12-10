# Provider project selection evidence

Continues Order master issue #2. Live run 48491290598 reached project selection, but its generic project_missing_or_ambiguous diagnostic does not identify a missing project, duplicate name, invalid ID or canonical-ID collision. No one of those causes is confirmed by that log.

The selector now distinguishes these cases and attaches bounded public metadata for the known Control ID or explicitly FBMN-named candidates only. It reports exact-name counts, case-only counts, supported/unsupported ID shape, and public candidate name/ID. It does not print provider rows, token values, URLs, unrelated project names, stack traces or the raw CLI response. Four local selector tests cover exact matching, case-sensitive refusal, all failure classes, bounded output and redaction. Existing Node CI runs the new tests too.

Selection remains strict: same workspace, same exact names, pinned Control project ID, no alias collision. No case-fold fallback, guessed project ID, production unlock, Firebase change, cloud preview, migration or provider write is added. This patch repairs the evidence gap; a successful live run is not claimed. After reviewed merge and green main CI, the existing exact-owner `/inspect fbmn providers <main SHA>` read-only command can collect the missing facts without changing provider state.
