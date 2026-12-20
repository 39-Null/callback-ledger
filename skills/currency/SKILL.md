# Mixed currency isolation

A payment in this protocol uses exactly one three-letter currency code. Inspect both captures and refunds. When more than one code appears, return HOLD with the observed codes. Do not convert units, infer a rate or add the numbers.

Across payments, calculate one total per merchant and currency. All amounts are positive integer minor units. The input system is responsible for the exponent of each currency. A quoted decimal, a negative amount or an unsafe integer is invalid input and must be rejected before replay.
