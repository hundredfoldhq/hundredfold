---
name: research-desk-report
description: Record research findings, write them up and check them in the research desk's format. Use it when you collect sources, write a report from findings, or check somebody's claims.
---

# Findings, report and check

Each claim keeps its source from the first note to the final page. That is what makes it possible to check.

## 1. Record the findings

One row for each claim:

| Claim | Source | Date | What the source says | How sure |
|---|---|---|---|---|
| One sentence, one fact | Title and link | When it was published | The words that support it | High, medium or low |

- **High:** the original source says it plainly, or two independent sources agree.
- **Medium:** one good source.
- **Low:** old, indirect or disputed.

Below the table, list where sources disagree and what you looked for but could not find.

## 2. Write the report

```markdown
# <The question>

**Answer:** two sentences.
**How sure:** high, medium or low, and the main reason.

## What it rests on
The few findings that carry the answer, each with its link.

## What points the other way
Findings that disagree, and why they don't change the answer, or how they might.

## What we don't know

## Sources
```

## 3. Check it

1. Ask the Fact-checker with `spawn_session`, so that you keep the Todo. Send the report **and** the table of findings.
2. They mark each claim: Holds, Overstated, Wrong or Could not check.
3. Fix it, then go back to the same chat with `send_to_session` and say what changed.
4. Only a report marked **Ready** goes to the operator. Name anything that could not be checked.
