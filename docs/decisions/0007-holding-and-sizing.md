# ADR 0007: Holding period and sizing interpretation (ASSUMED)

- Entry day = trading day 1; sell at the OPEN of trading day 3 (max_hold_days default 3); never after the pilot end; anything that would pass 18 Dec closes at the 18 Dec CLOSE. max_hold_days = 1 sells at the close of the entry day.
- Size = 5% + (score - min) / (1 - min) x 3%, so 5% to 8% at the default 10% cap; band scales with the cap (50% to 80% of it). Quantity is computed at price x 1.05 so an opening gap cannot push a fresh position over the cap.
- Drift: a position above the cap is trimmed back to 80% of the cap at the next opportunity; 9.9% is inside the cap and is not trimmed (reading of the brief's "9.9% after drift trimmed" case, listed in Open items).
- Cash: buys only from `cash` (never buying power, so never margin) minus queued buys minus the 15% reserve.
