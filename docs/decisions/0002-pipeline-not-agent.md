# ADR 0002: Pipeline, not an agent

Status: accepted (from the brief; not reopened).

Context: the LLM must read and score news and parse emails, but one bad decision could hurt the portfolio.

Decision: a fixed pipeline. The LLM gets no tools, returns JSON validated by a schema (API structured outputs, then zod in code), and never places, sizes or cancels orders. The risk gate (`lib/risk/gate.ts`) is pure code.

Consequences: no agent framework, no retry loops in prompts, bounded cost. The model can only lower its own influence (unsure, error) never raise it past the gate.
