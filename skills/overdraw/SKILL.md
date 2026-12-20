# Overdraw and partial refunds

After deduplication, compare each capture's amount against the sum of its own refunds. Equality is valid. Leave other captures out of this test, even within the same payment. A positive aggregate balance can conceal a refund exceeding its parent.

When the sum exceeds the capture, mark the entire payment HOLD. Provide the parent ID and amount, the excess, and a smallest-count witness. To construct the witness, sort positive refunds by decreasing amount and then ID. Take the shortest prefix whose total exceeds the cap. No shorter subset can have a larger sum than the preceding prefix.
