# Callback Ledger field guide

Run the commands from the repository root. See [the quick start](README.md) for image pins, verified receipts and installation.

## Hand unresolved cases to a second reviewer

A reviewer looking only for interruptions misses T37. That payment has never been ready. To cover **every payment currently on hold or pending**, create a local handoff and check it against the same ordered batch. Use a UTF-8 shell for redirection.

```sh
node src/review.mjs samples/relay.json > review.json
node src/review.mjs samples/relay.json --check review.json
```

The check returns `{"checked":4,"isolated":3,"wholeBatch":1}`. Row numbers start at one. The receiving agent can locate each case by its first delivery and retrieve the rule via `references[rule]`.

| First seen | Primary rule | Rows to inspect | Verification |
| ---: | --- | --- | --- |
| 6 | overdraw | 6, 9, 10 | One capture and the two refunds exceeding it |
| 11 | collision | 11, 12 | The same operation has two amounts |
| 13 | missing | 13 | Search the whole batch for the missing capture |
| 14 | currency | 14, 15 | One payment has two currencies |

The checker rebuilds the report and its Knolo references locally, then replays each `rows` witness on its own. Each uses the fewest deliveries for the selected rule. Conflicting identity takes priority, followed by mixed currency, overdraw and missing capture. Among overdrawn captures the shortest witness wins. A `batch` case contains only a lead. A refund by itself cannot establish that its parent is absent.

In a standalone review, only delivery positions, case classifications, counts and fixed rule references leave the replay stage. Keep reports local since positions can still be sensitive. A successful check means the same findings and references were reproduced. Other input fields can change without affecting them. For independent verification of rule retrieval see [Verify the knowledge pack](README.md#verify-the-knowledge-pack).

## Match reordered exports

Use `scripts/snapshot.mjs` when two reviewers have the same complete deliveries in different orders. Keep the original arrival order for timelines and interruption analysis. The snapshot command discards chronology.

```sh
node scripts/snapshot.mjs send samples/relay.json > handoff.json
node scripts/snapshot.mjs receive samples/relay-sorted.json handoff.json
```

A receiver needs its own export, the trusted scripts and locked dependencies. It can work offline with no local rule cards or receipts. It verifies the image, replays the canonical review and checks each required rule through Knolo. The returned `cases` identify positions in its own export, starting at one.

| First local row of the payment | Rule | Local rows | Interpretation |
| ---: | --- | --- | --- |
| 2 | missing | 2 | Only the full export can establish absence |
| 4 | overdraw | 6, 7, 10 | Two refunds exceed the capture |
| 8 | currency | 8, 9 | The two currencies conflict |
| 14 | collision | 14, 15 | The operation has two amounts |

For example, row 4 is the first delivery for that payment in the sorted file. It need not be part of the smallest witness. Equally good witnesses are selected in canonical order, then translated back. Repeated identical deliveries map to successive local occurrences.

### Snapshot encoding

1. Validate every callback with the same schema as reconciliation. Encode each as a compact JSON array in this order — `merchant, payment, operation, kind, parent, currency, amount, event`. Use JSON null for the absent capture parent.
2. Sort the tuple strings in ascending UTF-16 code unit order. Fields use the restricted ASCII alphabet in the input rules. Keep every copy. Hash the UTF-8 bytes of `callback-snapshot/v1`, one LF, and the tuple strings joined by LF. The empty list ends after the first LF.
3. Send the format, the lowercase SHA-256 hex digest and the ordinary review packet for that canonical order. Positions inside the nested packet refer to canonical order. Use the outer receiver's output to find rows locally.

The two commands accept distinct formats. The snapshot digest detects missing or changed rows when comparing against a trusted envelope. Anyone able to replace the envelope could recompute a digest. It provides no sender authentication. Even a digest can permit guesses about a known batch. Keep both files local and use only synthetic inputs for demos.

## Explain a difference between exports

Use `node src/difference.mjs BEFORE AFTER` on two normalized arrays stored on the same machine. One path can be `-` for standard input. Keep the report local. It includes IDs and amounts. The installed tool reads the two files and the local rule evidence without sending callback data to MCP.

| Field | Meaning |
| --- | --- |
| `matched` | Number of exact copies common to both exports, ignoring field order and delivery order. |
| `removed` and `added` | Unmatched one-based positions in BEFORE and AFTER respectively. The earliest identical copies pair first. An edited record appears on both lists, potentially under different payments. |
| `shared` | Merchant events claimed by multiple payments on at least one side whose claimant set changed. One local row per payment identifies each claimant. |
| `changes` | Payments with unmatched rows or a changed shared event. Either status summary can be null when the payment is absent. A retry can change row counts while leaving the net unchanged. |
| `totalChanges` | Nonzero differences in READY totals, after minus before, in minor units as decimal strings. Each merchant and currency stays separate. |
| `references` | One published receipt per distinct rule in the affected summaries, including the rules for resolved holds. |

For the supplied `gap.json` and `resolved.json`, inspect `shared[0]` first, then follow event `d` into both entries of `changes`. The same delivery can appear in both exports while the other claimant changes. Replaying both complete exports catches that indirect effect. Reversing the inputs makes the EUR change −960.

The comparison assumes neither source is authoritative. It reports unmatched copies without guessing which side made a correction. Review a discrepancy with the source system before taking action. A receipt confirms which rule was retrieved. It cannot establish that either export is complete or truthful.

## Verify a pair of exports

Suppose two teams have the same before and after exports. Their row orders differ. Send the rule evidence once and let the receiver reconstruct the changes against its own files. The receiver needs the trusted scripts and installed dependencies. It can work offline without the sender's rule directory.

```sh
node scripts/compare.mjs send samples/gap.json samples/resolved.json > comparison.json
node scripts/compare.mjs receive samples/gap.json samples/resolved.json comparison.json
```

1. Keep the two exports local to each reviewer. Transfer only `comparison.json`. Use UTF-8. A single filename can be `-` for standard input.
2. Check `proofs`. Collision applies to two payments before the correction. Posting applies to both afterward. Retry applies to T80. A payment counts once for each applicable rule even if it appears on both sides.
3. Inspect `local.shared` and `local.changes` at the receiving end. For example, reverse both arrays on the receiver only. T91 now points to old row 1 and new row 5. T80 still has no edits. The total change remains +960 EUR minor units.
4. Exchange the order of the two files on the receiving command alone. The command should fail. To review the inverse change, generate a fresh packet with the inputs reversed.

The `callback-comparison/v1` packet carries the two ordered snapshot digests, affected payment count, per-rule counts, fixed references, manifest, image and required receipt bundles. It omits callback fields, local positions and amounts. Digests and counts can still reveal information about a known batch. Use synthetic data here. The detailed receiver result includes identifiers and amounts.

The receiver checks both complete exports, including unchanged rows and repeated deliveries. It derives the rule set from all affected payment summaries on both sides. An unchanged multiset still requires image verification but no rule lookups. Use the [single snapshot review](GUIDE.md#match-reordered-exports) to inspect unresolved cases that remain unchanged.

Knolo verifies each required rule through local MCP retrieval, receipt replay and citation. The comparison itself runs in the local scripts. Both reviewers are responsible for the origin and completeness of their files. This exchange provides no sender authentication.

## Compare two snapshots

```sh
node src/changes.mjs samples/relay.json 9 10
```

At nine deliveries, T22 is READY with 2,280 USD minor units. Delivery ten adds a refund of 250. That puts capture C2 over its limit, so the entire 2,280 leaves the ready total. The JSON shows which decision changed, the net change for each affected merchant and currency, and the two relevant rule receipts. Use the `post` receipt to inspect the earlier rule and `overdraw` for the hold.

Both numbers count deliveries from the start of the same ordered batch. To compare the first two refunds with the later capture, try `2 5`. A shared event ID can invalidate a payment outside the newly arrived rows, so the tool recomputes both snapshots. Changes concern status, currency, net amount or the set of applicable rules. More copies of an already detected retry can leave all four unchanged. Totals omit zero changes. A delta describes the difference between snapshots and must never be applied as a payment instruction.

The report omits individual callback payloads. It still contains merchant IDs, payment IDs and amounts. Keep it local. Before emitting JSON the command checks the pack digest and cross-checks the referenced bundles and citations against the local manifest. Use the published pin below and run the full verifier for independent replay.

## Which payments lost readiness?

A reviewer may have an entire batch and no payment ID to investigate. Run one scan to find **every payment that was READY and later became PENDING or HOLD**.

```sh
node src/interruptions.mjs samples/gap.json
node src/interruptions.mjs samples/relay.json
```

The first example has two payments. Only one lost readiness. Find it by looking at delivery 1 in the original file. A refund put the payment on pause at delivery 2. The missing capture arrived at 3, restoring readiness. A shared event ID put the same payment on hold at 5. The other claimant was never ready, so it has no interruption to report.

| First seen | Pause starts | Ready again | Rule to inspect |
| ---: | ---: | ---: | --- |
| 1 | 2 | 3 | `references.missing` |
| 1 | 5 | Still on hold | `references.collision` |

Positions count **all** deliveries starting at one. In this example `unavailable` is 2 because the affected payment was unavailable after deliveries 2 and 5. An episode keeps a list of changes to the status or reasons during that pause. An open episode has `resumedAt: null`. Use `firstSeen` to locate the payment locally and `references` to look up the corresponding Knolo queries and receipts. The report omits IDs, amounts and currencies. Positions and causes may still be sensitive.

For the second example, three payments lost readiness and none recovered. To see all unresolved cases, including payments that were never ready, use `node src/reconcile.mjs samples/relay.json`.

The scan groups validated deliveries by payment while tracking event ownership across each merchant. An identity conflict permanently blocks both claimants. A blocked payment can still claim new events. The scan keeps tracking those IDs and processes each payment's own timeline only once. The tests compare the report with full snapshot replay at every cut for all 5,040 orders of seven deliveries.

## Find a gap that a comparison misses

Suppose the net amount at the end of a shift is unchanged. Was the payment continuously ready? Try the five synthetic deliveries in [gap.json](samples/gap.json).

```sh
node src/changes.mjs samples/gap.json 1 3
node src/timeline.mjs samples/gap.json oak/T80
```

The first command reports no change. At cuts 1 and 3 the payment is READY for 900 minor units. The timeline reconstructs what happened in between.

| After delivery | Status | Applicable rules | What changed |
| --- | --- | --- | --- |
| 1 | READY | post | The first capture arrived |
| 2 | PENDING | missing | A refund arrived before its own capture |
| 3 | READY | post | The second capture offset that refund |
| 4 | READY | post, retry | The provider repeated the second capture under a new event ID |
| 5 | HOLD | collision | A different payment reused the new event ID |

A window covers all prefix lengths from `from` through `through`, inclusive. The first window starts when the selected payment appears. Windows split on changes in status or the set of rules. Amount-only changes stay in the same window. Use the snapshot tool to inspect exact amounts at a chosen cut.

The timeline scans the batch once. It indexes the selected payment's operations and watches event IDs across that merchant, including IDs first seen on another payment. It still validates every record after a hold. The report contains arrival positions and rule references but omits the input IDs, currencies and amounts. Positions can still reveal activity patterns. Keep reports local. No callback enters the knowledge pack.

For an agent investigating this example, use the fixed query in `references.missing` to retrieve the [missing capture rule](skills/missing/SKILL.md). At delivery 5 switch to `references.collision`. The commands below replay the underlying evidence independent of the timeline. A receipt verifies retrieval of the rule. The conclusions about the five deliveries come from the local replay.

```sh
node node_modules/@knolo/cli/bin/knolo.mjs receipt verify evidence/missing.receipt.json --pack evidence/skills.v5
node node_modules/@knolo/cli/bin/knolo.mjs receipt cite evidence/collision.receipt.json --pack evidence/skills.v5
```

### Rebuild from the six source cards

```sh
npm run build
node scripts/verify.mjs rebuild
```

The build copies just the six named cards to an isolated working directory, creates a skills-only image with `knolo-box`, and exports it under Apache-2.0. A second mount runs six searches and exports redacted query bundles. Fresh artifacts go to `rebuild/` and scratch mounts under `.tmp/`. The shipped evidence remains untouched. Receipt IDs, timestamps and bundle hashes can change between builds. Compare rebuilt evidence with its own manifest.

The query text remains visible after redaction. Only fixed rule queries enter Knolo. The payment records stay in the replay process.

## Adapt the fixture

Run `node src/reconcile.mjs FILE` for a machine-readable decision report, or use `-` for standard input. Use a UTF-8 array of normalized records like [the synthetic fixture](samples/relay.json). Keep JSON object keys unique. Each event contains these fields.

| Field | Contract |
| --- | --- |
| `merchant`, `payment`, `event`, `operation` | Case-sensitive IDs of 1–64 ASCII letters, digits, underscores, periods or hyphens |
| `kind` | `capture` or `refund` |
| `amount` | Positive integer token in minor units up to 9,007,199,254,740,991. Totals use BigInt and serialize to strings |
| `currency` | Three uppercase ASCII letters. The caller supplies the appropriate unit convention |
| `parent` | Required only on refunds. Identifies the capture operation in this payment |

The parser rejects repeated field names in a single record, including names written with JSON escapes and repeated values that happen to agree. Identical callbacks in separate records still follow the retry rules. Unknown fields and malformed records stop the entire replay. A merchant-scoped event ID must map to a single payment, operation and payload. Within one payment the same operation may be delivered under several event IDs, but its kind, amount, currency and parent must agree. Identity conflicts take precedence because no canonical sequence exists. Currency conflicts and excess refunds take precedence over missing parents. Only READY payments contribute to per-merchant, per-currency totals.

For each overdraw, sort refunds by descending amount with operation ID as a stable tie-breaker. The first prefix above the capture amount uses the fewest possible refunds. Any shorter subset sums to at most the corresponding earlier prefix. The tests compare this result with exhaustive subset search on 100 payments and replay all 120 orderings of the first five deliveries.

