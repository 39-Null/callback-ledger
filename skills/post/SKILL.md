# Bookable snapshot and settlement candidate

Produce a candidate balance only when every event and operation has one meaning, all currencies agree, every refund points to a capture in the same payment, and no capture has been overdrawn. Use each economic operation once. Subtract distinct refunds from distinct captures in integer minor units. The resulting net may be zero.

Record each contributing operation and its distinct delivery IDs. Treat the result as a replacement snapshot. Never add the same snapshot to an earlier one. A future snapshot may invalidate an earlier candidate. This local example has no persistent state and cannot authorize transfers or establish settlement at a provider.
