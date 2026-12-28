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

## Verify another agent's review

Both agents hold the same ordered, synthetic batch. The sender attaches the published V5 image, its manifest and just the receipt bundles needed to reproduce the unresolved cases. A receiver can check the packet **without a local copy of the sender's evidence or rule cards**.

```sh
npm ci --ignore-scripts --no-audit --no-fund
node scripts/transfer.mjs send samples/relay.json | node scripts/transfer.mjs receive samples/relay.json -
```

In two workspaces, save the sender's JSON output as a UTF-8 file and pass that filename in place of `-` on the receiver. Use a trusted copy of this release and the locked Node packages. The sender runs on the Node standard library. The receiver runs offline after installation.

| Expected result | How to check |
| --- | --- |
| 4 cases, 3 isolated | Replay the rows for overdraw, identity conflict and mixed currency separately. |
| 1 whole-batch case | Search all 16 deliveries for the missing parent. A single refund cannot show absence. |
| 4 proofs | Match each live MCP hit to its receipt, then check the CLI verification and citation. |

Try the same pipeline with `samples/gap.json` on both sides. Two payments require a single collision proof. The receiver also accepts an all-ready batch and verifies the image without issuing any rule queries.

The receiver pins the published manifest in [transfer.mjs](scripts/transfer.mjs), checks the image and bundles, and derives the required rules from its own batch. It mounts the image read-only, asks only the fixed public queries, and compares the results with the portable receipts. Packet paths never select local files. The CLI exits with a nonzero status on a mismatch.

A successful check reproduces the decisions, relevant positions and rule retrieval. A change to an unrelated field can leave the findings unchanged. The packet does not authenticate either party or prove that the two input files are byte-identical. It carries no callback payloads, amounts or payment IDs. Keep packets local because row positions and classifications can still be sensitive.

[Field guide](GUIDE.md) · [Review individual rows](GUIDE.md#hand-unresolved-cases-to-a-second-reviewer) · [Compare snapshots](GUIDE.md#compare-two-snapshots) · [Find interruptions](GUIDE.md#which-payments-lost-readiness) · [Input rules](GUIDE.md#adapt-the-fixture)

### When exports have different row orders

One agent exports arrival order. A second sorts by amount. For a complete snapshot, use the same installed tools with this command.

```sh
node scripts/snapshot.mjs send samples/relay.json | node scripts/snapshot.mjs receive samples/relay-sorted.json -
```

The receiver checks every normalized callback and its multiplicity, then verifies the four rule proofs. Read `cases` in **the receiver's row numbers**. The overdraw now points to rows 6, 7 and 10. Editing the amount on the first sorted row fails the check even though that payment is ready. [How the snapshot comparison works](GUIDE.md#match-reordered-exports)

### When an untouched payment changes status

An agent comparing two exports finds one changed event ID. Why did **two** payments become ready? Run this offline with Node alone.

```sh
node src/difference.mjs samples/gap.json samples/resolved.json
```

Four of five deliveries match. T91 used to share event `d` with T80. Compare the old rows 4 and 5 with the new rows 4 and 1. T91 now uses `e`. T80 has no row edits, yet its 900 minor units become available alongside 60 from T91. The EUR total increases by 960.

The report links the collision, retry and posting rules to their Knolo receipts. Run `npm run verify` after installation to replay those references. [Read the local report](GUIDE.md#explain-a-difference-between-exports) before sharing any output.

### Verify the change on another machine

The second reviewer has both exports but may lack the evidence directory. After installing the locked dependencies, try a round trip.

```sh
node scripts/compare.mjs send samples/gap.json samples/resolved.json | node scripts/compare.mjs receive samples/gap.json samples/resolved.json -
```

Look for two affected payments in `local.changes` and three verified receipts in `proofs`. The sender includes one image and a single copy of each required receipt. Each reviewer can sort either export independently. Keep the receiver's detailed output local. [What crosses the boundary](GUIDE.md#verify-a-pair-of-exports)

## Verify the knowledge pack

Install the locked CLI, Box and MCP dependencies once. No account, model, API key or hosted service is needed. The verification runs offline after installation.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run verify
node node_modules/@knolo/cli/bin/knolo.mjs receipt verify evidence/overdraw.receipt.json --pack evidence/skills.v5
node node_modules/@knolo/cli/bin/knolo.mjs receipt cite evidence/overdraw.receipt.json --pack evidence/skills.v5
```

The verifier mounts the shipped [V5 image](evidence/skills.v5) with its read-only [policy](evidence/policy.json) and starts the MCP server over stdio. It reissues each rule query, checks the returned object and text against the receipt and source card, then compares live CLI output against both saved JSON files. It tests the handoff on two batches, then checks rejection of an altered hit and a modified image using separate temporary files.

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

## Scope and attribution

This is a small, in-memory diagnostic tool for synthetic normalized snapshots. It assumes an upstream source has already authenticated records. It has no live provider adapter, persistence, money movement or accounting authority. Keep private customer records out of shared examples.

OpenAI Codex designed, implemented, documented and tested the entire example, including the six original rule cards and synthetic data. The toolchain follows the upstream [pack mount guide](https://github.com/HiveForensics-AI/knolo-core/blob/main/docs/guides/pack-share-mount.md) and [portable receipt guide](https://github.com/HiveForensics-AI/knolo-core/blob/main/docs/guides/receipt-bundle.md). Dependencies retain their own licenses.

The original code, documentation, synthetic examples and knowledge pack are licensed under [Apache-2.0](LICENSE).
