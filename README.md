# Callback Ledger

**A payment can look solvent while one capture has been refunded too far.** The supplied batch shows how it happens. Payment `elm/T22` has captures of 500 and 2,200 minor units. Its three refunds total 670. A payment-level check would accept the remaining 2,030. All three refunds target the first capture.

The replay tool places that payment on hold and identifies two refunds that together exceed their capture. R2 and R3 total 540. Neither refund alone exceeds 500. An agent can retrieve the governing rule and replay its Knolo receipt offline.

## Run the example

Use Node.js 22.23.2 or a current Node.js 22+ release. Run from the repository root. The demo, JSON replay and tests use the Node standard library.

```sh
npm run demo
node src/diagnose.mjs samples/relay.json elm/T22
node src/reconcile.mjs samples/relay.json --cut 2
node src/reconcile.mjs samples/relay.json --cut 5
npm test
```

The first two messages are refunds without their capture. At the second cut the capture has arrived three times under two delivery IDs. The net is 620. Replay all 16 messages to see the remaining cases.

| Merchant and payment | Decision | Reason |
| --- | --- | --- |
| ash/T17 | READY · EUR 12 | A different merchant may use the same event ID |
| elm/T17 | READY · USD 620 | Two duplicate deliveries suppressed |
| elm/T22 | HOLD | Two refunds alone breach capture C2 |
| elm/T29 | HOLD | Operation C1 has conflicting amounts |
| elm/T37 | PENDING | Capture C4 is missing |
| elm/T47 | HOLD | One payment includes EUR and USD |

Amounts are in minor units. A withheld amount is `null`. Zero means a valid payment was fully refunded. Replaying a snapshot replaces its earlier result.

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

Only delivery positions, case classifications, counts and fixed rule references leave the replay stage. Keep reports local since positions can still be sensitive. A successful check means the same findings and references were reproduced. Other input fields can change without affecting them. For independent verification of rule retrieval see [Verify the knowledge pack](#verify-the-knowledge-pack).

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

## Verify the knowledge pack

Install the locked CLI, Box and MCP dependencies once. No account, model, API key or hosted service is needed. The verification runs offline after installation.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run verify
node node_modules/@knolo/cli/bin/knolo.mjs receipt verify evidence/overdraw.receipt.json --pack evidence/skills.v5
node node_modules/@knolo/cli/bin/knolo.mjs receipt cite evidence/overdraw.receipt.json --pack evidence/skills.v5
```

The verifier mounts the shipped [V5 image](evidence/skills.v5) with its read-only [policy](evidence/policy.json) and starts the MCP server over stdio. It reissues each rule query, checks the returned object and text against the receipt and source card, then compares live CLI output against both saved JSON files. It also tests rejection of an altered hit and a modified image using separate temporary files.

| Published pin | Value |
| --- | --- |
| SHA-256 | `3052193abcc65fc805cf66de291e98698da6db196e012d5059c99d2cdd6713a2` |
| State root | `sha256-e67e462ef0f84c21319c40b56bb01830907cf0c95ff57c7518110d10c172d805` |

The [manifest](evidence/manifest.json) lists every query, receipt ID and bundle hash. Knolo checks the integrity and replay of a rule retrieval. The [independent tests](test/reconcile.test.mjs) check the economic calculations. Neither establishes that a provider actually settled a payment.

| Query | Rule | Receipt | CLI output |
| --- | --- | --- | --- |
| `duplicate delivery` | [retry](skills/retry/SKILL.md) | [bundle](evidence/retry.receipt.json) | [verify](evidence/retry.verify.json) · [cite](evidence/retry.cite.json) |
| `identity collision` | [collision](skills/collision/SKILL.md) | [bundle](evidence/collision.receipt.json) | [verify](evidence/collision.verify.json) · [cite](evidence/collision.cite.json) |
| `orphan refund` | [missing](skills/missing/SKILL.md) | [bundle](evidence/missing.receipt.json) | [verify](evidence/missing.verify.json) · [cite](evidence/missing.cite.json) |
| `mixed currency` | [currency](skills/currency/SKILL.md) | [bundle](evidence/currency.receipt.json) | [verify](evidence/currency.verify.json) · [cite](evidence/currency.cite.json) |
| `overdraw partial` | [overdraw](skills/overdraw/SKILL.md) | [bundle](evidence/overdraw.receipt.json) | [verify](evidence/overdraw.verify.json) · [cite](evidence/overdraw.cite.json) |
| `bookable snapshot` | [post](skills/post/SKILL.md) | [bundle](evidence/post.receipt.json) | [verify](evidence/post.verify.json) · [cite](evidence/post.cite.json) |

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

## Scope and attribution

This is a small, in-memory diagnostic tool for synthetic normalized snapshots. It assumes an upstream source has already authenticated records. It has no live provider adapter, persistence, money movement or accounting authority. Keep private customer records out of shared examples.

OpenAI Codex designed, implemented, documented and tested the entire example, including the six original rule cards and synthetic data. The toolchain follows the upstream [pack mount guide](https://github.com/HiveForensics-AI/knolo-core/blob/main/docs/guides/pack-share-mount.md) and [portable receipt guide](https://github.com/HiveForensics-AI/knolo-core/blob/main/docs/guides/receipt-bundle.md). Dependencies retain their own licenses.

The original code, documentation, synthetic examples and knowledge pack are licensed under [Apache-2.0](LICENSE).
