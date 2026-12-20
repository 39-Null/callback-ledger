# Identity collision and conflicting payloads

Use this rule when a merchant reuses an event ID for different payments or operations, or when an operation has more than one economic meaning. Compare every record in the complete batch. Mark all affected payments HOLD and withhold their net amounts. A duplicate that matches only one of two conflicting messages cannot break the tie.

For a reused event, report two incompatible claims and the merchant's event ID. For a reused operation, report two distinct normalized payloads within its payment. Contact the source system for reconciliation before interpreting another snapshot. A first-write or last-write choice would make the result depend on delivery order.
