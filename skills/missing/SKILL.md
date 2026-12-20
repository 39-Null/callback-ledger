# Missing capture and orphan refund

For each distinct refund, resolve its parent as a capture inside the same merchant and payment after deduplication. A refund can arrive before its capture. Search the entire batch before declaring the parent absent.

If any parent is missing, mark the payment PENDING unless a harder conflict requires HOLD. Report the unresolved capture ID and affected refund operations. Withhold the entire payment from bookable totals and replay a new complete snapshot when the missing event arrives. A capture attached to another payment cannot be borrowed to clear this one.
