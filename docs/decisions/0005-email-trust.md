# ADR 0005: Email trust requires aligned authentication

Status: accepted.

Context: the brief says act only on mail From squad_1@pg27.mesaschool.co with dkim=pass or spf=pass. A DNS check on 2026-12-15 showed pg27.mesaschool.co publishes DMARC `p=none`, so Gmail delivers spoofed mail. An attacker can obtain dkim=pass for their OWN domain while forging the From line.

Decision: verified = exactly one From address equal to KARTHIK_EMAIL, AND the topmost Authentication-Results header is Gmail's (`mx.google.com`), AND it shows dkim=pass with a signing domain aligned with the From domain, or spf=pass with an aligned envelope domain. Lower (possibly forged) Authentication-Results headers are ignored. Unverified mail is stored and listed in the evening report as "Other emails (ignored)", never parsed by the LLM, never answered.

Risk: if Karthik's mail ever arrives without aligned DKIM/SPF it will be ignored; the dashboard email log shows the exact reason so this is visible. Genuine Google Workspace mail from that domain signs with `d=pg27.mesaschool.co` (google._domainkey record exists), so it should verify.
