# Callback retry and duplicate delivery

Use this rule when messages repeat. Scope the transport event ID to a merchant. Scope the economic operation ID to a merchant and payment. A replay of one event counts once. A second event carrying the same operation and the same payload also counts once. Never group solely by amount or time.

Compare the normalized kind, integer amount in minor units, currency and parent capture. If the payloads disagree, use the conflict rule and hold the payment. Retain every distinct event ID on the surviving operation and report how many deliveries were suppressed.

Example. Two deliveries of E1 and a delivery of E2 all describe capture C1 for 850. Record 850 once, with two suppressed messages. A distinct C2 for 850 contributes another 850.
