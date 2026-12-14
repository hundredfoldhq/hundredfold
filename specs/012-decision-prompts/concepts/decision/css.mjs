// Layout and placement for the decision card and the screens built around it. HeroUI's classes draw the controls;
// every colour is a Hero token. Spacing is the 4px scale (var(--s1..s8)); radii are --r-sm..--r-xl.
import { px } from "../../../../docs/design/hero-theme/mockups/concepts/hero-plus/style.mjs";

export const css = px(String.raw`
/* ============ the card ============ */
.dp{display:flex;flex-direction:column;gap:var(--s3);padding:var(--s4);border-radius:var(--r-lg);background:var(--surface-secondary);color:var(--foreground);min-width:0;width:100%;text-align:left}
.dp__head{display:flex;align-items:center;gap:var(--s2);min-height:28px;min-width:0}
.dp__head .chip{flex:none}
.dp__mark{display:inline-flex;width:28px;height:28px;flex:none;align-items:center;justify-content:center;border-radius:50%;background:var(--accent-soft);color:var(--accent-soft-foreground)}
.dp__by{flex:1;min-width:0;font-size:var(--fs-sm);line-height:1.25rem;color:var(--ink-2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dp__by strong{color:var(--foreground);font-weight:600}
.dp__hint{flex:1;min-width:0;font-size:var(--fs-sm);color:var(--ink-2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dp__q{font-size:var(--fs-md);line-height:1.5rem;font-weight:600;letter-spacing:-.005em;text-wrap:pretty}
.dp__q.is-dim{color:var(--ink-2);font-weight:500}
.dp__ctx{font-size:var(--fs-sm);line-height:1.5;color:var(--ink-2);margin-top:calc(var(--s1) * -1)}
.dp__num{display:inline-flex;width:24px;height:24px;flex:none;align-items:center;justify-content:center;border-radius:var(--r-sm);background:var(--surface);color:var(--foreground);font-size:var(--fs-xs);font-weight:600;font-variant-numeric:tabular-nums;box-shadow:var(--surface-shadow)}
.dp__num--on{background:var(--accent-foreground);color:var(--accent)}
.dp__num--ok{background:var(--success-soft);color:var(--success-soft-foreground);box-shadow:none}
.dp__other{display:flex;align-items:center;gap:var(--s2)}
.dp__other .input{flex:1;min-width:0}
.dp__send{flex:none}
.dp__end{display:flex;align-items:center;justify-content:space-between;gap:var(--s3)}
.dp__foot{display:flex;align-items:flex-start;gap:6px;font-size:var(--fs-xs);line-height:1rem;color:var(--ink-2)}
.dp__foot .ic{margin-top:1px}
.dp__open{white-space:nowrap}
.dp__result{display:flex;align-items:flex-start;gap:var(--s2);font-size:var(--fs-sm);line-height:1.25rem}
.dp__result .h-st{margin-top:2px}
.dp__result strong{font-weight:600}
.dp__via{color:var(--ink-2)}
.dp__why{display:block;color:var(--ink-2)}
.dp__alert{align-items:flex-start}
.dp__alert .alert__title{font-weight:600}
.dp button:focus-visible,.dp input:focus-visible{outline:2px solid var(--focus);outline-offset:2px}

/* a readable, non-interactive option list: readonly cards and the record of what was offered */
.dp__static{display:flex;flex-direction:column;gap:var(--s2)}
.dp__static li{display:grid;grid-template-columns:24px minmax(0,1fr);gap:var(--s3);align-items:start}
.dp__stxt{display:flex;flex-direction:column;min-width:0}
.dp__slab{font-weight:500;line-height:1.5rem;display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.dp__sdet{font-size:var(--fs-sm);color:var(--ink-2);line-height:1.4}
.dp__static li:not(.is-chosen):not(:only-child) .dp__slab{color:var(--foreground)}
.dp--answered .dp__static li:not(.is-chosen) .dp__slab,.dp--stale .dp__static li:not(.is-chosen) .dp__slab{color:var(--ink-2);font-weight:400}
.dp__others{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:var(--fs-xs);color:var(--ink-2)}
.dp__oth{padding:2px 8px;border-radius:999px;background:var(--surface);color:var(--ink-2)}

/* ---- Variant A: stacked option rows, each a full-width button, detail under the label ---- */
.dpA__list{display:flex;flex-direction:column;margin:0 calc(var(--s4) * -1)}
.dpA__list>li{border-top:1px solid var(--separator)}
.dpA__list>li:last-child{border-bottom:1px solid var(--separator)}
.dpA__opt{display:grid;grid-template-columns:24px minmax(0,1fr) auto auto;grid-template-areas:"num txt chip chev";column-gap:var(--s3);align-items:center;width:100%;min-height:56px;padding:10px var(--s4);border:0;background:none;text-align:left;cursor:pointer;transition:background-color .15s}
.dpA__opt:hover{background:var(--hover)}
.dpA__opt:focus-visible{outline-offset:-2px}
.dpA__txt{display:flex;flex-direction:column;min-width:0}
.dpA__lab{font-weight:500;line-height:1.375rem}
.dpA__opt.is-rec .dpA__lab{font-weight:600}
.dpA__det{font-size:var(--fs-sm);line-height:1.35;color:var(--ink-2)}
.dpA__opt>.dp__num{grid-area:num}.dpA__txt{grid-area:txt}.dpA__chip{grid-area:chip;display:flex}.dpA__chev{grid-area:chev;display:flex;color:var(--ink-2)}

/* ---- Variant B: one button per option, the recommended one is the primary button ---- */
.dpB__grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:var(--s3);align-items:stretch}
.dpB__cell{display:flex;flex-direction:column;gap:6px;min-width:0}
.dpB__flag{display:flex;align-items:flex-end;min-height:22px}
.dp .button.dpB__btn{height:auto;min-height:48px;flex:none;white-space:normal;justify-content:flex-start;text-align:left;gap:var(--s2);padding:var(--s2) var(--s3);line-height:1.3}
.dpB__det{font-size:var(--fs-xs);line-height:1.4;color:var(--ink-2)}

/* ---- Variant C: compact. The recommended answer is one click; everything else opens in place ---- */
.dpC__quick{display:flex;flex-direction:column;gap:var(--s3)}
.dpC__rec{display:flex;flex-wrap:wrap;align-items:center;gap:6px var(--s2)}
.dpC__reclab{display:inline-flex;align-items:center;gap:var(--s2)}
.dpC__recdet{flex-basis:100%;font-size:var(--fs-sm);line-height:1.4;color:var(--ink-2)}
.dpC__acts{display:flex;flex-wrap:wrap;gap:var(--s2)}
.dpC__list{display:flex;flex-direction:column;margin:0 calc(var(--s4) * -1)}
.dpC__list>li{border-top:1px solid var(--separator)}
.dpC__opt{display:grid;grid-template-columns:24px minmax(0,1fr) auto;grid-template-areas:"num txt chip";column-gap:var(--s3);align-items:center;width:100%;min-height:44px;padding:var(--s2) var(--s4);border:0;background:none;text-align:left;cursor:pointer;line-height:1.4}
.dpC__opt:hover{background:var(--hover)}
.dpC__opt:focus-visible{outline-offset:-2px}
.dpC__opt>.dp__num{grid-area:num}.dpC__txt{grid-area:txt;min-width:0}.dpC__chip{grid-area:chip;display:flex}
.dpC__det{color:var(--ink-2)}
.dpC__det::before{content:"\2013";margin:0 .5em}
.dp__end .dp__foot{min-width:0}
.dpC__toggle{white-space:nowrap;flex:none;display:inline-flex;align-self:flex-start;align-items:center;gap:6px;min-height:32px;padding:0 var(--s2);margin-left:calc(var(--s2) * -1);border:0;border-radius:var(--r-sm);background:none;color:var(--ink-2);font-size:var(--fs-sm);font-weight:500;cursor:pointer}
.dpC__toggle:hover{background:var(--hover);color:var(--foreground)}

/* ---- in a Todo comment: the comment header says who and when, the card carries the state ---- */
.dp-cmt__tag{font-size:var(--fs-xs);color:var(--ink-2)}
.dp-cmt .h-cmt__b{min-width:0}
.dp-cmt .dp{margin-top:6px;max-width:640px}
.dp--todo .dp__head{min-height:24px}
.dp-cmt__h{display:flex;align-items:baseline;gap:var(--s2);flex-wrap:wrap}

/* ---- in Needs-you: the Todo header is the card's first row, so there is one card, not a card in a card ---- */
.dp__todo{display:flex;align-items:center;gap:var(--s2);min-width:0;padding-bottom:var(--s3);border-bottom:1px solid var(--separator);margin:0 calc(var(--s4) * -1);padding-left:var(--s4);padding-right:var(--s4)}
.dp__ttl{flex:1;min-width:0;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dpn{display:flex;flex-direction:column;min-height:0;flex:1;padding:var(--s5) var(--s6) 0}
.dpn__scroll{flex:1;min-height:0;overflow:auto;padding-bottom:var(--s6)}
.dpn__col{width:100%;max-width:680px;margin:0 auto;display:flex;flex-direction:column;gap:var(--s3)}
.dpn__group{display:flex;align-items:center;gap:var(--s2);padding:var(--s2) 0 var(--s1);font-weight:600}
.dpn__group .h-count{margin-left:2px}
.dpn__entry{display:flex;flex-direction:column;gap:var(--s3)}
.dpn__quote{display:flex;align-items:flex-start;gap:var(--s2);font-size:.9375rem;line-height:1.55}
.dpn__quote .ic{margin-top:4px;color:var(--ink-2)}
.dpn__acts{display:flex;align-items:center;gap:var(--s2)}
.dpn .h-pagehead{padding-bottom:var(--s3)}
.dpn__lead{max-width:680px;margin:0 auto var(--s2);width:100%}

.dp .button--secondary{background:var(--surface);box-shadow:var(--surface-shadow)}
.dp .button--secondary:hover{background:var(--hover)}
.dp .dp__alert.alert{background:none;box-shadow:none;border:0;border-radius:0;padding:0;gap:var(--s2)}
.dp__alert.alert--warning .alert__indicator{color:var(--warning-soft-foreground)}
.dp-status{display:flex;flex-direction:column;align-items:flex-start;gap:4px}

/* ---- phone ---- */
.dp--m .dpA__opt{grid-template-columns:24px minmax(0,1fr) auto;grid-template-areas:"num txt chev" ". chip chev";align-items:start;row-gap:6px}
.dp--m .dpA__opt>.dp__num{margin-top:2px}
.dp--m .dpA__chev{align-self:center;grid-row:1 / span 2}
.dp--m .dpA__chip{justify-self:start}
.dp--m .dp__hint,.dp--m .dp__foot,.dp--m .dp__by .h-when,.dp--m .dp__by-x{display:none}
.dp--m{padding:var(--s4) var(--s4) var(--s3);gap:var(--s3)}
.dp--m .dpA__opt{min-height:64px;padding-top:var(--s3);padding-bottom:var(--s3)}
.dp--m .dpB__grid{grid-template-columns:minmax(0,1fr);gap:var(--s3)}
.dp--m .dpB__cell{gap:4px}
.dp--m .dpB__flag{min-height:0}
.dp--m .dpB__flag:empty{display:none}
.dp--m .dp .button.dpB__btn,.dp--m.dp .button.dpB__btn{min-height:48px}
.dp--m .dpC__opt{min-height:56px;grid-template-areas:"num txt" ". chip";align-items:start;row-gap:6px;grid-template-columns:24px minmax(0,1fr)}
.dp--m .dpC__opt>.dp__num{margin-top:1px}
.dp--m .dpC__chip{justify-self:start}
.dp--m .dpC__det{display:block}
.dp--m .dpC__det::before{content:none}
.dp--m .dpB__btn{width:100%}
.dp--m .dpC__acts{flex-direction:column}
.dp--m .dpC__acts .button{width:100%;justify-content:center}
.dp--m .dpC__toggle{min-height:44px}
.dp--m .dp__other .input{min-height:44px}
.dp--m .dp__send{min-height:44px}
.dp--m .dp__open{display:inline-flex;align-items:center;min-height:44px}
.dp--m .dp__foot{font-size:var(--fs-xs)}
.h-m .dp__other .input{min-height:44px}

/* phone chat / Todo containers that hold the card */
.dpm-thread{display:flex;flex-direction:column;justify-content:flex-end;min-height:100%}
.dpm-thread>.h-thread__col{margin-top:auto}
.h-m--chat{grid-template-rows:52px 52px 44px minmax(0,1fr) auto}
.h-mtabs-sc{position:sticky;top:calc(var(--s1) * -1);z-index:2;background:var(--surface)}
.dpm-todo-note{display:flex;align-items:center;gap:var(--s2);color:var(--ink-2);font-size:var(--fs-xs)}

/* ---- idle composer: no running turn, so no Queue / Send now switch and no stop button ---- */
.dp-idle .h-composer__mode,.dp-idle .h-stop{display:none}

/* ---- voice (phone): the shipped caption line + mic control, restyled; large Yes / No ---- */
.h-m--voice{grid-template-rows:52px auto minmax(0,1fr) auto}
.dpv__bar{display:flex;align-items:center;gap:var(--s2);padding:0 var(--s4) var(--s2)}
.dpv__bar .chip{flex:none}
.dpv__time{font-size:var(--fs-xs);color:var(--ink-2);font-variant-numeric:tabular-nums}
.dpv__thread{min-height:0;overflow:auto;display:flex;flex-direction:column;justify-content:flex-end;padding:var(--s2) var(--s4) var(--s3);gap:var(--s3)}
.dpv__say{display:flex;flex-direction:column;gap:var(--s2);min-width:0}
.dpv__who{display:flex;align-items:center;gap:var(--s2);font-size:var(--fs-xs);color:var(--ink-2)}
.dpv__who strong{color:var(--foreground);font-weight:600}
.dpv__line{line-height:1.5}
.dpv__read{display:flex;flex-direction:column;gap:var(--s2);padding:var(--s3) var(--s4);border-radius:var(--r-lg);background:var(--surface-secondary)}
.dpv__read ol{display:flex;flex-direction:column;gap:6px}
.dpv__read li{display:grid;grid-template-columns:24px minmax(0,1fr);gap:var(--s3);align-items:center;line-height:1.4}
.dpv__read li.is-heard .dp__num{background:var(--accent);color:var(--accent-foreground)}
.dpv__read li.is-heard{font-weight:600}
.dpv__read .chip{margin-left:6px}
.dpv__me{align-self:flex-end;display:flex;flex-direction:column;align-items:flex-end;gap:2px;max-width:85%}
.dpv__me .h-bubble{display:flex;align-items:center;gap:var(--s2)}
.dpv__panel{display:flex;flex-direction:column;gap:var(--s3);padding:var(--s4);margin:0 var(--s3);border-radius:var(--r-xl);background:var(--surface-secondary)}
.dpv__panel .button--secondary{background:var(--surface);box-shadow:var(--surface-shadow)}
.dpv__ask{font-size:var(--fs-md);line-height:1.5rem;font-weight:600}
.dpv__yn{display:grid;grid-template-columns:1fr 1fr;gap:var(--s3)}
.dpv__yn .button{width:100%;justify-content:center;min-height:56px;font-size:var(--fs-md);font-weight:600;gap:var(--s2)}
.dpv__later{display:flex;justify-content:center}
.dpv__later .button{min-height:44px}
.dpv__caption{display:flex;align-items:center;gap:var(--s3);padding:var(--s2) var(--s4) var(--s3)}
.dpv__status{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.dpv__status b{font-weight:600;font-size:var(--fs-sm)}
.dpv__status span{font-size:var(--fs-xs);color:var(--ink-2)}
.dpv__mic{display:inline-flex;width:44px;height:44px;flex:none;align-items:center;justify-content:center;border-radius:50%;background:var(--accent-soft);color:var(--accent-soft-foreground)}
.dpv__end{flex:none}
.dpv__done{display:flex;flex-direction:column;gap:var(--s2)}
`);
