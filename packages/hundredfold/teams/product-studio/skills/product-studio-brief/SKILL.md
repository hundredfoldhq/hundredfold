---
name: product-studio-brief
description: Write a one-page product brief and pass the work between product, design, build, writing and review. Use it when somebody brings a new idea, or when you hand your part to the next person.
---

# The one-page brief

One page that every department works from. If it doesn't fit on a page, the first version is too big.

## Write it

```markdown
# <Name of the thing>

**Who it is for:** one kind of person, in one situation.
**What they can't do today:** one or two sentences.
**What they will be able to do:** one or two sentences.

## The first version
- What it does. Three to five lines, each something a person can try.

## Not in the first version
- What we are leaving out, so that nobody builds it by accident.

## Done when
- Checks that anybody could carry out, one per line.

## Still open
- Questions, and who can answer them.
```

Show it to the operator and wait for a yes. Then put it in the Todo's description, so that everyone reads the same one.

## Pass the work on

Each sub-task gives the next person three things:

1. a link to the brief, or the Todo it is in;
2. what was made before them, and where to find it;
3. what "done" means for their part.

| From | To | Hand over |
|---|---|---|
| Product Lead | Product Designer | The brief |
| Product Designer | Product Developer | The design, with its empty, error and phone versions |
| Content Writer | Product Developer | The exact words, and where each goes |
| Product Developer | Product Reviewer | How to open it, and what is known not to work |
| Product Reviewer | Product Lead | Ready or Not ready, with the findings |

When you ask the Product Reviewer for a check, use `spawn_session`, so that you keep the Todo. Go back to the same chat with `send_to_session`
after a fix.

If something in the brief turns out to be wrong, change the brief first. Then tell everyone who is working from it.
