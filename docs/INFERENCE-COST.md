# Does Nebius make SI cheaper to run?

**Yes, by more than half, but from a small base.** GLM-5.4 on Nebius costs $0.044 per workbook interview against
$0.106 for `claude-opus-5-5`. It is accepted a little less often overall, and noticeably less often on the decisions
that matter most, mainly because of one phrase the checker refuses.

Measured 2026-12-21: 100 real calls, five runs of the five synthetic workbooks on each of four models, with the same
prompt, limits and checker. Full tables, tokens and prices: [evaluation/cost.md](evaluation/cost.md). Usage of every
call: `evaluation/cost.json`. Price sources: `evaluation/pricing.json`.

| Model | Accepted | On decisions that need the owner | Per workbook | Versus existing | Per accepted rewording |
|---|---|---|---|---|---|
| `claude-opus-5-5` (existing) | 96.1% | 97.3% | $0.1058 | – | $0.0083 |
| Nebius `zai-org/GLM-5.4` | 91.2% | 80.0% | $0.0436 | 58.8% less | $0.0036 |
| Nebius `openai/gpt-oss-120b` | 60.3% | 36.4% | $0.0029 | 97.2% less | $0.0004 |
| Nebius `Qwen/Qwen3-30B-A3B-Instruct-2507` | 40.0% | 30.0% | $0.0012 | 98.8% less | $0.0002 |

What this buys is plainer wording. SI finds, groups and explains every decision without a model, for nothing; a refused
rewording falls back to SI's own words. So a lower acceptance rate costs clarity, never correctness or coverage.

## Answers

**1. Is GLM-5.4 cheaper for this workload?** Yes: 54% to 64% less in each of the five runs. Its price per token is 65%
to 78% lower, but it writes twice as many tokens (84% of its output is reasoning), which gives some of that back.

**2. Is the difference meaningful after quality?** In proportion, yes: 57% less per accepted rewording. In money, only
at volume: about $62 per 1,000 interviews. The quality gap is real under the current checker. Of GLM-5.4's 22 refusals
on owner decisions, 18 are for one phrase, "a rule the application can follow", which the checker reads as a statement
about what the application will do. By reading them, that phrase is harmless. Without those 18, GLM-5.4 would stand at
106 of 110 against 107. That is a calculation, not a result: the checker was not changed for this comparison.

**3. Is `gpt-oss-120b` attractive despite its acceptance rate?** Not for this job. It is the cheapest per accepted
rewording after Qwen, and three to four times faster. But it fails on about two in three of the decisions that need the
owner, and only 1 of its 25 interviews reached 90%. Saving a further four cents does not justify that.

**4. Does Qwen3-30B offer a useful tradeoff?** No. It got nothing accepted in 13 of 25 interviews, including all five
on `ar-payments`, mostly because it returned evidence in the wrong form.

**5. One provider, or task-based routing?** One. SI has one model task, so there is nothing to route. The most routing
could save over GLM-5.4 is about four cents an interview. FeltKit already lets each environment choose its provider,
which is enough. Look again if SI gains a second, different model task.

## Recommendation

1. **Use GLM-5.4 as the default** when keeping inference cost low matters. Keep the existing model where the best
   wording on the owner's decisions matters more than six cents.
2. **Before switching everywhere, settle the one phrase:** have the checker allow "a rule the application can follow", with
   tests, then repeat this benchmark on both models.
3. **Then try less reasoning.** If GLM-5.4 kept its quality without any, an interview would cost about $0.012. That is
   arithmetic, not a measurement, and SI cannot ask for it yet: FeltKit's `generate` has no such setting.
4. **Do not optimise further for cost.** At these prices the model is not what makes SI expensive or cheap. Finding the
   questions an owner should be asked, and does not see today, is worth more.

## What this does not show

- **No owner took part.** Acceptance means a rewording passed the checker, not that anyone understood it better.
- **Costs are computed, not invoiced:** the providers' token counts at published prices. Nebius's public price page
  could not be read automatically; the prices come from Nebius's own model list. Compare one day with both consoles.
- **Five synthetic workbooks** of 12 to 14 decisions. Larger workbooks cost more. The projections in the report assume
  workbooks like these.
- **Caching is left out of the headline.** Nebius caches repeated prompts automatically, so these repeat runs would be
  billed 10% less for GLM-5.4 than shown. A first interview would not get that.
- **A cost SI cannot see:** FeltKit's receipt drops cached and reasoning tokens. The benchmark records them itself.

## Repeating it

```bash
SI_ASSIST_LABEL=nebius-glm SI_ASSIST_ENDPOINT=https://api.tokenfactory.nebius.com/v1 SI_ASSIST_MODEL=zai-org/GLM-5.4 SI_ASSIST_KEY=… node scripts/benchmark-cost.ts run <dir> 5
```

Run it once per model into the same folder, with the comparison model labelled `existing`. Check `pricing.json` against
its sources, then:

```bash
node scripts/benchmark-cost.ts report <dir> docs/evaluation
```
