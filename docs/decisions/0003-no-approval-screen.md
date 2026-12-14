# ADR 0003: No human approve / edit / reject screen

Status: accepted.

Context: the skill's design checklist normally asks for a human review gate. The brief says nobody at Anchorline is awake when the US market is open and the system must run completely on its own.

Decision: no approval screen. Human control is (1) the condition-change email channel (verified Karthik mail), (2) the code risk gate and kill switches, and (3) full transparency on /karthik: every gate check, the halt/flatten status, the job health strip, and every email outcome including "NOT applied". Orders are final (no undo).

Consequences: Check 07 (Judgment Protected) is satisfied by the gate and the email channel, not by a person clicking approve. Recorded in docs/PREBUILD_PACK.md.
