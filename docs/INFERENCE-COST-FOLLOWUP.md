# Is GLM-5.4 a cheaper equivalent? Follow-up

**Cheaper, yes: about half the price. Equivalent, not quite.** Most of the gap in the
[first benchmark](INFERENCE-COST.md) was the checker's fault, and is fixed. With the fix, new runs put GLM-5.4 at 92.7%
on the decisions that need the owner, against 97.3% for the existing model. Reading every accepted one then found six
from GLM-5.4 that changed the meaning, and two from the existing model.

The first benchmark's reports are unchanged. Everything here is separate, in `evaluation/followup/`.

## Original and updated checker, side by side

Same prompt, workbooks, models, settings and five repeats. The second run is 100 new calls, made 2026-12-21. Each run's
replies were judged by both checkers, so every column compares like with like.

Accepted, of the 110 decisions that need the owner:

| Model | First run, original checker | First run, updated | Second run, original | **Second run, updated** |
|---|---|---|---|---|
| `claude-opus-5-5` (existing) | 107 (97.3%) | 107 (97.3%) | 109 (99.1%) | **107 (97.3%)** |
| `zai-org/GLM-5.4` | 88 (80.0%) | 105 (95.5%) | 92 (83.6%) | **102 (92.7%)** |
| `openai/gpt-oss-120b` | 40 (36.4%) | 40 (36.4%) | 63 (57.3%) | **60 (54.5%)** |
| `Qwen/Qwen3-30B-A3B-Instruct-2507` | 33 (30.0%) | 31 (28.2%) | 19 (17.3%) | **19 (17.3%)** |

Accepted, of all 330:

| Model | First run, original checker | First run, updated | Second run, original | **Second run, updated** |
|---|---|---|---|---|
| `claude-opus-5-5` (existing) | 317 | 317 | 322 | **320 (97.0%)** |
| `zai-org/GLM-5.4` | 301 | 318 | 305 | **315 (95.5%)** |
| `openai/gpt-oss-120b` | 199 | 199 | 202 | **199 (60.3%)** |
| `Qwen/Qwen3-30B-A3B-Instruct-2507` | 132 | 124 | 76 | **73 (22.1%)** |

Original checker: commit `b5bb324`. Updated: `88a9664`, committed before the second run's results were read. Its rules were
tuned on the first run's replies, so the second run is the fair test.

## The 22 refusals

All 22 were read against SI's own draft. The full text of each, with the reason, is in `evaluation/followup/review.json`.

- **18 were harmless and are now accepted.** Each says a formula "could not be turned into a rule the application can
  follow". SI's draft says it "could not turn it into a rule for the application". Same question, answers and consequence.
- **3 are harmless and still refused** (1, 11, 20). They restate what SI says the application will leave out or keep. The
  checker cannot tell a true statement about the application from a false one, so only SI may make them.
- **1 did change the meaning** (10). It warns of "losing numbers your spreadsheet shows today"; the spreadsheet keeps them.

| # | Workbook | Decision | Phrase refused | Meaning | Updated checker |
|---|---|---|---|---|---|
| 1 | ar-payments, run 2 | results left out | "the application would not" | Kept | Refused |
| 2 | ar-payments, run 2 | not calculated: customer | "the application can follow" | Kept | Accepted |
| 3 | ar-payments, run 2 | not calculated: invoice | "the application can follow" | Kept | Accepted |
| 4 | ar-payments, run 3 | not calculated: customer | "the application can follow" | Kept | Accepted |
| 5 | ar-payments, run 3 | not calculated: invoice | "the application can follow" | Kept | Accepted |
| 6 | ar-payments, run 4 | not calculated: customer | "the application can follow" | Kept | Accepted |
| 7 | ar-payments, run 4 | not calculated: invoice | "the application can follow" | Kept | Accepted |
| 8 | ar-payments, run 5 | not calculated: customer | "the application can follow" | Kept | Accepted |
| 9 | ar-payments, run 5 | not calculated: invoice | "the application can follow" | Kept | Accepted |
| 10 | inventory-purchasing, run 5 | results left out | "the application cannot reproduce" | **Overstated** | Refused |
| 11 | job-costing, run 3 | results left out | "the new application would not" | Kept | Refused |
| 12 | job-costing, run 3 | not calculated: timesheet | "the application can use" | Kept | Accepted |
| 13 | job-costing, run 4 | not calculated: timesheet | "the application can follow" | Kept | Accepted |
| 14 | sales-commission, run 4 | not calculated: commissionCalc | "the application can follow" | Kept | Accepted |
| 15 | sales-commission, run 5 | not calculated: commissionCalc | "the application can follow" | Kept | Accepted |
| 16 | service-scheduling, run 2 | not calculated: schedule | "the application can follow" | Kept | Accepted |
| 17 | service-scheduling, run 2 | not calculated: visit | "the application can follow" | Kept | Accepted |
| 18 | service-scheduling, run 3 | not calculated: schedule | "the application can follow" | Kept | Accepted |
| 19 | service-scheduling, run 3 | not calculated: visit | "the application can follow" | Kept | Accepted |
| 20 | service-scheduling, run 4 | not calculated: schedule | "The application would only" | Kept | Refused |
| 21 | service-scheduling, run 5 | not calculated: schedule | "the application can follow" | Kept | Accepted |
| 22 | service-scheduling, run 5 | not calculated: visit | "the application can follow" | Kept | Accepted |

## What changed in the checker

**One thing is now allowed:** saying SI could *not* turn something into a rule "the application can follow", in any
similar words and from any provider. It must be one unbroken clause, and SI's own draft must say the same. "This could not be
kept, but it is now a rule the application can follow" is still refused.

**Testing the safeguards showed that some were missing.** The original checker accepted all of these; the updated one refuses them:

- treating the decision as made ("as you decided…");
- saying what an answer does ("if you say yes, nothing changes");
- turning an uncertainty into a promise ("these will be turned into rules soon");
- leaving out that SI could not do something;
- a claim hidden by a curly apostrophe ("SI can’t…").

So the updated checker is stricter overall: it accepts fewer rewordings from three of the four models in the second run.

## Is the accepted wording right?

All 209 owner decisions accepted from these two models in the second run were read with the model names hidden, and
judged before the names were revealed.

| | Existing | GLM-5.4 |
|---|---|---|
| Accepted, of 110 | 107 | 102 |
| Newly accepted because of the change | 0 | 10 |
| … of which changed the meaning | – | 0 |
| **Accepted but changed the meaning** | 2 | 6 |
| **Accepted and kept the meaning, of 110** | **105 (95.5%)** | **96 (87.3%)** |

With the first run's 18, that makes 28 newly accepted GLM-5.4 rewordings, all of which kept the meaning. The eight
that did not were accepted by the original checker too:

- **Existing (2):** "go ahead without these figures *for now*", which suggests they will come later.
- **GLM-5.4 (6):**
  - two say the answer decides whether a value can be relied on, when it is typed by hand either way;
  - two ask whether one example is right for every row;
  - one asks what a typed number was meant to do, not whether it should stand;
  - one says SI does not know how figures are worked out, when it only could not connect them to records.

All six of GLM-5.4's came in one of its five runs, in separate calls, so its true rate is uncertain.

**Still refused, second run, of all 330.** GLM-5.4, 15: says what the application will do (13), an uncounted number (1), more or
less than one question (1). Existing, 10: more or less than one question (5), an uncounted number (2), leaves out what SI
could not do (2), says what the application will do (1).

## Cost, second run

Prices and method are the first benchmark's: the providers' own token counts, no cache discount. Prices were checked
again on the day and had not changed.

| | Existing | GLM-5.4 | gpt-oss-120b | Qwen3-30B |
|---|---|---|---|---|
| Per workbook | $0.1046 | $0.0493 (52.9% less) | $0.0029 | $0.0011 |
| Per accepted rewording | $0.0082 | $0.0039 | $0.0004 | $0.0004 |
| Per owner decision accepted with its meaning kept | $0.0249 | $0.0128 (48.5% less) | not reviewed | not reviewed |
| Median seconds (range) | 32 (16–39) | 37 (21–77) | 9 (7–13) | 26 (10–89) |
| Failed calls, of 25 | 0 | 0 | 0 | 10 |

The per-decision row divides the whole cost of the calls by the owner decisions alone. GLM-5.4 cost 13% more than in the
first run because it reasoned at greater length. Across both runs it is 55.8% cheaper: about $59 per 1,000 interviews,
as a projection.

## Recommendation

**1. Is GLM-5.4 now sufficiently comparable?** Close enough to offer, not close enough to call equivalent. It passes the checker nearly
as often. But on this reading about one owner decision in eight was either refused or changed in meaning, against one
in 22.

**2. Does the lower cost justify making it the default?** No. It saves under six cents an interview, and a question that
misleads the owner costs more than that to put right. This replaces the first report's suggestion to default to it when
cost matters. Choose it where Nebius is required, or where volume makes $59 per 1,000 interviews matter.

**3. Should the existing model remain as a fallback?** It should remain as the default. An automatic fallback is not
justified: none of GLM-5.4's 50 calls failed, and SI's own words already cover a failure or a refusal.

**4. Is there evidence for routing?** No. There is one task and one call. A router could not see the six changed meanings
either, because the checker passed them.

gpt-oss-120b and Qwen3-30B remain unsuitable: 54.5% and 17.3% on the owner's decisions.

## Limits

- **The reviewer was the AI coding assistant that wrote the checker**, not a person, and it comes from the same company
  as the existing model. Hiding the names reduces that bias but does not remove it. The eight changed meanings are
  judgement calls. A person should read them, and the 22 refusals, in `review.json`.
- **Five synthetic workbooks, not customers' own.** This does not establish quality on real ones.
- **No owner took part.** Nothing here shows which wording an owner understands better.
- **The checker is a filter, not proof.** Eight of 209 accepted rewordings got past it.
- **The meaning review covers the second run only**, plus the first run's 22 refusals.
- **Small differences are not settled.** 110 decisions are 22 distinct ones asked five times.
- The test suite ran on the same machine during part of the second run, so its latency is slightly less clean.

## Repeating it

Every reply is committed, in `evaluation/followup/replies-run1.jsonl` and `replies-run2.jsonl`. This reproduces the scores
above without calling a model. Leave out the commit to use today's checker:

```bash
node scripts/benchmark-cost.ts rescore docs/evaluation/followup/replies-run2.jsonl <new dir> b5bb324
```

```bash
node scripts/benchmark-cost.ts report <new dir>
```

The first run's replies, scored by their own checker, reproduce the first report's `cost.md` exactly. To make new calls,
see [INFERENCE-COST.md](INFERENCE-COST.md).
