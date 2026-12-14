import { px } from "./style.mjs";

// v4.1 styles for the pages that became tabs (board, Todo, settings, org, cron, limits, palette).
export const css = px(String.raw`
/* ---- a page inside a pane tab ---- */
.h-p1>.h-intab,.h-p1>.h-intab-row,.h-p1>.h-settab{flex:1;min-height:0}
.h-intab{padding:var(--s3) var(--s5) 0}
.h-intab .h-h1{font-size:var(--fs-xl);line-height:1.75rem}
.h-intab .h-pagehead{padding-bottom:var(--s3)}
.h-intab-row{display:flex;min-width:0}
.h-intab-row>.h-intab{flex:1;min-width:0}
/* board as a tab */
.h-intab.h-page--board{padding-top:var(--s3)}
.h-intab .h-board{padding-bottom:var(--s3);overflow-x:auto}
.h-intab .h-filterbar__search{width:128px}
.h-intab .h-filterbar{flex-wrap:nowrap;min-width:0}

/* ---- Settings tab: section navigation inside the tab ---- */
.h-settab{display:grid;grid-template-columns:216px minmax(0,1fr);min-width:0}
.h-setnav{display:flex;flex-direction:column;gap:var(--s2);min-height:0;padding:var(--s3) var(--s2) var(--s3) var(--s3);border-right:1px solid var(--separator);overflow:auto}
.h-setnav__t{font-size:var(--fs-xl);line-height:1.75rem;font-weight:600;letter-spacing:-.015em;padding:0 var(--s2)}
.h-setnav__l{display:flex;flex-direction:column;gap:1px}
.h-setnav__i{display:flex;align-items:center;gap:var(--s2);height:32px;padding:0 var(--s2);border-radius:var(--r-md);color:var(--ink-2);font-size:var(--fs-sm);text-decoration:none;white-space:nowrap}
.h-setnav__i:hover{background:var(--hover);color:var(--foreground)}
.h-setnav__i.is-on{background:var(--accent-soft);color:var(--accent-soft-foreground);font-weight:600}
.h-setmain{display:flex;flex-direction:column;min-width:0;min-height:0}
.h-setmain__h{display:flex;align-items:center;gap:var(--s3);padding:var(--s3) var(--s5) var(--s2);max-width:680px;min-height:52px}
.h-setmain__h .h-h2{font-size:var(--fs-lg);line-height:1.5rem}
.h-setmain__scroll{flex:1;min-height:0;overflow:auto;padding:0 var(--s5) var(--s4)}
.h-setmain__scroll>*{max-width:640px}
.h-sset--tab{margin:0}
/* ---- Org as a tab: the map becomes a left-spine tree so it fits beside the 340px detail panel ---- */
.h-orgpage.h-intab-row{display:grid;grid-template-columns:minmax(0,1fr) 360px}
.h-intab-row .h-orgdetail{margin:var(--s3);padding:var(--s4)}
.h-intab-row .h-od__head .h-bigav{width:44px;height:44px;font-size:1.375rem}
.h-intab-row .h-od__name .h-h2{font-size:var(--fs-lg);line-height:1.5rem;white-space:nowrap}
.h-intab .h-orgmap{min-width:0;align-items:stretch}
.h-intab .h-lead{justify-content:flex-start}
.h-intab .h-dept--lead .h-node{width:208px}
.h-intab .h-stem{align-self:flex-start;margin-left:24px}
.h-intab .h-depts{grid-template-columns:minmax(0,1fr);gap:var(--s3);padding:0 0 0 40px}
.h-intab .h-depts::before{left:24px;right:auto;top:0;bottom:auto;bottom:86px;border-top:0;border-left:2px solid var(--line)}
.h-intab .h-dept:not(.h-dept--lead){display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--s2)}
.h-intab .h-dept:not(.h-dept--lead)::before{top:24px;left:-16px;width:16px;height:0;border-left:0;border-top:2px solid var(--line)}
.h-intab .h-dept__h{grid-column:1 / -1}
.h-intab .h-dept__r{display:contents}
.h-intab .h-dept__r::before,.h-intab .h-dept__r>li::before{display:none}
/* ---- Cron as a tab: one column of owner groups, scrolling inside the tab ---- */
.h-intab .h-cgrid{grid-template-columns:minmax(0,1fr);gap:var(--s4);padding-bottom:var(--s4)}
.h-intab .h-crow__w{white-space:nowrap}
.h-intab .h-cronbar{padding-bottom:var(--s3)}
/* scroll regions contain their own visually hidden inputs */
.h-intab .h-cgrid,.h-intab .h-orgscroll,.h-setmain__scroll,.h-setnav,.h-intab .h-board,.h-intab .h-col__list,.h-intab-row .h-orgdetail{position:relative}
/* ---- Limits as a tab: two cards a row so engine names stay on one line ---- */
.h-intab .h-limits{grid-template-columns:repeat(2,minmax(0,1fr))}
/* ---- Todo tab at two-thirds width (pane 1): feed + properties rail ---- */
.h-p1>.h-todotab{flex:1;min-height:0}
.h-todotab>.h-crumbbar{padding:var(--s2) var(--s4) var(--s2) var(--s5)}
.h-todotab .h-todopage__body{max-width:none;column-gap:var(--s5);padding:0 var(--s3) 0 var(--s5)}
.h-todotab .h-todomain__scroll{padding:var(--s3) 0 var(--s3)}
.h-todotab .h-todomain .h-cmtbox{margin:0 0 var(--s3)}
.h-todotab .h-todorail{margin:var(--s3) 0}
.h-todotab .h-todohead--md{padding-bottom:var(--s2)}
.h-todotab .h-todotabs .tabs__tab{padding:0 9px;font-size:.8125rem}
.h-todotab .h-todotabs .h-count{margin-left:4px}
.h-todotab .h-todotabs{overflow-x:auto;scrollbar-width:none}
/* ---- Activity: run lines (never numbered run cards) ---- */
.h-runline{display:flex;gap:var(--s3);align-items:flex-start}
.h-runline__b{display:flex;flex-direction:column;gap:var(--s2);flex:1;min-width:0}
.h-runline__t{display:flex;align-items:center;gap:var(--s2);flex-wrap:wrap;font-size:var(--fs-sm);font-weight:500;line-height:1.25rem}
.h-runline__t .h-when{margin-left:auto}
.h-runline .h-handoff{padding:var(--s2) var(--s3);border-radius:var(--r-md);background:var(--surface-secondary)}
.h-runline.is-live .h-run__now{background:var(--accent-soft)}
`);
