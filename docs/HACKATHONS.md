# Hackathons: what fits, and what they share

Researched 2026-12-21. **None of the official rules pages on Devpost could be read** (they refuse automated access).
Each fact below is marked **S** (the sponsor's own page or repository) or **U** (search extract or third party: check
it on the official page before committing). Nothing here has been entered or registered.

| | Deadline | Key requirements | Fit |
|---|---|---|---|
| **Nebius AI Builder** | 11 Mar 2027; time zone not found (U) | Runtime call to Token Factory or a Nebius deployment; public repo with an OSI licence; working demo; video; significant update if existing (U, partly from a sister event's rules). Judging criteria and IP terms not found | **Best** |
| **Cognizant Open Agentic Web** | 11 Jan 2027 (U: 08:00 PST) | A site publishing an agent network that **runs in the visitor's browser**, own-key access, consent before contact, passes `check_site.mjs` ([S](https://github.com/cognizant-ai-labs/agentic-web)) | Partial |
| **Twilio Voice AI** | 25 Jan 2027 17:00 PT (U) | Conversation Relay, Agent Connect, Media Streams or SIP; callable number; public repo; video up to 3 min; new since 1 Dec (U) | Partial |
| **Cloud9 x JetBrains** | 12 Jan 2027 (U) | A JetBrains tool; esports theme (U) | None: skip |
| **AWS Partnerships re:Imagined** | 20 Jan 2027 (U) | Employees of AWS partners only (U) | Only if you are one |

Sources for U: [Nebius](https://nebiusaibuilderhackathon.devpost.com/rules), [Twilio](https://parsecailabs.com/en/blog/twilio-voice-ai-hackathon-2027/),
[Cloud9](https://cloud9.gg/cloud9-and-jetbrains-renew-partnership-bringing-back-skys-the-limit-hackathon/), [AWS and dates](https://starwish.ing/blog/upcoming-hackathons).

## Scores (1 poor, 5 good; our judgement)

| | Nebius | Cognizant | Twilio | Cloud9 |
|---|---:|---:|---:|---:|
| Existing fit | 4 | 2 | 2 | 1 |
| Little work remaining | 3 | 2 | 2 | 1 |
| Reuse in the product | 5 | 3 | 4 | 1 |
| Commercial value | 5 | 3 | 4 | 1 |
| Low technical risk | 3 | 3 | 2 | 2 |
| Time to a credible demo | 4 | 2 | 2 | 1 |
| Prize (listed) | $50,000 | $13,000 (S) | $30,000 | $25,000 |
| Certainty of the rules | 2 | 4 | 3 | 2 |

## Recommendation: Nebius, with the benchmark as the story

"We ran SI on 80 real accounting workbooks. It refuses rather than guess, and here is every result." Deterministic
analysis finds what is known and unknown; a model on Nebius words the owner's questions; SI checks each wording against
the evidence and rejects what the evidence does not support; the owner decides; the application is tested with inputs it
has never seen. The model call is already real ([INFERENCE-COST-FOLLOWUP.md](INFERENCE-COST-FOLLOWUP.md)). Today's
result (1 of 80) is honest but not a winning demo; the missing capabilities in
[ACCOUNTING-BENCHMARK.md](ACCOUNTING-BENCHMARK.md) are what would make it one, and they are product work we need anyway.

Before entering: read the official rules; add an OSI licence (**this repository has none**, and choosing one is the
owner's decision); have a public demo (hosted AppBoundry does not run applications yet); use our own workbooks on video.

## Shared capabilities, and who owns each

| Capability | Layer | Used by |
|---|---|---|
| Refusal, coverage and evidence; the benchmark | SI | Nebius; a grounded tool for Cognizant |
| Read-only "examine this workbook" tool over MCP | FeltKit exposes it, AppPort describes it | Cognizant, any agent |
| Cross-origin (CORS) access to that tool | FeltKit | Cognizant: a browser cannot call it today |
| Pause, approval and resume exactly once | Org EVE | Twilio |
| Voice adapter for Conversation Relay | Org EVE channel | Twilio only: build only if entering |
| Who is calling, and what they may do | AuthBoundry; no second identity system | Twilio, all |
| Running generated applications in public | AppBoundry | Nebius demo, all |

AuthBoundry was not inspected. Facts about Org EVE come from its repository, not from running it.
