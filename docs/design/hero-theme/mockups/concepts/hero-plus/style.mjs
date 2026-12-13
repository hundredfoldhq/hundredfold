// Hero v3. Layout and placement only; HeroUI's own classes draw the controls, every colour is a HeroUI token.
// Signature: the grey --background canvas holds the 56px rail; the work sits on rounded --surface panels inset from it,
// with a gutter of canvas between panes. Secondary regions inside a panel are --surface-secondary wells, not bordered boxes.
const raw = String.raw`
:root{
  --s1:4px;--s2:8px;--s3:12px;--s4:16px;--s5:20px;--s6:24px;--s8:32px;
  --r-sm:8px;--r-md:12px;--r-lg:16px;--r-xl:24px;
  --fs-xs:.75rem;--fs-sm:.875rem;--fs-md:1rem;--fs-lg:1.125rem;--fs-xl:1.375rem;--fs-2xl:1.75rem;
  --font:Inter,var(--font-sans);
  --mono:"JetBrains Mono",var(--font-mono);
  --ink-2:var(--muted);
  --hover:color-mix(in oklab,var(--default) 70%,transparent);
  --line:color-mix(in oklab,var(--foreground) 18%,transparent);
}
html{color-scheme:light}
body{font-family:var(--font);font-size:var(--fs-sm);line-height:1.5;background:var(--background);color:var(--foreground);overflow:hidden;font-feature-settings:"cv11","ss03"}
.h-sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
.h-mono,.h-id,.h-cron,.h-code,.h-pre,.h-used__t,.h-cmdhint{font-family:var(--mono)}
.h-num{font-variant-numeric:tabular-nums}
.h-grow{flex:1}
.h-quiet{color:var(--ink-2)}
a:focus-visible,summary:focus-visible,button:focus-visible:not(.button):not(.tabs__tab),[tabindex]:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.switch:has(input:focus-visible) .switch__control,.checkbox:has(input:focus-visible) .checkbox__control{outline:2px solid var(--focus);outline-offset:2px}
::selection{background:var(--accent-soft);color:var(--foreground)}
*{scrollbar-width:thin;scrollbar-color:color-mix(in oklab,var(--foreground) 20%,transparent) transparent}

/* type: 12 / 14 / 16 / 18 / 22 / 28, fixed rem */
.h-h1{font-size:var(--fs-2xl);line-height:2.25rem;font-weight:600;letter-spacing:-.02em}
.h-h2{font-size:var(--fs-xl);line-height:1.75rem;font-weight:600;letter-spacing:-.015em}
.h-h3{font-size:var(--fs-md);line-height:1.5rem;font-weight:600}
.h-sub{font-size:var(--fs-sm);line-height:1.25rem;color:var(--ink-2)}
.h-id{font-size:var(--fs-xs);line-height:1rem;font-weight:500;color:var(--ink-2)}
.h-when{font-size:var(--fs-xs);color:var(--ink-2);font-variant-numeric:tabular-nums}
.h-body{line-height:1.55}
.h-count{display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:20px;padding:0 6px;border-radius:10px;background:var(--default);color:var(--default-foreground);font-size:var(--fs-xs);font-weight:500;font-variant-numeric:tabular-nums}
.tabs__tab .h-count{margin-left:6px}
.h-code{font-size:.8125rem;padding:1px 6px;border-radius:6px;background:var(--default)}
.h-link{border:0;background:none;padding:0;font:inherit;font-size:var(--fs-xs);font-weight:500;color:var(--accent-soft-foreground);cursor:pointer;border-radius:4px}
.h-link:hover{text-decoration:underline}
.h-kbd{font-size:var(--fs-xs)}
.h-kbd-slot{display:inline-flex;margin-right:var(--s2)}

/* state glyphs and tones */
.h-st{display:inline-flex;flex:none}
.h-st--accent{color:var(--accent)}.h-st--success{color:var(--success-soft-foreground)}.h-st--warning{color:var(--warning-soft-foreground)}.h-st--danger{color:var(--danger-soft-foreground)}.h-st--muted{color:var(--ink-2)}
.h-spin{width:16px;height:16px;flex:none}
.h-spin svg{width:16px;height:16px}

/* chat status dots: shape + colour + text alternative */
.h-dot{display:inline-flex;flex:none;width:12px;height:12px;align-items:center;justify-content:center;position:relative}
.h-dot--run{color:var(--accent)}
.h-dot--run::after{content:"";position:absolute;inset:0;border-radius:50%;box-shadow:0 0 0 2px color-mix(in oklab,var(--accent) 35%,transparent);animation:h-pulse 1.6s ease-out infinite}
.h-dot--stall{color:var(--warning-soft-foreground)}
.h-dot--limit{color:var(--warning-soft-foreground)}
.h-dot--err{color:var(--danger)}
.h-dot--bg{color:var(--warning-soft-foreground);animation:h-fade 1.6s ease-in-out infinite}
.h-dot--unread{color:var(--ink-2)}
.h-dot--none{width:8px;height:8px}
@keyframes h-pulse{0%{transform:scale(.6);opacity:.9}100%{transform:scale(1.5);opacity:0}}
@keyframes h-fade{50%{opacity:.55}}
@media (prefers-reduced-motion:reduce){.h-dot--run::after,.h-dot--bg{animation:none}}

/* circles (board card row 1) and avatars */
.h-circle{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:50%;background:var(--default);font-size:12px;line-height:1;flex:none}
.h-circle--person{background:var(--accent-soft);color:var(--accent-soft-foreground);font-size:11px;font-weight:600;letter-spacing:.02em}
.h-circle--none{color:var(--ink-2);border:1px dashed var(--border);background:none}
.h-av--emo .avatar__fallback{font-size:1rem;line-height:1}
.avatar--sm.h-av{width:28px;height:28px}
.avatar--soft .avatar__fallback--default{background:var(--default);color:var(--default-foreground)}

/* priority bars (product glyph) */
.h-bars{display:inline-flex;align-items:flex-end;gap:2px;height:12px;flex:none;color:var(--foreground)}
.h-bars i{display:block;width:3px;border-radius:1px;background:currentColor}
.h-bars i:nth-child(1){height:5px}.h-bars i:nth-child(2){height:8px}.h-bars i:nth-child(3){height:12px}
.h-bars--p2{color:var(--ink-2)}
.h-bars--p3{color:var(--ink-2)}.h-bars--p3 i+i{opacity:.3}
.h-bars--p0{color:var(--danger-soft-foreground)}

/* labels: dot + name (product), dots are decoration */
.h-label{display:inline-flex;align-items:center;gap:5px;height:20px;padding:0 8px;border-radius:10px;background:var(--default);color:var(--default-foreground);font-size:var(--fs-xs);font-weight:500;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.h-label__dot{display:inline-block;width:6px;height:6px;border-radius:50%;flex:none;background:var(--ink-2)}
.h-label__dot--bug{background:var(--danger)}.h-label__dot--export,.h-label__dot--api{background:var(--accent)}.h-label__dot--reliability,.h-label__dot--interviews{background:var(--success)}.h-label__dot--migration,.h-label__dot--macros{background:var(--warning)}.h-label__dot--docs,.h-label__dot--analysis{background:oklch(60% .15 295)}

/* ============ desktop shell ============ */
.h-app{display:grid;grid-template-columns:56px minmax(0,1fr);height:100vh}
.h-app--chat{grid-template-columns:56px 280px minmax(0,1fr)}
.h-rail{display:flex;flex-direction:column;align-items:center;gap:var(--s3);padding:var(--s3) 0;position:relative;z-index:5}
.h-rail__brand{display:flex;width:40px;height:40px;align-items:center;justify-content:center;border-radius:var(--r-md);position:relative}
.h-rail__list{display:flex;flex-direction:column;gap:var(--s1)}
.h-rail__item{display:flex;width:40px;height:40px;align-items:center;justify-content:center;border-radius:var(--r-md);color:var(--ink-2);position:relative;transition:background-color .15s,color .15s}
.h-rail__item:hover{background:var(--hover);color:var(--foreground)}
.h-rail__item.is-active{background:var(--default);color:var(--foreground)}
.h-rail__pill{position:absolute;left:48px;top:50%;transform:translate(-4px,-50%);white-space:nowrap;padding:4px 10px;border-radius:999px;background:var(--foreground);color:var(--background);font-size:var(--fs-xs);font-weight:500;visibility:hidden;opacity:0;transition:opacity .15s,transform .15s;pointer-events:none}
.h-rail__item:hover .h-rail__pill,.h-rail__item:focus-visible .h-rail__pill,.h-rail__brand:hover .h-rail__pill,.h-rail__brand:focus-visible .h-rail__pill{visibility:visible;opacity:1;transform:translate(0,-50%)}
.h-panel{margin:var(--s2) var(--s2) var(--s2) 0;border-radius:var(--r-xl);overflow:hidden;min-width:0;min-height:0;display:grid;grid-template-rows:minmax(0,1fr);background:var(--surface);position:relative}
.h-foot{position:absolute;right:var(--s3);bottom:var(--s2);z-index:4;display:flex;padding:2px;border-radius:18px;background:var(--surface)}
.h-statusbar{display:flex;align-items:center;gap:var(--s1)}
.h-sbtn{gap:6px;color:var(--ink-2)}
.h-online{width:8px;height:8px;border-radius:50%;background:var(--success)}
.h-page{display:flex;flex-direction:column;min-height:0;padding:var(--s5) var(--s6) 0;overflow:hidden}
.h-pagehead{display:flex;align-items:center;justify-content:space-between;gap:var(--s4);padding-bottom:var(--s4);min-height:52px}
.h-pagehead__t{display:flex;align-items:baseline;gap:var(--s3);min-width:0;flex-wrap:wrap}
.h-pagehead__a{display:flex;align-items:center;gap:var(--s2)}
.h-chips{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.h-tiny.button--icon-only{width:28px;height:28px;min-width:28px}

/* ============ chat list ============ */
.h-list{margin:var(--s2) 0;border-radius:var(--r-xl);display:flex;flex-direction:column;min-height:0;overflow:hidden;background:var(--surface)}
.h-list__top{display:flex;align-items:center;gap:2px;padding:var(--s3) var(--s1) var(--s2) var(--s2)}
.h-list__seg{flex:none}
.h-list__seg .tabs__tab{width:auto;padding:0 9px;font-size:.8125rem}
.h-list__acts{display:flex;margin-left:auto}
.h-list__acts .button--icon-only{width:30px;min-width:30px}
.h-list__scroll{flex:1;min-height:0;overflow:auto;padding:0 var(--s2) var(--s3)}
.h-lsec{display:flex;flex-direction:column;gap:1px;margin-top:var(--s2)}
.h-lsec__h{display:flex;align-items:center;gap:var(--s1);font-size:var(--fs-xs);line-height:1rem;font-weight:600;color:var(--ink-2);padding:var(--s1) var(--s2)}
.h-lsec__h--btn{border:0;background:none;width:100%;cursor:pointer;border-radius:var(--r-sm);min-height:28px}
.h-lsec__h--btn:hover{background:var(--hover)}
.h-lsec__c{margin-left:auto;font-weight:500}
.h-row{display:flex;align-items:center;gap:var(--s2);height:36px;padding:0 var(--s2) 0 6px;border-radius:var(--r-md);color:var(--foreground)}
.h-row:hover{background:var(--hover)}
.h-row.is-active{background:var(--default)}
.h-row .avatar--sm.h-av{width:24px;height:24px}
.h-row .h-av--emo .avatar__fallback{font-size:.875rem}
.h-row__t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-row.is-unread .h-row__t,.h-row.is-active .h-row__t{font-weight:600}
.h-row__pin{display:inline-flex;color:var(--ink-2)}
.h-row__n{font-size:var(--fs-xs);color:var(--ink-2)}
.h-row--start{color:var(--ink-2)}
.h-row--link{margin-top:var(--s2);color:var(--ink-2)}
.h-row__ic{display:inline-flex;width:24px;justify-content:center}
.h-dept-b{flex:none;font-size:11px;line-height:16px;font-weight:600;padding:0 5px;border-radius:6px;background:var(--default);color:var(--default-foreground);font-family:var(--mono);letter-spacing:.02em}

/* ============ work area, panes, tab strips ============ */
.h-work{display:flex;min-width:0;min-height:0;margin:var(--s2);position:relative}
.h-pane{display:flex;flex-direction:column;min-width:340px;min-height:0;border-radius:var(--r-xl);overflow:hidden;background:var(--surface)}
.h-work>.h-pane:first-child{flex:1.55 1 0}
.h-work>.h-pane:last-child{flex:1 1 0}
.h-work--solo>.h-pane{flex:1 1 0}
.h-gutter{flex:none;width:var(--s2);display:flex;align-items:center;justify-content:center;cursor:col-resize;border-radius:4px}
.h-gutter__grip{width:4px;height:36px;border-radius:2px;background:color-mix(in oklab,var(--foreground) 22%,transparent)}
.h-gutter:hover .h-gutter__grip{background:var(--accent)}
.h-panebar__st{display:inline-flex;width:24px;justify-content:center}


/* ============ v4 signature: pane tab strips ============ */
.h-panebar{display:flex;align-items:center;gap:2px;height:44px;padding:0 6px;flex:none;min-width:0;background:var(--surface-secondary);border-bottom:1px solid var(--separator);position:relative}
.h-panebar .button--icon-only{width:30px;min-width:30px;height:30px}
.h-back{color:var(--ink-2)}
.h-strip{display:flex;align-items:center;gap:2px;min-width:0;overflow:hidden;padding:2px}
.h-tab{display:flex;align-items:center;height:32px;border-radius:10px;color:var(--ink-2);min-width:0;flex:0 1 auto;position:relative;transition:background-color .15s,color .15s,box-shadow .15s}
.h-tab:hover,.h-tab.is-hover{background:var(--hover);color:var(--foreground)}
.h-tab.is-active{background:var(--surface);color:var(--foreground);box-shadow:0 1px 2px rgb(0 0 0 / .06),0 1px 4px rgb(0 0 0 / .05)}
.h-tab.is-focus .h-tab__t{color:var(--accent-soft-foreground)}
.h-tab__main{display:flex;align-items:center;gap:6px;height:100%;padding:0 8px 0 7px;border:0;background:none;color:inherit;font:inherit;font-size:.8125rem;font-weight:500;cursor:pointer;min-width:0;border-radius:10px}
.h-tab__t{min-width:0;max-width:168px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-tab__t.h-mono{font-size:var(--fs-xs)}
.h-tab.is-preview .h-tab__t{font-style:italic}
.h-tab.is-unread .h-tab__t{color:var(--foreground);font-weight:600}
.h-tab.is-failed .h-tab__t{color:var(--danger-soft-foreground)}
.h-tl{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;flex:none;position:relative;color:var(--ink-2)}
.h-tab.is-active .h-tl{color:var(--foreground)}
.h-tab.is-focus .h-tl{color:var(--accent-soft-foreground)}
.h-tl--emo{border-radius:50%;background:var(--default)}
.h-tab.is-active .h-tl--emo{background:var(--surface-secondary)}
.h-tl__e{font-size:.75rem;line-height:1}
.h-tl.is-running::after{content:"";position:absolute;inset:-3px;border-radius:50%;border:2px solid color-mix(in oklab,var(--accent) 22%,transparent);border-top-color:var(--accent);animation:h-spin 1s linear infinite}
.h-tl.is-running:not(.h-tl--emo)::after{inset:-2px}
@keyframes h-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.h-tl.is-running::after{animation:none}}
.h-tbadge{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--accent);color:var(--accent-foreground);font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;line-height:1}
.h-tstate{display:inline-flex;align-items:center;color:var(--danger-soft-foreground)}
.h-tcode{display:inline-flex;align-items:center;gap:3px;flex:none;white-space:nowrap;height:18px;padding:0 6px 0 4px;border-radius:9px;background:var(--danger-soft);color:var(--danger-soft-foreground);font-size:11px;font-weight:600}
.h-tab__x{display:none;align-items:center;justify-content:center;width:20px;height:20px;margin-right:6px;margin-left:-2px;border:0;border-radius:6px;background:none;color:var(--ink-2);cursor:pointer;flex:none}
.h-tab__x:hover{background:var(--default);color:var(--foreground)}
.h-tab.is-active .h-tab__x,.h-tab:hover .h-tab__x,.h-tab.is-hover .h-tab__x,.h-tab:focus-within .h-tab__x{display:inline-flex}
.h-tab.is-active .h-tab__main,.h-tab:hover .h-tab__main,.h-tab.is-hover .h-tab__main{padding-right:4px}
.h-tab--pinned{flex:none}
.h-tab--pinned .h-tab__main{width:34px;padding:0;justify-content:center;position:relative}
.h-tab__pinmark{position:absolute;right:3px;bottom:4px;color:var(--ink-2)}
.h-tab--todos,.h-tab--todo,.h-tab--file,.h-tab--image,.h-tab--log{flex:none}
/* groups: tabs that belong to one Todo, a tinted run labelled with its id */
.h-tgroup{--g:var(--accent);display:flex;align-items:center;gap:2px;padding:2px;border-radius:12px;background:color-mix(in oklab,var(--g) 10%,transparent);flex:0 1 auto}
.h-tgroup{margin-right:4px}
.h-tgroup--green{--g:var(--success)}.h-tgroup--violet{--g:oklch(58% .17 295)}.h-tgroup--amber{--g:var(--warning)}
.h-tgroup__l{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 8px;border:0;border-radius:9px;background:color-mix(in oklab,var(--g) 20%,var(--surface-secondary));color:color-mix(in oklab,var(--g) 52%,var(--foreground));font:inherit;font-size:var(--fs-xs);font-weight:600;cursor:pointer;flex:none}
.h-tgroup__l .h-mono{font-size:var(--fs-xs)}
.h-tgroup__l:hover{background:color-mix(in oklab,var(--g) 28%,var(--surface-secondary))}
.h-tgroup__head{display:flex;align-items:center;border-radius:9px;background:color-mix(in oklab,var(--g) 20%,var(--surface-secondary));flex:none}
.h-tgroup__head .h-tgroup__l{background:none}
.h-tgroup__head.is-active{background:var(--surface);box-shadow:0 1px 2px rgb(0 0 0 / .06),0 1px 4px rgb(0 0 0 / .05)}
.h-tgroup__head.is-active .h-tgroup__l{color:color-mix(in oklab,var(--g) 62%,var(--foreground))}
.h-tgroup__head .h-tab__x{display:inline-flex;margin-right:4px}
.h-tgroup .h-tab{height:28px;border-radius:9px}
.h-tgroup .h-tab__main{border-radius:9px}
.h-tadd{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border:0;border-radius:8px;background:none;color:var(--ink-2);cursor:pointer;flex:none}
.h-tadd:hover{background:var(--hover);color:var(--foreground)}
.h-tmore{display:inline-flex;align-items:center;gap:2px;height:26px;padding:0 6px 0 8px;margin-left:2px;border:0;border-radius:13px;background:var(--default);color:var(--default-foreground);font:inherit;font-size:var(--fs-xs);font-weight:600;font-variant-numeric:tabular-nums;cursor:pointer;flex:none}
.h-tmore:hover,.h-tmore.is-open{background:var(--surface);box-shadow:0 1px 3px rgb(0 0 0 / .08)}
.h-pbtn{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border:0;border-radius:8px;background:none;color:var(--ink-2);cursor:pointer;flex:none}
.h-pbtn:hover,.h-pbtn.is-open{background:var(--hover);color:var(--foreground)}
.h-panebar__st{display:inline-flex;width:22px;justify-content:center;flex:none}
.h-panebar.is-focused{background:color-mix(in oklab,var(--accent) 5%,var(--surface-secondary))}
/* hover preview card */
.h-hcard{position:absolute;z-index:8;width:320px;padding:var(--s3);border-radius:var(--r-lg);background:var(--overlay);box-shadow:var(--overlay-shadow);color:var(--foreground);display:flex;flex-direction:column;gap:var(--s2)}
.h-hcard__h{display:flex;align-items:center;gap:var(--s2)}
.h-hcard__tt{display:flex;flex-direction:column;min-width:0;flex:1}
.h-hcard__t{font-weight:600;line-height:1.25rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-hcard__s{font-size:var(--fs-xs);color:var(--ink-2);line-height:1rem}
.h-hcard__q{font-size:.8125rem;line-height:1.45;color:var(--foreground);padding:var(--s2) var(--s3);border-radius:var(--r-md);background:var(--surface-secondary)}
.h-hcard__m{display:flex;align-items:center;gap:var(--s2);flex-wrap:wrap;font-size:var(--fs-xs);color:var(--ink-2)}
.h-hcard__a{display:flex;gap:6px}
.h-hcard__a .button{flex:1}
.h-hcard__k{margin-left:auto;display:inline-flex;align-items:center;gap:4px;font-size:var(--fs-xs);color:var(--ink-2)}
/* layout / snap menu */
.h-lmenu{position:absolute;z-index:8;width:276px;color:var(--foreground)}
.h-lmenu .popover__dialog{display:flex;flex-direction:column;gap:var(--s2);padding:var(--s3)}
.h-lmenu__h{font-size:var(--fs-xs);font-weight:600;color:var(--ink-2)}
.h-lmenu__grid{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}
.h-lmenu__opt{display:flex;flex-direction:column;align-items:center;gap:4px;padding:var(--s2) 2px;border:0;border-radius:var(--r-md);background:var(--surface-secondary);color:var(--ink-2);font:inherit;font-size:11px;font-weight:500;cursor:pointer;line-height:1.3}
.h-lmenu__opt span{color:var(--foreground)}
.h-lmenu__opt:hover{background:var(--surface-tertiary)}
.h-lmenu__opt.is-on{background:var(--accent-soft);color:var(--accent-soft-foreground)}
.h-lmenu__opt.is-on span{color:var(--accent-soft-foreground)}
.h-lmenu__sep{height:1px;background:var(--separator)}
.h-lmenu__row{display:flex;align-items:center;gap:var(--s2);min-height:32px;padding:0 var(--s2);border:0;border-radius:var(--r-sm);background:none;font:inherit;font-size:.8125rem;color:var(--foreground);cursor:pointer;text-align:left}
.h-lmenu__row>span{flex:1}
.h-lmenu__row .ic{color:var(--ink-2)}
.h-lmenu__row:hover{background:var(--hover)}

/* ============ thread ============ */
.h-thread{display:flex;flex-direction:column;min-height:0;min-width:0;flex:1}
.h-thread__scroll{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column-reverse}
.h-thread__col{width:100%;max-width:720px;margin:0 auto;display:flex;flex-direction:column;gap:var(--s2);padding:var(--s4) var(--s5) var(--s2)}
.h-thread__foot{width:100%;max-width:720px;margin:0 auto;padding:var(--s1) var(--s4) var(--s4);display:flex;flex-direction:column;gap:var(--s2)}
.h-umsg{display:flex;flex-direction:column;align-items:flex-end;gap:2px;margin-top:var(--s2)}
.h-bubble{max-width:85%;padding:var(--s2) 14px;background:var(--default);color:var(--default-foreground);border-radius:var(--r-lg);line-height:1.45}
.h-umsg__time{font-size:var(--fs-xs);color:var(--ink-2)}
.h-divider{display:flex;align-items:center;gap:var(--s3);margin-top:var(--s3);font-size:var(--fs-xs);color:var(--ink-2)}
.h-divider::before,.h-divider::after{content:"";flex:1;border-top:1px solid var(--separator)}
.h-fold{display:inline-flex;align-self:flex-start;align-items:center;gap:var(--s2);min-height:32px;padding:0 var(--s2);margin-left:calc(var(--s2) * -1);border:0;border-radius:var(--r-sm);background:none;color:var(--ink-2);font:inherit;font-size:.8125rem;font-weight:500;cursor:pointer}
.h-fold:hover{background:var(--hover);color:var(--foreground)}
.h-fold>span{display:inline-flex;align-items:center;gap:7px}
.h-fold__sep{width:3px;height:3px;border-radius:50%;background:currentColor;opacity:.6}
.h-deleg{display:flex;align-items:center;gap:var(--s3);width:100%;padding:10px var(--s3);border:0;border-radius:var(--r-lg);background:var(--surface-secondary);color:var(--foreground);font:inherit;text-align:left;cursor:pointer}
.h-deleg:hover{background:var(--surface-tertiary)}
.h-deleg__b{display:flex;flex-direction:column;flex:1;min-width:0}
.h-deleg__h{display:flex;align-items:center;gap:var(--s2)}
.h-deleg__t{font-weight:500;line-height:1.25rem}
.h-deleg__n{font-size:var(--fs-xs);color:var(--ink-2);line-height:1rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-deleg>.ic{color:var(--ink-2)}
.h-deleg .chip{gap:4px}
.h-prose{line-height:1.55;display:flex;flex-direction:column;gap:var(--s2)}
.h-ol{padding-left:var(--s5);list-style:decimal;display:flex;flex-direction:column;gap:var(--s1)}
.h-ol li::marker{color:var(--ink-2);font-weight:600}
.h-acts{display:flex;gap:2px;margin-left:calc(var(--s2) * -1)}
.h-acts .button{color:var(--ink-2);gap:6px;padding:0 var(--s2)}
.h-turn{display:flex;flex-direction:column;gap:var(--s2)}
.h-thought>summary{display:inline-flex;align-items:center;gap:var(--s2);min-height:32px;padding:0 var(--s2);margin-left:calc(var(--s2) * -1);list-style:none;cursor:pointer;color:var(--ink-2);font-weight:500;border-radius:var(--r-sm)}
.h-thought>summary::-webkit-details-marker{display:none}
.h-thought>summary:hover{background:var(--hover);color:var(--foreground)}
.h-thought__t{color:var(--ink-2);padding:var(--s1) 0 var(--s1) var(--s6)}
.h-used{display:flex;align-items:center;gap:var(--s2);width:calc(100% + var(--s4));min-height:32px;padding:0 var(--s2);margin-left:calc(var(--s2) * -1);border:0;border-radius:var(--r-sm);background:none;color:var(--ink-2);font:inherit;font-size:.8125rem;text-align:left;cursor:pointer}
.h-used:hover{background:var(--hover)}
.h-used--static{cursor:default}.h-used--static:hover{background:none}
.h-used__ic{display:inline-flex}
.h-used__v{color:var(--foreground);font-weight:500;white-space:nowrap}
.h-used__t{font-size:var(--fs-xs);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-used__run{font-size:var(--fs-xs);color:var(--accent-soft-foreground);font-weight:500}
.h-used.is-running{cursor:default}
.h-tool__ms{font-size:var(--fs-xs);color:var(--ink-2)}
.h-diff{display:inline-flex;gap:6px;font-family:var(--mono);font-size:var(--fs-xs);font-weight:600}
.h-diff__a{color:var(--success-soft-foreground)}.h-diff__d{color:var(--danger-soft-foreground)}
.h-toolcard{padding:10px var(--s3) var(--s3);gap:var(--s2);border-radius:var(--r-lg);box-shadow:none;border:1px solid var(--danger);background:var(--surface)}
.h-toolcard__h{display:flex;align-items:center;gap:var(--s2);color:var(--ink-2);font-size:.8125rem}
.h-block{display:flex;flex-direction:column;gap:2px;padding:6px var(--s3) var(--s2);border-radius:var(--r-md);background:var(--surface-secondary)}
.h-block__h{display:flex;align-items:center;justify-content:space-between;font-size:var(--fs-xs);font-weight:500;color:var(--ink-2);min-height:28px}
.h-pre{margin:0;font-size:var(--fs-xs);line-height:1.55;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--foreground)}
.h-more{align-self:flex-start;margin-top:var(--s1);border:0;background:none;padding:2px 0;font:inherit;font-size:var(--fs-xs);font-weight:500;color:var(--accent-soft-foreground);cursor:pointer;border-radius:4px}

/* queue + composer */
.h-queue{display:flex;flex-direction:column;gap:6px}
.h-queue__bar{display:flex;align-items:center;gap:6px;padding:0 var(--s2);font-size:var(--fs-xs);color:var(--ink-2);font-weight:500}
.h-qcard{display:flex;align-items:center;gap:var(--s2);padding:6px 6px 6px 14px;border-radius:var(--r-lg);border:1px dashed var(--border);color:var(--foreground)}
.h-qcard__t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-qcard__a{display:flex;gap:2px;color:var(--ink-2)}
.h-composer{display:flex;flex-direction:column;gap:2px;padding:10px var(--s3) var(--s2);border-radius:var(--r-xl);background:var(--surface-secondary);box-shadow:var(--surface-shadow)}
.h-composer:focus-within{outline:2px solid var(--focus);outline-offset:2px}
.h-composer__mode{display:flex;align-items:center;gap:var(--s2);padding:0 2px}
.h-composer__k{font-size:var(--fs-xs);color:var(--ink-2)}
.h-composer__hint{margin-left:auto;display:inline-flex;align-items:center;gap:6px;font-size:var(--fs-xs);color:var(--ink-2)}
.h-mini .tabs__list{padding:2px}
.h-mini .tabs__tab{height:24px;padding:0 10px;font-size:var(--fs-xs)}
.h-mini .tabs__list-container{border-radius:14px;background:var(--surface)}
.h-mini .tabs__indicator{background:var(--default)}
.h-composer__in{width:100%;border:0;background:transparent;outline:none;font:inherit;font-size:.9375rem;line-height:1.5;color:var(--foreground);padding:var(--s2) 2px;min-height:40px}
.h-composer__in::placeholder{color:var(--ink-2)}
.h-composer__bar{display:flex;align-items:center;gap:var(--s1)}
.h-cbtn.button--icon-only{width:32px;min-width:32px;color:var(--ink-2)}
.h-model{gap:5px;padding:0 10px;--button-bg:var(--surface);background:var(--surface)}
.h-model__s{color:var(--accent-soft-foreground)}
.h-fb{height:32px;padding:0 10px;border-radius:16px;background:var(--surface);color:var(--ink-2);font-size:var(--fs-xs);font-weight:500;white-space:nowrap}
.h-ringbtn{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border:0;border-radius:16px;background:none;cursor:pointer}
.h-ringbtn:hover,.h-ringbtn.is-open{background:var(--surface)}
.h-ring{--progress-circle-track-stroke:color-mix(in oklab,var(--foreground) 14%,transparent)}
.h-cstatus{display:inline-flex;align-items:center;gap:6px;margin-left:var(--s1);font-size:var(--fs-xs);color:var(--ink-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.h-send.button--icon-only{width:32px;min-width:32px;height:32px;border-radius:16px}

/* ============ chat-solo: floating header, peek, popover, drop overlay ============ */
.h-pane--solo{position:relative}
.h-solohead{position:absolute;top:0;left:0;right:0;z-index:3;display:flex;align-items:center;justify-content:space-between;gap:var(--s3);padding:var(--s3) var(--s3) 0 var(--s5);pointer-events:none}
.h-solohead>*{pointer-events:auto}
.h-solohead__t{display:flex;align-items:baseline;gap:var(--s2);font-size:var(--fs-sm);font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:6px 12px;border-radius:16px;background:var(--surface)}
.h-solohead__id{font-size:var(--fs-xs);font-weight:500;color:var(--ink-2)}
.h-pill{display:flex;align-items:center;gap:2px;padding:2px;border-radius:20px;background:var(--surface);box-shadow:var(--overlay-shadow)}
.h-pill .button{gap:6px}
.h-pill__sep{width:1px;height:16px;background:var(--separator)}
.h-solo{display:flex;flex:1;min-height:0;position:relative}
.h-solo .h-thread__col{padding-top:60px}
.h-peek{width:480px;flex:none;display:flex;flex-direction:column;min-height:0;margin:var(--s2);border-radius:var(--r-xl);background:var(--overlay);box-shadow:var(--overlay-shadow);z-index:2}
.h-peek__h{display:flex;align-items:center;gap:var(--s3);padding:var(--s3) var(--s3) var(--s3) var(--s4);border-bottom:1px solid var(--separator)}
.h-peek__tt{flex:1;min-width:0}
.h-peek__t{font-size:var(--fs-sm);font-weight:600;line-height:1.25rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-peek__s{display:flex;align-items:center;gap:var(--s2);font-size:var(--fs-xs);color:var(--ink-2)}
.h-peek__body{flex:1;min-height:0;overflow:auto;padding:var(--s3) var(--s5) var(--s4);display:flex;flex-direction:column;gap:var(--s2)}
.h-umsg--peek{align-items:stretch}.h-umsg--peek .h-bubble{max-width:none}
.h-composerwrap{position:relative}
.h-ctxpop{position:absolute;bottom:calc(100% - 4px);left:150px;width:288px;z-index:4;color:var(--foreground)}
.h-ctxpop .popover__dialog{display:flex;flex-direction:column;gap:var(--s3)}
.h-ctxpop__h{display:flex;justify-content:space-between;align-items:baseline;font-size:var(--fs-sm)}
.h-ctxpop__h span{color:var(--ink-2);font-size:var(--fs-xs)}
.h-ctxpop__d{display:grid;gap:var(--s1);font-size:var(--fs-xs)}
.h-ctxpop__d div{display:flex;justify-content:space-between}
.h-ctxpop__d dt{color:var(--ink-2)}.h-ctxpop__d dd{margin:0;font-weight:500}
.h-ctxpop__b{align-self:stretch}
.h-meter .meter__track{height:8px}
.h-drop{position:absolute;inset:0;z-index:6;pointer-events:none}
.h-drop__rect{position:absolute;top:0;right:0;bottom:0;width:50%;border-radius:var(--r-xl);border:2px dashed var(--accent);background:color-mix(in oklab,var(--accent) 10%,transparent);display:flex;align-items:center;justify-content:center}
.h-drop__label{display:inline-flex;align-items:center;gap:var(--s2);padding:var(--s2) var(--s4);border-radius:20px;background:var(--accent);color:var(--accent-foreground);font-weight:600;box-shadow:var(--overlay-shadow)}
.h-ghost{position:absolute;z-index:7;top:404px;left:-150px;display:flex;align-items:center;gap:var(--s2);padding:6px var(--s3) 6px 6px;border-radius:var(--r-md);background:var(--overlay);box-shadow:var(--overlay-shadow);font-weight:600;transform:rotate(-1.5deg);pointer-events:none}
.h-ghost .avatar--sm.h-av{width:24px;height:24px}

/* ============ Todo pane (chat right pane) ============ */
.h-todopane{display:flex;flex-direction:column;flex:1;min-height:0}
.h-todopane__scroll{flex:1;min-height:0;overflow:auto;padding:0 var(--s5) var(--s3)}
.h-todopane .h-crumbbar{padding:var(--s2) 0;margin:0}
.h-todopane .h-cmtbox{margin:0 var(--s4) var(--s4)}
.h-crumbbar{display:flex;align-items:center;justify-content:space-between;gap:var(--s3);min-height:48px}
.h-crumbbar__a{display:flex;align-items:center;gap:2px;color:var(--ink-2)}
.h-crumbbar__a .button{color:var(--ink-2)}
.h-crumbbar__a .button--icon-only{width:32px;min-width:32px}
.h-crumbs{display:flex;align-items:center;gap:6px;color:var(--ink-2)}
.h-crumbs a:hover{color:var(--foreground);text-decoration:underline}
.h-crumbs [aria-current]{color:var(--foreground);font-size:var(--fs-sm)}
.h-todohead{display:flex;flex-direction:column;gap:var(--s3);padding:var(--s1) 0 var(--s3)}
.h-todohead--md{gap:var(--s2)}
.h-pchip{gap:6px;padding-left:3px}
.h-pchip .h-circle{width:20px;height:20px;font-size:11px}
.h-pchip .h-circle--person{font-size:11px;width:22px;height:22px}
.h-todotabs{margin:0 0 var(--s4);border-bottom:1px solid var(--separator)}
.h-todotabs .tabs__list-container{background:none}
.h-todotabs .tabs__tab{width:auto;padding:0 var(--s3);height:40px;white-space:nowrap}
.h-todotabs .tabs__list{padding:0;gap:var(--s1)}
.h-todotabs .h-count{height:18px;min-width:18px;font-size:11px}
.h-stream{display:flex;flex-direction:column;gap:var(--s3)}
.h-cmt{display:grid;grid-template-columns:28px minmax(0,1fr);gap:var(--s3)}
.h-cmt--reply{margin-left:40px}
.h-cmt__h{display:flex;align-items:baseline;gap:var(--s2)}
.h-cmt__t{line-height:1.5}
.h-cmt__a{display:flex;gap:var(--s3);margin-top:2px}
.h-cmt__a .h-link{color:var(--ink-2)}
.h-whisper{display:flex;align-items:center;gap:var(--s2);font-size:var(--fs-xs);color:var(--ink-2);padding-left:8px}
.h-whisper .ic{color:var(--ink-2);flex:none}
.h-run{display:flex;flex-direction:column;gap:var(--s2);padding:var(--s3);border-radius:var(--r-lg);background:var(--surface-secondary)}
.h-run__h{display:flex;align-items:center;gap:var(--s2);flex-wrap:wrap}
.h-run__h .h-when{margin-left:auto}
.h-handoff{display:grid;gap:6px;padding:var(--s2) var(--s3);border-radius:var(--r-md);background:var(--surface)}
.h-handoff div{display:grid;grid-template-columns:96px minmax(0,1fr);gap:var(--s2)}
.h-handoff dt{font-size:var(--fs-xs);font-weight:600;color:var(--ink-2);line-height:1.25rem}
.h-handoff dd{margin:0;font-size:.8125rem;line-height:1.25rem}
.h-cmtbox{display:flex;align-items:center;gap:var(--s2);padding:6px 6px 6px var(--s2);border-radius:var(--r-xl);background:var(--surface-secondary)}
.h-cmtbox:focus-within{outline:2px solid var(--focus);outline-offset:2px}
.h-cmtbox__in{flex:1;min-width:0;border:0;background:none;outline:none;font:inherit;color:var(--foreground);min-height:32px}
.h-cmtbox__in::placeholder{color:var(--ink-2)}
.h-cmtbox .button--icon-only{color:var(--ink-2)}
.h-cmtbox .button--primary.button--icon-only{color:var(--accent-foreground)}

/* ============ Todo page ============ */
.h-todopage{display:flex;flex-direction:column;min-height:0}
.h-todopage>.h-crumbbar{padding:var(--s2) var(--s4) var(--s2) var(--s6);border-bottom:1px solid var(--separator)}
.h-todopage__body{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) 260px;gap:0}
.h-todomain{display:flex;flex-direction:column;min-height:0;min-width:0}
.h-todomain__scroll{flex:1;min-height:0;overflow:auto;padding:var(--s4) var(--s8) var(--s3)}
.h-todomain__scroll>*{max-width:760px}
.h-todomain .h-cmtbox{margin:0 var(--s8) var(--s3);max-width:760px}
.h-overview{display:flex;flex-direction:column;gap:var(--s5)}
.h-sec{display:flex;flex-direction:column;gap:6px}
.h-sec__head{display:flex;align-items:baseline;justify-content:space-between}
.h-checks{display:flex;flex-direction:column;gap:var(--s2);padding:var(--s3) var(--s4);border-radius:var(--r-lg);background:var(--surface-secondary);--border-width-field:1px;--field-border:var(--muted)}
.h-checks .checkbox{flex-direction:row;align-items:center;gap:var(--s3)}
.h-checks .checkbox__content{display:inline-flex}
.h-done{color:var(--ink-2);text-decoration:line-through}
.h-files{display:flex;gap:var(--s2);flex-wrap:wrap}
.h-file{display:inline-flex;align-items:center;gap:var(--s2);height:36px;padding:0 var(--s3);border-radius:var(--r-md);background:var(--surface-secondary)}
.h-file:hover{background:var(--surface-tertiary)}
.h-file .ic{color:var(--ink-2)}
.h-file__n{font-size:var(--fs-xs)}
.h-file__s{font-size:var(--fs-xs);color:var(--ink-2)}
.h-todorail{margin:var(--s3) var(--s3) var(--s3) 0;padding:var(--s3) var(--s4);border-radius:var(--r-lg);background:var(--surface-secondary);overflow:auto;display:flex;flex-direction:column;gap:var(--s3);min-height:0}
.h-rsec{display:flex;flex-direction:column;gap:6px}
.h-rsec+.h-rsec{border-top:1px solid var(--separator);padding-top:var(--s3)}
.h-rsec__h{font-size:var(--fs-xs);line-height:1rem;font-weight:600;color:var(--ink-2)}
.h-props{display:flex;flex-direction:column;gap:2px}
.h-prop{display:grid;grid-template-columns:76px minmax(0,1fr);align-items:center;gap:var(--s2);min-height:26px}
.h-prop dt{font-size:var(--fs-xs);color:var(--ink-2)}
.h-prop dd{margin:0;font-size:.8125rem;font-weight:500;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-who{display:inline-flex;align-items:center;gap:6px;min-width:0}
.h-who .h-circle{width:22px;height:22px;font-size:11px}
.h-who .h-circle--person{font-size:11px;font-weight:600}
.h-todorail .h-circle,.h-todorail .h-count,.h-todorail .chip--default.chip--soft{background:var(--surface)}
.h-todorail .avatar--soft .avatar__fallback--default{background:var(--surface)}
.h-held__t{display:flex;align-items:center;gap:var(--s2);font-size:.8125rem}
.h-held__a{display:flex;gap:6px}
.h-held__a .button{flex:1}
.h-held__a .button--tertiary{--button-bg:var(--surface);background:var(--surface)}
.h-held__sw{display:flex;padding-top:2px}
.switch{gap:var(--s2)}
.h-switch__l{font-size:.8125rem;font-weight:500}
.h-tree{display:flex;flex-direction:column;gap:6px}
.h-tree__r{display:flex;align-items:center;gap:var(--s2);padding-left:calc(var(--d) * 16px);min-width:0}
.h-tree__r .avatar--sm.h-av{width:24px;height:24px}
.h-tree__r .h-av--emo .avatar__fallback{font-size:.8125rem}
.h-tree__t{display:flex;flex-direction:column;min-width:0}
.h-tree__n{font-size:.8125rem;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:1.1rem}
.h-tree__s{display:flex;align-items:center;gap:4px;font-size:var(--fs-xs);color:var(--ink-2);line-height:1.1rem}
.h-tree__s .h-spin,.h-tree__s .h-spin svg{width:12px;height:12px}
.h-badge{margin-left:2px}
.h-chips .h-tiny.button--icon-only{width:24px;height:24px;min-width:24px}

/* ============ board ============ */
.h-page--board{padding-top:var(--s4)}
.h-boardhead{display:flex;align-items:center;justify-content:space-between;gap:var(--s4);padding-bottom:var(--s3)}
.h-boardhead__t{display:flex;align-items:center;gap:var(--s3)}
.h-switcher{display:inline-flex;align-items:center;gap:var(--s1);border:0;background:none;padding:2px var(--s2);margin-left:calc(var(--s2) * -1);border-radius:var(--r-md);font:inherit;color:inherit;cursor:pointer;letter-spacing:inherit}
.h-switcher:hover{background:var(--hover)}
.h-switcher .ic{color:var(--ink-2)}
.h-attn{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 6px 0 10px;border-radius:14px;background:var(--warning-soft);color:var(--warning-soft-foreground);font-size:var(--fs-xs);font-weight:600}
.h-attn__n{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--warning);color:var(--warning-foreground);font-variant-numeric:tabular-nums}
.h-filterbar{display:flex;align-items:center;gap:6px;padding-bottom:var(--s3)}
.h-filter{gap:6px}
.h-filter__k{color:var(--ink-2)}
.h-filter__v{font-weight:600}
.h-filterbar__search{width:200px}
.h-filterbar .switch{margin-left:var(--s2)}
.h-sprint{display:flex;align-items:center;gap:var(--s3);padding:6px 6px 6px var(--s4);margin-bottom:var(--s3);border-radius:var(--r-lg);background:var(--surface-secondary);min-height:44px}
.h-sprint>.ic{color:var(--ink-2)}
.h-sprint__d,.h-sprint__n{font-size:var(--fs-xs);color:var(--ink-2);white-space:nowrap}
.h-sprint__g{color:var(--ink-2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.h-sprint .button--secondary{--button-bg:var(--surface);background:var(--surface)}
.h-board{flex:1;min-height:0;display:grid;grid-template-columns:repeat(4,minmax(0,1fr)) 44px;gap:var(--s3);padding-bottom:var(--s2)}
.h-col{display:flex;flex-direction:column;min-height:0;min-width:0;background:var(--surface-secondary);border-radius:var(--r-xl);padding:0 6px 6px}
.h-col__head{display:flex;align-items:center;gap:var(--s2);padding:0 var(--s1) 0 var(--s3);min-height:44px;position:sticky;top:0}
.h-col__t{font-size:var(--fs-sm);font-weight:600}
.h-col__head .h-count{background:var(--surface)}
.h-col__head .button--icon-only{width:32px;min-width:32px;color:var(--ink-2)}
.h-col__list{display:flex;flex-direction:column;gap:6px;overflow:auto;min-height:0;flex:1}
.h-card{display:flex;flex-direction:column;gap:var(--s2);padding:var(--s3);border-radius:var(--r-lg);background:var(--surface);box-shadow:var(--surface-shadow);position:relative;transition:background-color .15s}
.h-card:hover{background:var(--surface-hover, var(--surface))}
.h-card:focus-within{outline:2px solid var(--focus);outline-offset:2px}
.h-card__r1{display:flex;align-items:center;gap:var(--s2);height:16px}
.h-card__who{display:inline-flex;gap:2px;margin-left:auto}
.h-card__r2{display:flex;align-items:flex-start;gap:var(--s2)}
.h-card__r2 .h-st{margin-top:2px}
.h-card__t{font-size:var(--fs-sm);font-weight:500;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.h-card__a{color:inherit}
.h-card__a::after{content:"";position:absolute;inset:0;border-radius:inherit}
.h-card__a:focus-visible{outline:none}
.h-card__r3{display:flex;align-items:center;gap:5px;height:20px;overflow:hidden}
.h-roll{display:inline-flex;align-items:center;gap:2px;height:20px;padding:0 8px 0 4px;border:0;border-radius:10px;background:var(--default);color:var(--default-foreground);font:inherit;font-size:var(--fs-xs);font-weight:500;font-variant-numeric:tabular-nums;cursor:pointer;flex:none;position:relative;z-index:1}
.h-roll:hover{background:var(--default-hover)}
.h-roll .ic{color:var(--ink-2)}
.h-card__r4{display:flex;align-items:center;justify-content:space-between;font-size:var(--fs-xs);color:var(--ink-2);height:16px}
.h-due{display:inline-flex;align-items:center;gap:4px;font-variant-numeric:tabular-nums}
.h-stoplead{display:flex;align-items:flex-start;gap:6px;padding:6px var(--s2);border-radius:var(--r-md);background:var(--danger-soft);color:var(--danger-soft-foreground);font-size:var(--fs-xs);font-weight:500;line-height:1.35}
.h-stoplead .ic{margin-top:1px;flex:none}
.h-closed{display:flex;flex-direction:column;align-items:center;gap:var(--s2);padding:var(--s3) 0;border:0;border-radius:var(--r-xl);background:var(--surface-secondary);color:var(--ink-2);font:inherit;font-weight:600;cursor:pointer}
.h-closed:hover{background:var(--surface-tertiary);color:var(--foreground)}
.h-closed__t{writing-mode:vertical-rl;font-size:var(--fs-sm);font-variant-numeric:tabular-nums}

/* ============ palette ============ */
.h-behind{height:100vh}
.h-pal__back{position:fixed;inset:0;z-index:20;align-items:flex-start;padding-top:72px}
.h-pal{width:980px;height:600px;display:flex;flex-direction:column;border-radius:28px;background:var(--overlay);color:var(--foreground);box-shadow:var(--overlay-shadow);overflow:hidden}
.h-pal__q{display:flex;align-items:center;gap:var(--s3);padding:0 var(--s4) 0 var(--s5);height:64px;border-bottom:1px solid var(--separator);color:var(--ink-2)}
.h-pal__in{flex:1;border:0;background:none;outline:none;font:inherit;font-size:var(--fs-xl);font-weight:500;color:var(--foreground)}
.h-pal__body{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) 420px}
.h-pal__list{overflow:auto;padding:var(--s2) var(--s3)}
.h-pal__g{display:flex;flex-direction:column;gap:2px;margin-bottom:var(--s2)}
.h-pal__gh{font-size:var(--fs-xs);font-weight:600;color:var(--ink-2);padding:var(--s2) var(--s2) var(--s1)}
.h-pal__row{min-height:48px;gap:var(--s3);cursor:pointer}
.h-pal__row:hover{background:var(--hover)}
.h-pal__row.is-sel{background:var(--default)}
.h-pal__ic{display:inline-flex;width:32px;height:32px;align-items:center;justify-content:center;border-radius:var(--r-md);background:var(--default);color:var(--ink-2);flex:none}
.h-pal__row.is-sel .h-pal__ic{background:var(--overlay)}
.h-pal__txt{display:flex;flex-direction:column;min-width:0;flex:1}
.h-pal__t{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-pal__m{font-size:var(--fs-xs);color:var(--ink-2)}
.h-hl{background:var(--accent-soft);color:var(--accent-soft-foreground);border-radius:3px;padding:0 1px}
.h-pal__pre{display:flex;flex-direction:column;gap:var(--s3);padding:var(--s5);border-left:1px solid var(--separator);overflow:auto}
.h-pal__crumb{font-size:var(--fs-xs);color:var(--ink-2)}
.h-pal__sum{color:var(--ink-2);font-size:.8125rem}
.h-wb{display:flex;flex-direction:column;gap:var(--s3);margin-top:auto;padding:var(--s3) var(--s4) var(--s4);border-radius:var(--r-lg);background:var(--surface-secondary)}
.h-wb__row{display:flex;align-items:center;gap:var(--s3)}
.h-wb__k{width:52px;font-size:var(--fs-xs);color:var(--ink-2);font-weight:500;flex:none}
.h-wb__seg{display:flex;gap:2px;padding:2px;border-radius:16px;background:var(--surface);flex-wrap:nowrap}
.h-wb__seg .button{height:28px;padding:0 10px;font-size:var(--fs-xs)}
.h-wb__seg .h-wb__on{--button-bg:var(--default);background:var(--default)}
.h-wb__row .h-filter{--button-bg:var(--surface);background:var(--surface)}
.h-wb__row--c .input{flex:1;min-width:0;background:var(--surface)}
.h-pal__foot{display:flex;align-items:center;justify-content:space-between;gap:var(--s4);height:48px;padding:0 var(--s5);border-top:1px solid var(--separator);font-size:var(--fs-xs);color:var(--ink-2)}
.h-pal__cmds,.h-pal__keys{display:flex;align-items:center;gap:var(--s2)}
.h-pal__ft{font-weight:600;margin-right:var(--s1)}
.h-cmdhint{font-size:var(--fs-xs);padding:2px 8px;border-radius:8px;background:var(--default);color:var(--default-foreground)}

/* ============ org ============ */
.h-orgpage{display:grid;grid-template-columns:minmax(0,1fr) 400px;min-height:0}
.h-page--org{padding-right:var(--s3)}
.h-orgscroll{flex:1;min-height:0;overflow:auto;padding-bottom:var(--s4)}
.h-orgmap{display:flex;flex-direction:column;align-items:center;min-width:820px}
.h-lead{display:flex;justify-content:center}
.h-dept{display:flex;flex-direction:column;gap:var(--s2);padding:var(--s2) var(--s2) var(--s3);border-radius:var(--r-xl);background:var(--surface-secondary)}
.h-dept__h{display:flex;align-items:center;gap:var(--s2);padding:var(--s1) var(--s2);min-height:32px}
.h-dept__t{font-size:var(--fs-sm);font-weight:600}
.h-dept__h .h-count{background:var(--surface);margin-left:auto}
.h-lead__row{display:flex;align-items:center;gap:0}
.h-lead__link{width:24px;border-top:2px solid var(--line)}
.h-stem{width:0;height:24px;border-left:2px solid var(--line)}
.h-depts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:var(--s4);width:100%;position:relative;padding-top:24px}
.h-depts::before{content:"";position:absolute;top:0;left:16.66%;right:16.66%;border-top:2px solid var(--line)}
.h-dept:not(.h-dept--lead){position:relative}
.h-dept:not(.h-dept--lead)::before{content:"";position:absolute;top:-24px;left:50%;height:24px;border-left:2px solid var(--line)}
.h-dept__r{display:flex;flex-direction:column;gap:var(--s2);margin-left:var(--s5);position:relative}
.h-dept__r::before{content:"";position:absolute;left:-12px;top:-8px;bottom:28px;border-left:2px solid var(--line)}
.h-dept__r>li{position:relative}
.h-dept__r>li::before{content:"";position:absolute;left:-12px;top:50%;width:12px;border-top:2px solid var(--line)}
.h-node{display:flex;align-items:center;gap:var(--s3);width:100%;min-width:0;padding:var(--s2) var(--s3) var(--s2) var(--s2);border:0;border-radius:var(--r-lg);background:var(--surface);box-shadow:var(--surface-shadow);font:inherit;color:inherit;text-align:left;cursor:pointer}
.h-dept--lead .h-node{width:236px}
.h-node:hover{background:var(--surface-hover, var(--surface))}
.h-node.is-sel{box-shadow:0 0 0 2px var(--accent)}
.h-node__t{display:flex;flex-direction:column;flex:1;min-width:0}
.h-node__n{font-weight:600;line-height:1.25rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-node__r{font-size:var(--fs-xs);color:var(--ink-2);line-height:1rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-pres{width:8px;height:8px;border-radius:50%;flex:none;background:var(--ink-2)}
.h-pres--active{background:var(--success)}
.h-pres--blocked{background:var(--danger)}
.h-pres--offline{background:none;border:1.5px solid var(--ink-2)}
.h-pres--idle{background:var(--ink-2)}
.h-orgdetail{margin:var(--s3);padding:var(--s4) var(--s5) var(--s4);border-radius:var(--r-xl);background:var(--surface-secondary);display:flex;flex-direction:column;gap:var(--s4);min-height:0;overflow:auto;position:relative}
.h-orgdetail__top{display:flex;flex-direction:column;align-items:center;gap:var(--s1);text-align:center;padding-top:var(--s3)}
.h-orgdetail__x{position:absolute;top:var(--s3);right:var(--s3);color:var(--ink-2)}
.h-bigav{display:flex;align-items:center;justify-content:center;width:72px;height:72px;border-radius:50%;background:var(--surface);font-size:2.25rem;margin-bottom:var(--s2)}
.h-chips--c{justify-content:center;margin-top:var(--s2)}
.h-orgdetail .chip--default.chip--soft{background:var(--surface)}
.h-props--org{padding:var(--s2) var(--s3);border-radius:var(--r-lg);background:var(--surface)}
.h-props--org .h-prop{min-height:32px}
.h-recent{display:flex;flex-direction:column;gap:2px}
.h-recent__r{display:flex;align-items:center;gap:var(--s2);min-height:36px;padding:0 var(--s2);border-radius:var(--r-md);background:var(--surface)}
.h-recent__r:hover{background:var(--surface-tertiary)}
.h-recent__t{flex:1;min-width:0;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-orgdetail__f{display:flex;gap:var(--s2);margin-top:auto}
.h-orgdetail__f .button{flex:1}
.h-orgdetail__f .button--secondary{--button-bg:var(--surface);background:var(--surface)}

/* ============ cron ============ */
.h-cronbar{display:flex;align-items:center;gap:var(--s3);padding-bottom:var(--s4)}
.h-cronbar .tabs__tab{width:auto;padding:0 var(--s4)}
.h-cgrid{flex:1;min-height:0;overflow:auto;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--s5);align-items:start;padding-bottom:var(--s3)}
.h-ccol{display:flex;flex-direction:column;gap:var(--s4)}
.h-cgroup{display:flex;flex-direction:column;gap:6px}
.h-cgroup__h{display:flex;align-items:center;gap:var(--s2);padding:0 var(--s2)}
.h-cgroup__h .avatar--sm.h-av{width:24px;height:24px}
.h-cgroup__h .h-av--emo .avatar__fallback{font-size:.8125rem}
.h-cgroup__t{font-size:var(--fs-sm);font-weight:600}
.h-inset{display:flex;flex-direction:column;border-radius:var(--r-lg);background:var(--surface-secondary);overflow:hidden}
.h-crow{display:flex;align-items:center;gap:var(--s3);min-height:52px;padding:0 var(--s3) 0 var(--s4)}
.h-crow+.h-crow{border-top:1px solid var(--separator)}
.h-crow__main{display:flex;flex-direction:column;flex:1;min-width:0;border-radius:4px}
.h-crow__n{font-weight:600;line-height:1.25rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-crow__w{font-size:var(--fs-xs);color:var(--ink-2);line-height:1rem}
.h-cron{font-size:var(--fs-xs);padding:2px 8px;border-radius:8px;background:var(--surface);color:var(--foreground);white-space:nowrap}
.h-crow__next{width:84px;text-align:right;font-size:var(--fs-xs);color:var(--ink-2);white-space:nowrap}
.h-crow.is-off .h-crow__n{color:var(--ink-2)}
.h-inset .switch{--switch-control-bg:color-mix(in oklab,var(--foreground) 26%,var(--surface-secondary))}
.h-tabs--plain .tabs__list-container{background:none}
.h-tabs--plain .tabs__tab[data-selected="true"] .h-count{background:var(--surface)}

/* ============ limits ============ */
.h-limits{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:var(--s4);align-items:stretch}
.h-limit{padding:var(--s5);gap:var(--s5);border-radius:var(--r-xl);background:var(--surface-secondary);box-shadow:none}
.h-limit__h{display:flex;align-items:flex-start;justify-content:space-between;gap:var(--s3)}
.h-limit__n{font-size:var(--fs-md);font-weight:600;line-height:1.5rem}
.h-limit__k{font-size:var(--fs-xs);color:var(--ink-2)}
.h-fresh{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 10px;border-radius:12px;background:var(--surface);font-size:var(--fs-xs);font-weight:500;white-space:nowrap}
.h-fresh__dot{width:7px;height:7px;border-radius:50%;background:var(--success)}
.h-win{display:flex;flex-direction:column;gap:6px}
.h-win__l{display:flex;justify-content:space-between;align-items:baseline;font-size:.8125rem;color:var(--ink-2)}
.h-win__l strong{font-size:var(--fs-md);color:var(--foreground);font-weight:700}
.h-win__r{font-size:var(--fs-xs);color:var(--ink-2)}
.h-limit .meter__track{background:var(--surface)}
.h-limit__note{margin-top:auto;font-size:var(--fs-xs);color:var(--ink-2);padding-top:var(--s3);border-top:1px solid var(--separator)}

/* ============ settings ============ */
.h-page--settings{overflow:auto;padding-bottom:var(--s5)}
.h-setcol{width:640px;margin:0 auto;display:flex;flex-direction:column;gap:var(--s4)}
.h-setcol .h-pagehead{padding-bottom:0}
.h-saved{display:inline-flex;align-items:center;gap:6px;font-size:var(--fs-xs);font-weight:500;color:var(--success-soft-foreground)}
.h-sset{display:flex;flex-direction:column;gap:6px}
.h-sset__h{font-size:.8125rem;font-weight:600;padding:0 var(--s2)}
.h-sset__d{font-size:var(--fs-xs);color:var(--ink-2);padding:0 var(--s2)}
.h-frow{display:flex;align-items:center;justify-content:space-between;gap:var(--s4);min-height:52px;padding:var(--s2) var(--s4)}
.h-frow+.h-frow{border-top:1px solid var(--separator)}
.h-frow__t{display:flex;flex-direction:column;min-width:0}
.h-frow__l{font-weight:500}
.h-frow__h{font-size:var(--fs-xs);color:var(--ink-2)}
.h-frow__c{display:flex;align-items:center;flex:none}
.h-frow .tabs__list-container{background:var(--surface)}
.h-frow .tabs__tab{width:auto;padding:0 var(--s4)}
.h-frow .tabs__indicator{background:var(--default)}
.h-frow .input{background:var(--surface);height:36px}
.h-in-wide{width:240px}.h-in-short{width:96px}
.h-sel{min-width:180px;background:var(--surface);height:36px}
.h-swatches{display:flex;gap:var(--s2)}
.h-swatch{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:50%;border:0;background:var(--sw);color:#fff;cursor:pointer}
.h-swatch.is-on{box-shadow:0 0 0 2px var(--surface-secondary),0 0 0 4px var(--sw)}
.h-collapsed{gap:0}
.h-collapsed li+li{border-top:1px solid var(--separator)}
.h-srow{display:flex;align-items:center;justify-content:space-between;width:100%;min-height:44px;padding:0 var(--s3) 0 var(--s4);border:0;background:none;font:inherit;font-weight:500;color:var(--foreground);cursor:pointer;text-align:left}
.h-srow:hover{background:var(--hover)}
.h-srow .ic{color:var(--ink-2)}
.h-chain__r{display:flex;align-items:center;gap:var(--s3);min-height:48px;padding:0 var(--s2) 0 var(--s2)}
.h-chain__r+.h-chain__r,.h-chain__add{border-top:1px solid var(--separator)}
.h-grip{display:inline-flex;align-items:center;justify-content:center;width:28px;height:32px;border:0;border-radius:var(--r-sm);background:none;color:var(--ink-2);cursor:grab}
.h-chain__i{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:12px;background:var(--surface);font-size:var(--fs-xs);font-weight:600}
.h-chain__n{flex:1;font-weight:500}
.h-chain__r .button--icon-only{color:var(--ink-2)}
.h-chain__add{padding:var(--s1) var(--s2)}
.h-chain__add .button{color:var(--accent-soft-foreground)}
.h-conn{display:flex;align-items:center;gap:var(--s3);min-height:56px;padding:var(--s2) var(--s3) var(--s2) var(--s4)}
.h-conn+.h-conn{border-top:1px solid var(--separator)}
.h-conn__ic{display:flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:var(--r-md);background:var(--surface)}
.h-conn__t{display:flex;flex-direction:column;flex:1;min-width:0}
.h-conn__n{font-weight:600;line-height:1.25rem}
.h-conn__d{font-size:var(--fs-xs);color:var(--ink-2)}
.h-conn .button--secondary{--button-bg:var(--surface);background:var(--surface)}
.h-inset .chip--success.chip--soft{background:var(--surface)}

/* ============ mobile ============ */
body.is-mobile{background:var(--surface)}
.h-m{display:grid;grid-template-columns:minmax(0,1fr);height:100vh;background:var(--surface)}
.h-m .button{min-height:44px}
.h-m .button--icon-only{width:44px;min-width:44px;height:44px}
.h-m--chat{grid-template-rows:52px 44px minmax(0,1fr) auto}
.h-mnav{display:flex;align-items:center;gap:0;padding:0 var(--s1)}
.h-mnav__t{flex:1;min-width:0;text-align:center;font-size:var(--fs-md);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding-left:44px}
.h-mstrip{display:flex;gap:var(--s1);padding:0 var(--s3);overflow-x:auto;scrollbar-width:none;border-bottom:1px solid var(--separator)}
.h-mstab{display:flex;align-items:center;flex:none;height:44px;padding:4px 0;border:0;background:none;font:inherit;color:var(--ink-2);cursor:pointer}
.h-mstab{gap:6px;padding:0 12px;border-radius:14px;height:36px;margin:4px 0;font-weight:500}
.h-mstab.is-active{background:var(--default);color:var(--foreground)}
.h-mstab__t{max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-mstab__t.h-mono{font-size:var(--fs-xs)}
.h-mthread{min-height:0;overflow:auto}
.h-mthread .h-thread__col{padding:var(--s2) var(--s4) var(--s3)}
.h-mfoot{display:flex;flex-direction:column;gap:6px;padding:var(--s2) var(--s3) var(--s3)}
.h-m .h-bubble{max-width:90%}
.h-m .h-used,.h-m .h-fold,.h-m .h-thought>summary{min-height:44px}
.h-m .h-composer{padding:var(--s2) var(--s2) var(--s1)}
.h-m .h-composer__in{min-height:44px}
.h-m .h-ringbtn{width:44px;height:44px;border-radius:22px}
.h-m .h-send.button--icon-only{width:44px;height:44px;border-radius:22px}
.h-m .h-mini .tabs__tab{height:36px;padding:0 var(--s3)}
.h-m .h-qcard__a .button--icon-only{width:44px;min-width:44px;height:44px}
.h-m .h-qcard{padding:0 0 0 14px}
.h-m .h-link{min-height:44px}
.h-m .h-queue__bar{min-height:28px}
.h-m .h-model{height:44px}
.h-m--board{grid-template-rows:auto minmax(0,1fr) auto;position:relative}
.h-mhead{display:flex;flex-direction:column;gap:var(--s2);padding:var(--s3) var(--s4) var(--s2)}
.h-mtitle{font-size:2.125rem;line-height:2.5rem;font-weight:700;letter-spacing:-.02em}
.h-switcher--m{min-height:44px}
.h-mhead__row{display:flex;align-items:center;gap:var(--s2)}
.h-mhead .tabs__tab{width:auto;padding:0 var(--s4);min-height:40px}
.h-coldots{display:flex;justify-content:center;gap:0}
.h-coldot{width:24px;height:24px;border:0;background:none;padding:0;display:inline-flex;align-items:center;justify-content:center;cursor:pointer}
.h-coldot::after{content:"";width:7px;height:7px;border-radius:50%;background:color-mix(in oklab,var(--foreground) 24%,transparent)}
.h-coldot.is-on::after{background:var(--foreground);width:18px;border-radius:4px}
.h-mcols{display:flex;gap:var(--s3);padding:0 var(--s4) var(--s3);overflow-x:auto;scroll-snap-type:x mandatory;scroll-padding:0 var(--s4);scrollbar-width:none;min-height:0}
.h-mcol{flex:none;width:84vw;scroll-snap-align:start;display:flex;flex-direction:column;min-height:0;background:var(--surface-secondary);border-radius:var(--r-xl);padding:0 6px 6px}
.h-mcol .h-col__head{position:static}
.h-mcol__list{display:flex;flex-direction:column;gap:var(--s2);overflow:auto;min-height:0;flex:1;padding-bottom:72px}
.h-m .h-card__t{font-size:var(--fs-md)}
.h-m .h-card__r3{overflow:visible}
.h-m .h-roll{height:44px;min-width:44px;margin:-12px 0;padding:0 8px 0 4px;background:none;justify-content:center;isolation:isolate}
.h-m .h-roll::before{content:"";position:absolute;inset:12px 0;border-radius:10px;background:var(--default);z-index:-1}
.h-m .h-roll:hover{background:none}
.h-fab.button--icon-only{position:absolute;right:var(--s4);bottom:76px;width:56px;height:56px;min-width:56px;border-radius:28px;box-shadow:var(--overlay-shadow);z-index:3}
.h-mtabs{display:grid;grid-template-columns:repeat(4,1fr);height:56px;border-top:1px solid var(--separator);background:var(--surface)}
.h-mtab{display:flex;align-items:center;justify-content:center;color:var(--ink-2)}
.h-mtab.is-active{color:var(--accent-soft-foreground)}

/* ---- fit pass ---- */
.switch{display:inline-flex;flex-direction:row;align-items:center}
.h-mini .tabs__tab{width:auto;white-space:nowrap}
.h-mini{flex:none}
.h-ringbtn{width:auto;padding:0 8px 0 6px;gap:5px}
.h-ringbtn__n{font-size:var(--fs-xs);font-weight:600;color:var(--ink-2)}
.h-block--cmd{flex-direction:row;align-items:center;gap:var(--s3);padding:2px 2px 2px var(--s3)}
.h-block__k{font-size:var(--fs-xs);font-weight:500;color:var(--ink-2);flex:none}
.h-pre--line{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.h-filterbar__search{width:220px}
.h-filterbar__search .search-field__input{min-width:0}
.h-board{padding-bottom:48px}
.h-todorail{margin-bottom:52px}
.h-orgdetail{margin-bottom:52px}
.h-cgrid{padding-bottom:48px}
.h-solohead{position:static;padding:var(--s3) var(--s3) var(--s1) var(--s5);pointer-events:auto;flex:none}
.h-solohead__t{padding:0;background:none}
.h-solo .h-thread__col{padding-top:var(--s2)}
.h-thread__scroll--top{flex-direction:column}
.h-ghost{top:300px;left:auto;right:300px}
.h-page--settings{padding-top:var(--s3);padding-bottom:56px}
.h-setcol{gap:var(--s3)}
.h-setcol .h-pagehead{min-height:44px}
.h-frow{min-height:48px;padding:6px var(--s4)}
.h-srow{min-height:38px}
.h-chain__r{min-height:42px}
.h-conn{min-height:50px;padding:6px var(--s3) 6px var(--s4)}
.h-sset__hr{display:flex;align-items:center;justify-content:space-between;padding-right:2px}
.h-sset__add.button{height:24px;min-height:24px;padding:0 8px;font-size:var(--fs-xs);color:var(--accent-soft-foreground)}
.h-m .h-umsg__time{display:none}
.h-m .h-qcard{border-radius:22px}

/* ---- fit pass 2 ---- */
body{font-family:Inter,"JetBrains Mono",var(--font-sans)}
.h-composer{padding:var(--s2) var(--s2) var(--s2) var(--s3)}
.h-composer__row{display:flex;align-items:center;gap:var(--s2)}
.h-composer__row .h-composer__in{flex:1;min-width:0}
.h-composer__mode{display:flex;align-items:center;gap:6px;flex:none}
.h-block--res{position:relative;padding-top:6px}
.h-block__copy{position:absolute;top:2px;right:2px}
.h-block--res .h-pre{line-height:1.45}
.h-toolcard{padding:var(--s2) 10px 10px;gap:6px}
.h-thread__col{gap:6px;padding-top:var(--s2)}
.h-used,.h-thought>summary,.h-fold{min-height:28px}
.h-umsg{margin-top:var(--s1)}
.h-acts .button{height:28px;min-height:28px}
.h-todopane .h-todotabs .tabs__tab{padding:0 7px;font-size:.8125rem}
.h-todopane .h-todotabs{overflow-x:auto;scrollbar-width:none;-webkit-mask-image:linear-gradient(90deg,#000 calc(100% - 28px),transparent);mask-image:linear-gradient(90deg,#000 calc(100% - 28px),transparent)}
.h-todopane .h-todotabs .tabs{min-width:max-content}
.h-todopane .h-todotabs .tabs__list{gap:0}
.h-todopane .h-todotabs .h-count{margin-left:4px}

/* ---- fit pass 3 ---- */
.h-deleg{padding:var(--s2) var(--s3) var(--s2) var(--s2)}
.h-deleg__h{gap:var(--s2);min-width:0}
.h-deleg__h strong{white-space:nowrap}
.h-deleg__t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--foreground)}
.h-deleg>.ic{display:none}
.h-toolcard__h{gap:6px;min-height:28px}
.h-toolcard__h .h-used__t{color:var(--foreground)}
.h-prose{line-height:1.5}
.h-qcard{padding:2px 4px 2px 14px}
.h-thread__foot{gap:6px;padding-bottom:var(--s3)}

.h-work .h-thread__col{gap:5px;padding-top:4px;padding-bottom:4px}
.h-work .h-turn{gap:5px}
.h-more{margin-top:0;padding:0}
.h-block--res{padding-bottom:6px}
.h-ol{gap:2px}
.h-bubble{max-width:92%}
.h-composer__in{min-height:36px;padding:6px 2px}

.h-work .h-thread__foot{padding-bottom:var(--s2)}
.h-work .h-composer{padding-top:6px;padding-bottom:6px}

.h-cmthint{display:inline-flex;align-items:center;gap:4px;font-size:var(--fs-xs);color:var(--ink-2);white-space:nowrap;margin-right:var(--s1)}
.h-cmthint .kbd{min-width:22px;height:22px;justify-content:center}
.h-todopane .h-todotabs .tabs__tab{padding:0 5px}
.h-todopane .h-todotabs .h-count{margin-left:3px;padding:0 4px}

/* chat-solo: keep the thread clear of the drop preview's edge */
.h-solo .h-thread__col,.h-solo .h-thread__foot{padding-right:60px}

.h-ghost{top:372px;right:250px}
.h-drop__rect{border-style:solid;background:color-mix(in oklab,var(--accent) 8%,transparent)}

/* ---- QA round 1 ---- */
.h-cstatus{display:inline-flex;overflow:visible;min-width:0;flex:0 1 auto}
.h-cstatus__t{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* mobile: 44px hit areas, smaller visible pills */
.h-mstab{position:relative;height:44px;margin:0;padding:0 12px;background:none;border-radius:0;z-index:0}
.h-mstab::before{content:"";position:absolute;inset:4px 0;border-radius:14px;z-index:-1}
.h-mstab.is-active{background:none}
.h-mstab.is-active::before{background:var(--default)}
.h-m .h-mini .tabs__tab,.h-mhead .tabs__tab{height:44px;min-height:44px}
.h-m .h-mini .tabs__list-container{border-radius:24px}
.h-mhead .tabs__list-container{border-radius:26px}
.h-coldot{width:44px;height:44px}
.h-coldots{margin-top:-8px;margin-bottom:-8px}
.h-m .h-composer{padding:var(--s1)}
.h-m .h-composer__mode{padding:0 0 0 var(--s2)}
.h-m .h-composer__in{padding:var(--s1) var(--s2)}
.h-mfoot{padding:var(--s2) var(--s2) var(--s2)}
.h-m .h-composer__bar{gap:0}
.h-fbicon{color:var(--ink-2)}
/* org detail: the product's panel, 520px at this width */
.h-orgpage{grid-template-columns:minmax(0,1fr) 520px}
.h-orgmap{min-width:780px}
.h-orgdetail{gap:var(--s5);padding:var(--s5)}
.h-od__head{display:flex;align-items:center;gap:var(--s3)}
.h-od__head .h-bigav{width:56px;height:56px;font-size:1.75rem;margin:0;flex:none}
.h-od__name{flex:1;min-width:0}
.h-od__id{font-size:var(--fs-xs);color:var(--ink-2)}
.h-od__acts{display:flex;align-items:center;gap:var(--s2)}
.h-od__acts .chip{text-transform:capitalize}
.h-od__acts .button--outline{height:28px;min-height:28px;padding:0 10px}
.h-od__grid{display:grid;grid-template-columns:1fr 1fr;gap:var(--s4);padding:var(--s3) var(--s4);border-radius:var(--r-lg);background:var(--surface)}
.h-od__k{font-size:var(--fs-xs);font-weight:600;color:var(--ink-2);margin-bottom:2px}
.h-od__v{font-weight:500}
.h-od__sec{display:flex;flex-direction:column;gap:var(--s1)}
.h-quiet2{color:var(--foreground)}
.h-recent__tt{display:flex;flex-direction:column;flex:1;min-width:0}
.h-recent__r{min-height:48px}
.h-recent__t{font-family:var(--mono);font-size:.8125rem}
/* cron / limits trailing */
.h-updated{font-size:var(--fs-xs);color:var(--ink-2)}
.h-refresh{color:var(--ink-2)}
/* todo page: the product's centred 1080px grid, rail 36px from the main column */
.h-todopage__body{width:100%;max-width:1080px;margin:0 auto;grid-template-columns:minmax(0,1fr) 260px;column-gap:36px;padding:0 var(--s6)}
.h-todomain__scroll{padding:var(--s4) 0 var(--s3)}
.h-todomain__scroll>*{max-width:none}
.h-todomain .h-cmtbox{margin:0 0 var(--s3);max-width:none}
.h-todorail{margin:var(--s3) 0 52px}
/* comment hint: one key pair */
.h-keys .kbd__content{display:inline-flex;align-items:center;gap:3px}
.h-cmthint .h-keys{min-width:0;padding:0 6px;background:var(--surface);height:22px}

/* narrow composer (chat-solo beside the peek): the status keeps its dot, its words move to the tooltip */
.h-solo .h-cstatus__t{display:none}

/* org nodes: every node shows its full "Role · Status" */
.h-node__r{white-space:normal;overflow:visible;text-overflow:clip}
.h-dept__r{margin-left:14px}
.h-dept__r::before{left:-9px}
.h-dept__r>li::before{left:-9px;width:9px}
.h-node{gap:10px;padding:var(--s2) 10px var(--s2) var(--s2)}
.h-recent__t{font-family:var(--font);font-size:var(--fs-sm);font-weight:500}
.h-od__acts .button--outline{border:1px solid color-mix(in oklab,var(--foreground) 28%,transparent);background:transparent}


/* ================= v4: chat pane with the context inspector ================= */
.h-fs12{font-size:var(--fs-xs)}
.h-link--danger{color:var(--danger-soft-foreground)}
.h-work>.h-pane.h-pane--chat{flex:1 1 0}
.h-work>.h-pane.h-pane--todo{flex:0 0 356px;min-width:340px}
.h-crumbs{white-space:nowrap}
.h-cpane{display:flex;flex:1;min-height:0;min-width:0}
.h-cpane>.h-thread{min-width:0}
.h-chead{display:flex;align-items:center;gap:var(--s2);padding:var(--s2) var(--s4) var(--s1);flex:none;min-width:0}
/* Todo links: main is primary, mentioned are quiet */
.h-tlinks{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:nowrap}
.h-tlinks__k{font-size:var(--fs-xs);color:var(--ink-2);white-space:nowrap;margin-left:var(--s1)}
.h-tlink{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px 0 8px;border:0;border-radius:14px;background:var(--default);color:var(--default-foreground);font:inherit;font-size:var(--fs-xs);font-weight:500;white-space:nowrap;min-width:0;flex:none;cursor:pointer}
.h-tlink:hover{background:var(--default-hover)}
.h-tlink__id{font-size:var(--fs-xs);font-weight:600}
.h-tlink__t{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:.8125rem}
.h-tlink--main{background:var(--accent-soft);color:var(--accent-soft-foreground);flex:0 1 auto}
.h-tlink--main:hover{background:color-mix(in oklab,var(--accent) 22%,var(--surface))}
.h-tlink--main .h-st{color:var(--accent-soft-foreground)}
/* inspector */
.h-insp{width:252px;flex:none;display:flex;flex-direction:column;min-height:0;border-left:1px solid var(--separator);background:var(--surface)}
.h-insp--solo{width:300px}
.h-insp__h{display:flex;align-items:center;gap:var(--s2);height:44px;padding:0 6px 0 var(--s4);border-bottom:1px solid var(--separator);flex:none}
.h-insp__t{font-size:var(--fs-sm);font-weight:600}
.h-insp__turn{display:inline-flex;align-items:center;gap:6px;margin-left:auto;font-size:var(--fs-xs);color:var(--ink-2);font-variant-numeric:tabular-nums;white-space:nowrap}
.h-insp__scroll{flex:1;min-height:0;overflow:auto;padding:var(--s1) var(--s2) var(--s3)}
.h-isec+.h-isec{border-top:1px solid var(--separator)}
.h-isec__hh{font:inherit}
.h-isec__h{display:flex;align-items:center;gap:var(--s2);width:100%;min-height:32px;padding:0 6px 0 var(--s2);border:0;border-radius:var(--r-sm);background:none;font:inherit;font-size:.8125rem;font-weight:600;color:var(--foreground);cursor:pointer;text-align:left;margin:1px 0}
.h-isec__h:hover{background:var(--hover)}
.h-isec__ic{display:inline-flex;color:var(--ink-2)}
.h-isec__t{flex:1;min-width:0;white-space:nowrap}
.h-isec__s{font-size:var(--fs-xs);font-weight:500;color:var(--ink-2);white-space:nowrap;font-variant-numeric:tabular-nums}
.h-isec__chev{color:var(--ink-2)}
.h-isec__b{display:flex;flex-direction:column;gap:6px;padding:0 var(--s2) 10px}
.h-itodos{display:flex;flex-direction:column;gap:2px;margin:0 calc(var(--s2) * -1)}
.h-itodo{display:flex;align-items:flex-start;gap:var(--s2);padding:6px var(--s2);border-radius:var(--r-md)}
.h-itodo:hover{background:var(--hover)}
.h-itodo .h-st{margin-top:2px}
.h-itodo--main{background:var(--accent-soft)}
.h-itodo--main:hover{background:color-mix(in oklab,var(--accent) 20%,var(--surface))}
.h-itodo--main .h-st,.h-itodo--main .h-itodo__id{color:var(--accent-soft-foreground)}
.h-itodo__b{display:flex;flex-direction:column;gap:1px;min-width:0}
.h-itodo__r{display:flex;align-items:center;gap:6px}
.h-itodo__id{font-size:var(--fs-xs);font-weight:600}
.h-itag{font-size:11px;line-height:16px;font-weight:600;padding:0 6px;border-radius:6px;background:var(--accent);color:var(--accent-foreground)}
.h-itodo__st{font-size:var(--fs-xs);color:var(--ink-2)}
.h-itodo__t{font-size:.8125rem;line-height:1.3;font-weight:500;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.h-itodo__v{font-size:var(--fs-xs);color:var(--ink-2);line-height:1rem}
.h-ikv{display:flex;flex-direction:column;gap:0}
.h-ikv>div{display:grid;grid-template-columns:60px minmax(0,1fr);align-items:center;gap:var(--s2);min-height:26px}
.h-ikv__m{display:flex;align-items:center;justify-content:space-between;gap:var(--s2)}
.h-itodo--ment{align-items:center;padding-top:4px;padding-bottom:4px}
.h-itodo--ment .h-st{margin-top:0}
.h-itodo__t1{flex:1;min-width:0;font-size:.8125rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-ikv dt{font-size:var(--fs-xs);color:var(--ink-2)}
.h-ikv dd{margin:0;font-size:.8125rem;font-weight:500;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-ikv--tight>div{min-height:24px}
.h-effort{display:inline-flex;gap:2px;padding:2px;border-radius:10px;background:var(--default)}
.h-effort button{height:22px;padding:0 7px;border:0;border-radius:8px;background:none;font-size:var(--fs-xs);font-weight:500;color:var(--default-foreground);cursor:pointer}
.h-effort .is-on{background:var(--surface);color:var(--foreground);box-shadow:0 1px 2px rgb(0 0 0 / .08)}
.h-irow{display:flex;gap:var(--s2)}
.h-irow--split{align-items:center;justify-content:space-between}
.h-ibtn.button{height:28px;min-height:28px;padding:0 10px;gap:6px;font-size:var(--fs-xs)}
.h-cw{display:flex;flex-direction:column;gap:var(--s2)}
.h-cw__h{display:flex;align-items:baseline;gap:4px;font-size:var(--fs-xs);color:var(--ink-2)}
.h-cw__h strong{font-size:var(--fs-md);color:var(--foreground);font-weight:600}
.h-cw__pct{margin-left:auto;font-size:.8125rem;font-weight:600;color:var(--foreground)}
.h-cwbar{position:relative;display:flex;gap:2px;height:10px;border-radius:5px;background:var(--default)}
.h-cwbar__s{display:block;height:100%;border-radius:3px}
.h-cwbar__s:first-child{border-radius:5px 3px 3px 5px}
.h-cwbar__s--sys{background:color-mix(in oklab,var(--foreground) 38%,var(--surface))}
.h-cwbar__s--files{background:var(--accent)}
.h-cwbar__s--conv{background:oklch(60% .16 295)}
.h-cwbar__s--team{background:var(--success)}
.h-cwbar__mark{position:absolute;top:-3px;width:2px;height:16px;border-radius:1px;background:color-mix(in oklab,var(--foreground) 45%,transparent)}
.h-cwleg{display:flex;flex-direction:column;gap:0}
.h-cwleg li{display:flex;align-items:center;gap:var(--s2);font-size:var(--fs-xs);min-height:19px;min-width:0;white-space:nowrap}
.h-cwleg li>span:first-of-type{overflow:hidden;text-overflow:ellipsis;min-width:0}
.h-cwleg li>span:first-of-type{flex:1;color:var(--foreground)}
.h-cwleg .h-num{color:var(--ink-2)}
.h-cwleg i{width:8px;height:8px;border-radius:2px;flex:none}
.h-ws{display:flex;flex-direction:column;gap:6px}
.h-ws__b{display:flex;align-items:center;gap:6px;min-width:0;color:var(--ink-2)}
.h-ws__br{font-size:var(--fs-xs);font-weight:600;padding:1px 6px;border-radius:6px;background:var(--default);color:var(--foreground);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.h-ws__m{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.h-wsc{display:inline-flex;align-items:center;gap:3px;height:20px;padding:0 7px;border-radius:10px;background:var(--default);color:var(--default-foreground);font-size:11px;font-weight:600}
.h-wsc--warn{background:var(--warning-soft);color:var(--warning-soft-foreground)}
.h-ws__cwd{font-size:11px}
.h-wsf{display:flex;flex-direction:column}
.h-wsf li{display:flex;align-items:center;gap:var(--s2);min-height:24px}
.h-wsf__st{display:inline-flex;width:16px;justify-content:center;flex:none}
.h-wsf__st .h-spin,.h-wsf__st .h-spin svg{width:14px;height:14px}
.h-wsf__p{flex:1;min-width:0;font-size:var(--fs-xs);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-wsf__r{font-size:var(--fs-xs);color:var(--ink-2)}
.h-iteam__r{display:flex;align-items:center;gap:var(--s2);width:100%;padding:var(--s2);border:0;border-radius:var(--r-md);background:var(--surface-secondary);font:inherit;color:var(--foreground);text-align:left;cursor:pointer}
.h-iteam__r:hover{background:var(--surface-tertiary)}
.h-iteam__r .avatar--sm.h-av{width:24px;height:24px}
.h-iteam__b{display:flex;flex-direction:column;flex:1;min-width:0}
.h-iteam__n{font-weight:600;font-size:.8125rem;line-height:1.1rem}
.h-iteam__t{font-size:var(--fs-xs);color:var(--ink-2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:1rem}
.h-iteam .chip{gap:4px}
.h-iatt{display:flex;flex-direction:column;gap:4px}
.h-file--row{display:flex;width:100%}
.h-file--row .h-file__n{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-spend{display:flex;flex-direction:column}
.h-spend>div{display:flex;justify-content:space-between;align-items:center;min-height:26px}
.h-spend dt{font-size:var(--fs-xs);color:var(--ink-2)}
.h-spend dd{margin:0;font-size:.8125rem;font-weight:600}
.h-isched{display:flex;flex-direction:column;gap:6px}
.h-isched__r{display:flex;flex-direction:column;gap:2px;padding:var(--s2) var(--s3);border-radius:var(--r-md);background:var(--surface-secondary)}
.h-isched__h{display:flex;align-items:center;gap:6px;font-size:var(--fs-xs);color:var(--ink-2)}
.h-isched__h .h-isched__a{margin:0 0 0 auto;gap:var(--s2)}
.h-isched__h strong{color:var(--foreground);font-weight:600}
.h-isched__t{font-size:.8125rem;line-height:1.35;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.h-isched__a{display:flex;gap:var(--s3);margin-top:2px}
/* above the composer */
.h-sched{display:flex;flex-direction:column;padding:4px 4px 4px var(--s3);border-radius:var(--r-lg);background:var(--surface-secondary)}
.h-sched__h{display:flex;align-items:center;gap:6px;min-height:24px;padding-right:var(--s2);font-size:var(--fs-xs);font-weight:600;color:var(--ink-2)}
.h-sched__l{display:flex;flex-direction:column}
.h-sched__r{display:flex;align-items:center;gap:var(--s2);min-height:30px}
.h-sched__at{flex:none;font-size:var(--fs-xs);font-weight:600;padding:2px 8px;border-radius:8px;background:var(--surface);color:var(--foreground);white-space:nowrap}
.h-sched__t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:.8125rem}
.h-sched__a{display:flex;align-items:center;gap:2px;color:var(--ink-2);flex:none}
.h-sched__a .h-link{padding:0 6px;line-height:28px}
.h-sched__a .h-link:not(.h-link--danger){color:var(--accent-soft-foreground)}
.h-qcard__k{font-size:var(--fs-xs);font-weight:600;color:var(--ink-2);flex:none}
.h-sched--compact{padding:2px 4px 2px 10px}
.h-sched__ic{display:inline-flex;color:var(--ink-2);flex:none}
.h-pane--chat .h-thread__col{padding:8px 14px 4px;gap:4px}
.h-pane--chat .h-turn{gap:4px}
.h-pane--chat .h-thread__foot{padding-left:12px;padding-right:12px;gap:4px}
.h-pane--chat .h-composer{padding-top:4px;padding-bottom:4px}
.h-pane--chat .h-acts .button{height:26px;min-height:26px}
.h-qcard{gap:var(--s2)}
/* composer */
.h-composer{gap:0}
.h-composer__bar{gap:2px}
.h-composer__mode{margin-right:2px}
.h-stop.button--icon-only{width:32px;min-width:32px;height:32px;border-radius:16px}
.h-sendgrp{display:inline-flex;align-items:stretch;gap:2px;margin-left:2px}
.h-stream,.h-mtodo,.h-todomain__scroll,.h-todopane__scroll,.h-thread__scroll,.h-insp__scroll,.h-mthread{position:relative}
.h-sendgrp .h-send.button--icon-only{border-radius:16px 6px 6px 16px;width:34px;min-width:34px}
.h-sendsched{display:inline-flex;align-items:center;justify-content:center;width:30px;height:32px;border:0;border-radius:6px 16px 16px 6px;background:var(--accent);color:var(--accent-foreground);cursor:pointer;padding:0 4px 0 2px}
.h-sendsched:hover,.h-sendsched.is-open{background:color-mix(in oklab,var(--foreground) 18%,var(--accent))}
/* schedule popover */
.h-spop{position:absolute;right:20px;bottom:calc(100% + var(--s2));width:328px;z-index:6;color:var(--foreground)}
.h-spop .popover__dialog{display:flex;flex-direction:column;gap:var(--s3);padding:var(--s3)}
.h-spop__h{display:flex;flex-direction:column;gap:2px;padding:0 var(--s1)}
.h-spop__l{display:flex;flex-direction:column;gap:2px}
.h-spop__o{display:flex;align-items:center;gap:var(--s2);width:100%;min-height:34px;padding:0 var(--s2);border:0;border-radius:var(--r-md);background:none;font:inherit;font-size:.8125rem;color:var(--foreground);cursor:pointer;text-align:left}
.h-spop__o>span:first-of-type{flex:1}
.h-spop__o .ic{color:var(--ink-2)}
.h-spop__o:hover{background:var(--hover)}
.h-spop__o.is-sel{background:var(--accent-soft);color:var(--accent-soft-foreground);font-weight:600}
.h-spop__o.is-sel .ic{color:var(--accent-soft-foreground)}
.h-spop__at{font-size:var(--fs-xs);color:var(--ink-2)}
.h-spop__o.is-sel .h-spop__at{color:var(--accent-soft-foreground)}
.h-spop__dt{display:grid;grid-template-columns:1fr 96px;gap:var(--s2)}
.h-spop__f{display:flex;flex-direction:column;gap:4px;font-size:var(--fs-xs);font-weight:500;color:var(--ink-2)}
.h-spop__f .input{height:34px;background:var(--surface-secondary)}
.h-spop__tz{display:flex;align-items:center;gap:6px;font-size:var(--fs-xs);color:var(--ink-2)}
.h-spop__f2{display:flex;justify-content:flex-end;gap:var(--s2)}
/* chat-solo header with Todo links */
.h-solohead{gap:var(--s3);align-items:flex-start}
.h-solohead__l{display:flex;flex-direction:column;gap:6px;min-width:0;flex:1}
.h-solohead__t{max-width:100%;font-size:var(--fs-lg);line-height:1.625rem}
.h-solohead .h-pill{flex:none;margin-left:auto}
.h-tlink--main{overflow:hidden}
.h-pane--solo .h-drop__rect,.h-work--solo .h-drop__rect{width:calc(100% / 3);justify-content:flex-start;padding-top:96px}
.h-work--solo .h-ghost{top:52px;right:44px;transform:rotate(-2deg)}
.h-drop__rect{flex-direction:column;gap:var(--s2)}
.h-drop__sub{font-size:var(--fs-xs);font-weight:600;color:var(--accent-soft-foreground);padding:2px 10px;border-radius:10px;background:var(--surface)}
/* mobile chat */
.h-m--chat{grid-template-rows:52px 52px 44px 44px minmax(0,1fr) auto}
.h-mlinks{display:flex;align-items:center;gap:var(--s2);padding:0 var(--s3);min-width:0}
.h-tlink--m{height:44px;border-radius:22px;padding:0 var(--s4) 0 var(--s3);font-size:var(--fs-sm)}
.h-tlink--m .h-tlink__t{font-size:var(--fs-sm)}
.h-tlink--more{height:44px;min-width:52px;justify-content:center;border-radius:22px;font-size:var(--fs-sm);font-weight:600}
.h-mstab .h-tl{width:22px;height:22px}
.h-mstab.is-unread .h-mstab__t{color:var(--foreground);font-weight:600}
.h-mctx{display:flex;align-items:center;gap:6px;width:100%;height:44px;padding:0 var(--s4);border:0;border-bottom:1px solid var(--separator);background:none;font:inherit;font-size:.8125rem;font-weight:500;color:var(--foreground);cursor:pointer;min-width:0;white-space:nowrap}
.h-mctx>.ic,.h-mctx .h-num{color:var(--ink-2)}
.h-mctx>.ic:last-child{margin-left:auto}
.h-mctx__sep{width:3px;height:3px;border-radius:50%;background:var(--ink-2);flex:none;margin:0 2px}
.h-mctx__br{font-size:var(--fs-xs);overflow:hidden;text-overflow:ellipsis;min-width:0}
.h-msched{display:flex;align-items:center;gap:var(--s2);width:100%;min-height:44px;padding:0 var(--s3);border:0;border-radius:var(--r-lg);background:var(--surface-secondary);font:inherit;font-size:.8125rem;color:var(--foreground);cursor:pointer;text-align:left}
.h-msched>span{flex:1}
.h-msched .ic{color:var(--ink-2)}
.h-composer--m .h-composer__bar{gap:0}
.h-m .h-stop.button--icon-only{width:44px;min-width:44px;height:44px;border-radius:22px}
.h-m .h-sendgrp{border-radius:22px}
.h-m .h-sendgrp .h-send.button--icon-only{width:44px;height:44px;border-radius:22px 8px 8px 22px}
.h-m .h-sendsched{width:44px;height:44px;border-radius:8px 22px 22px 8px}
.h-composer--m .h-mini .tabs__tab{padding:0 10px}
.h-composer--m .h-cbtn.button--icon-only{width:44px;min-width:44px}
.h-composer--m .h-mini .tabs__tab{padding:0 8px}


/* ================= v4: board clock chips ================= */
.h-startchip{display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 8px 0 6px;border-radius:10px;background:var(--accent-soft);color:var(--accent-soft-foreground);font-size:var(--fs-xs);font-weight:600;white-space:nowrap;margin-right:var(--s2)}
.h-card__r4{justify-content:flex-start;height:20px}
/* ================= v4: Todo activity filter + richer entries ================= */
.h-actbar{display:flex;align-items:center;gap:var(--s3);margin-bottom:var(--s3)}
.h-sortbtn{margin-left:auto;color:var(--ink-2);gap:6px}
.h-stream{gap:10px}
.h-stream[data-f="comments"]>:not([data-k="comments"]),.h-stream[data-f="history"]>:not([data-k="history"]),.h-stream[data-f="runs"]>:not([data-k="runs"]),.h-stream[data-f="sessions"]>:not([data-k="sessions"]){display:none}
.h-hist,.h-sev{display:flex;align-items:center;gap:var(--s2);min-height:28px;padding-left:4px}
.h-hist>.h-circle{width:20px;height:20px;font-size:11px}
.h-hist__t,.h-sev__t{flex:1;min-width:0;display:flex;align-items:center;flex-wrap:wrap;gap:4px 6px;font-size:.8125rem;color:var(--ink-2);line-height:1.35}
.h-hist__t strong,.h-sev__t strong{color:var(--foreground);font-weight:600}
.h-hv{display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 8px;border-radius:7px;background:var(--surface-secondary);color:var(--foreground);font-size:var(--fs-xs);font-weight:500;white-space:nowrap}
.h-hv--old{color:var(--ink-2);text-decoration:line-through;text-decoration-color:color-mix(in oklab,var(--foreground) 45%,transparent)}
.h-hv--none{text-decoration:none;font-style:italic}
.h-hist__arr{color:var(--ink-2)}
.h-sev .avatar--sm.h-av{width:24px;height:24px}
.h-sev .h-av--emo .avatar__fallback{font-size:.75rem}
.h-sev__n{color:var(--foreground);font-weight:500}
.h-sev .chip{gap:4px}
.h-run{gap:var(--s2)}
.h-run__who{display:inline-flex;align-items:center;gap:6px;font-size:var(--fs-xs);color:var(--ink-2);min-width:0}
.h-run__who .avatar--sm.h-av{width:20px;height:20px}
.h-run__who .h-av--emo .avatar__fallback{font-size:.6875rem}
.h-run--live{background:var(--accent-soft)}
.h-run--live .h-run__who,.h-run--live .h-when{color:color-mix(in oklab,var(--accent-soft-foreground) 80%,var(--foreground))}
.h-run__now{display:flex;align-items:center;gap:var(--s2);padding:6px var(--s3);border-radius:var(--r-md);background:var(--surface);font-size:.8125rem}
.h-run__now>.ic{color:var(--ink-2)}
.h-handoff dt{display:flex;align-items:center;gap:5px}
/* right rail: schedule group */
.h-rsec__hr{display:flex;align-items:center;justify-content:space-between;gap:var(--s2)}
.h-rsec__x{display:inline-flex;align-items:center;gap:4px;font-size:11px;color:var(--ink-2);white-space:nowrap}
.h-prog{display:flex;flex-direction:column;gap:6px}
.h-prog__t{display:flex;align-items:baseline;gap:3px;font-size:var(--fs-xs);color:var(--ink-2)}
.h-prog__t strong{font-size:var(--fs-sm);color:var(--foreground);font-weight:600}
.h-prog__r{margin-left:auto}
.h-todorail .meter__track{background:var(--surface)}
.h-dl{display:inline-flex;align-items:center;gap:6px}
.h-dl__k{font-size:11px;font-weight:600;padding:0 6px;line-height:16px;border-radius:6px;background:var(--surface);color:var(--ink-2)}
.h-railbtn.button{height:30px;min-height:30px;--button-bg:var(--surface);background:var(--surface);gap:6px}
.h-held__sw{flex-direction:column;align-items:flex-start;gap:6px}
.h-dlater{display:inline-flex;align-items:center;gap:6px;font-size:.8125rem;color:var(--accent-soft-foreground);min-height:24px}
/* chat pane Todo tab: activity bar fits pane width */
/* ================= v4: phone Todo ================= */
.h-m--todo{grid-template-rows:52px minmax(0,1fr) auto}
.h-mnav--todo{gap:var(--s1)}
.h-mback{display:inline-flex;align-items:center;gap:2px;min-height:44px;padding:0 var(--s2) 0 var(--s1);border-radius:var(--r-md);color:var(--accent-soft-foreground);font-weight:500;font-size:var(--fs-md)}
.h-mnav__id{flex:1;text-align:center;font-size:var(--fs-sm);font-weight:600;color:var(--ink-2)}
.h-mtodo{min-height:0;overflow:auto;padding:var(--s1) var(--s4) var(--s4);display:flex;flex-direction:column;gap:var(--s3)}
.h-mtodo__head{display:flex;flex-direction:column;gap:var(--s3)}
.h-mtodo__t{font-size:var(--fs-xl);line-height:1.75rem;font-weight:600;letter-spacing:-.015em}
.h-mtabs-sc{margin:0 calc(var(--s4) * -1);padding:0 var(--s4);overflow-x:auto;scrollbar-width:none}
.h-mtabs-sc .h-todotabs{margin:0;min-width:max-content}
.h-mtabs-sc .tabs__tab{height:44px}
.h-mtodo>*{flex:none}
.h-matt{display:flex;flex-direction:column;border-radius:var(--r-lg);background:var(--surface-secondary);overflow:hidden}
.h-matt li+li{border-top:1px solid var(--separator)}
.h-matt__r{display:flex;align-items:center;gap:var(--s3);min-height:48px;padding:0 var(--s3) 0 var(--s4)}
.h-matt__r>.ic{color:var(--ink-2);flex:none}
.h-matt__n{flex:1;min-width:0;font-size:.8125rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-matt__s{font-size:var(--fs-xs);color:var(--ink-2)}
.h-mtodo .h-stream{gap:var(--s3)}
.h-mtodo .h-hist,.h-mtodo .h-sev{align-items:flex-start}
.h-mtodo .h-hist .h-when,.h-mtodo .h-sev .h-when{display:none}
.h-mtodo .h-run__who{display:none}
.h-mtodo .h-handoff div{grid-template-columns:1fr}
.h-mtodo .h-cmt__a{gap:0;margin-left:-10px}
.h-mtodo .h-cmt__a .h-link{min-height:44px;min-width:44px;padding:0 10px}
.h-mtodo__foot .h-cmtbox__in{min-height:44px}
.h-mtodo__foot{padding:var(--s2) var(--s3) var(--s3);border-top:1px solid var(--separator)}
.h-mtodo__foot .h-cmtbox{padding:2px 2px 2px var(--s1)}
.h-mtodo__foot .button--primary.button--icon-only{border-radius:22px}


/* ================= v4: settings, Calendar section ================= */
.h-sset__tag{display:inline-flex;align-items:center;gap:4px;font-size:var(--fs-xs);color:var(--ink-2)}
.h-sset__sub{font-size:var(--fs-xs);font-weight:600;color:var(--ink-2);padding:var(--s2) var(--s2) 0}
.h-frow--stack{flex-direction:column;align-items:stretch;gap:var(--s3);padding-top:var(--s3);padding-bottom:var(--s3)}
.h-gcal{display:flex;align-items:center;gap:var(--s3)}
.h-gcal__ic{display:flex;align-items:center;justify-content:center;width:40px;height:40px;border-radius:var(--r-md);background:var(--surface);flex:none}
.h-gcal__t{display:flex;flex-direction:column;flex:1;min-width:0}
.h-gcal__n{font-weight:600;line-height:1.25rem}
.h-gcal__a{font-size:var(--fs-xs);color:var(--ink-2)}
.h-gcal__st{display:flex;flex-direction:column;align-items:flex-end;gap:4px}
.h-gcal__s{display:inline-flex;align-items:center;gap:4px;font-size:var(--fs-xs);color:var(--ink-2)}
.h-gcal{width:100%}
.h-gcal__acts{display:flex;gap:6px;flex:none}
.h-gcal__acts .button--secondary,.h-gcal__acts .button--tertiary{--button-bg:var(--surface);background:var(--surface)}
.h-hours{display:flex;align-items:center;gap:var(--s3)}
.h-week{display:flex;gap:2px;padding:2px;border-radius:12px;background:var(--surface)}
.h-week__d{width:36px;height:28px;border:0;border-radius:10px;background:none;font:inherit;font-size:var(--fs-xs);font-weight:600;color:var(--ink-2);cursor:pointer}
.h-week__d.is-on{background:var(--accent-soft);color:var(--accent-soft-foreground)}
.h-hours__t{font-size:.8125rem;font-weight:600;white-space:nowrap}
.h-sel--wide{min-width:220px}
.h-sel--short{min-width:96px}
.h-frow__v{font-size:.8125rem;font-weight:500}
.h-page--settings .h-setcol{width:680px}
.h-inset .chip--success.chip--soft{background:var(--surface)}

/* Token nudges (values only): HeroUI's shipped blue, muted grey and soft-chip text sit just under AA. */
:root{--accent:oklch(55% .195 253.83)}
html[data-theme="light"]{
  --muted:oklch(48% .014 286);
  --accent-soft-foreground:color-mix(in oklab,var(--accent) 62%,var(--foreground));
  --success-soft-foreground:color-mix(in oklab,var(--success) 50%,var(--foreground));
  --warning-soft-foreground:color-mix(in oklab,var(--warning) 40%,var(--foreground));
  --danger-soft-foreground:color-mix(in oklab,var(--danger) 55%,var(--foreground));
}

/* The harness reset sets color/font to inherit on every <button>/<input>, which outranks HeroUI's layered rules;
   put back the values HeroUI's own classes declare. */
.button{color:var(--button-fg);font-weight:500}
.tabs__tab{color:var(--muted);font-weight:500}
.tabs__tab[data-selected="true"]{color:var(--segment-foreground)}
.tabs--secondary .tabs__tab[data-selected="true"]{color:var(--foreground)}
.select__trigger,.input,.search-field__input{color:var(--field-foreground)}
.search-field__input::placeholder,.input::placeholder{color:var(--field-placeholder)}

/* ============ v4.1: one tab system ============ */
/* one split everywhere: pane 1 two thirds, pane 2 one third, whatever the section */
.h-app--ws{grid-template-columns:56px minmax(0,1fr)}
.h-work>.h-pane.h-p1{flex:2 1 0;min-width:0}
.h-work>.h-pane.h-p2{flex:1 1 0;min-width:340px}
/* app tabs: icon only until active */
.h-tab--app{flex:none}
.h-tab--app .h-tab__main{justify-content:center;padding:0 8px}
.h-tab--app:not(.is-active) .h-tab__main{width:28px;padding:0}
.h-tab--app:not(:has(+ .h-tab--app)){margin-right:6px}
.h-tab--app:not(:has(+ .h-tab--app))::after{content:"";position:absolute;right:-5px;top:8px;bottom:8px;width:1px;background:var(--separator)}
a.h-tab__main,a.h-tgroup__l{text-decoration:none}
/* the strip never reflows by squeezing: every tab has a fixed text budget that fits the narrowest pane
   (pane 1 beside a sidebar, ~720px; pane 2 beside a sidebar, ~360px). Full titles are in each tab's tooltip. */
.h-work .h-tab,.h-work .h-tgroup{flex:none}
.h-work .h-tab .h-tab__t{max-width:48px}
.h-work .h-tab.is-active .h-tab__t{max-width:104px}
.h-work .h-p2 .h-tab.is-active .h-tab__t{max-width:88px}
.h-app--chat .h-work .h-p2 .h-tab:not(.is-active) .h-tab__t{max-width:40px}
.h-work .h-p1 .h-tab:not(.is-active) .h-tab__t{max-width:72px}
.h-work .h-p1 .h-tab.is-active .h-tab__t{max-width:120px}
.h-work .h-pane--solo .h-tab .h-tab__t{max-width:80px}
.h-work .h-pane--solo .h-tab.is-active .h-tab__t{max-width:150px}
/* on hover the close button takes the unread badge's place, so a tab never changes width under the pointer */
.h-work .h-tab.is-unread:not(.is-active):is(:hover,.is-hover,:focus-within) .h-tbadge{display:none}
.h-app--ws .h-work .h-tab .h-tab__t{max-width:96px}
.h-app--ws .h-work .h-tab.is-active .h-tab__t{max-width:150px}
.h-app--ws .h-work .h-p2 .h-tab .h-tab__t{max-width:72px}
.h-app--ws .h-work .h-p2 .h-tab.is-active .h-tab__t{max-width:120px}
.h-work .h-tgroup__head:not(.is-active):not(:hover):not(:focus-within) .h-tab__x{display:none}
/* chat-solo (layout: Single): the drop preview starts under the strip and reads as the new pane, a third wide */
.h-work--solo .h-drop{top:52px}
.h-work--solo .h-ghost{top:96px;right:44px}
/* phone open-tab strip (v4.1 mixed set) */
a.h-mstab{text-decoration:none;padding:0 10px}
.h-mstab__t{max-width:108px}
.h-mstab:not(.is-active) .h-mstab__t{max-width:64px}
/* chat pane 1: a little more line length so the folded earlier turn stays in the first viewport */
.h-work .h-pane--chat .h-thread__col{padding-left:10px;padding-right:10px}
/* the Todo at pane width: the crumb bar fits a 340px pane; the crumb trail gives way, the actions never clip */
.h-todopane .h-crumbbar{gap:var(--s2)}
.h-todopane .h-crumbs{min-width:0;overflow:hidden}
.h-todopane .h-crumbs a{min-width:0;overflow:hidden;text-overflow:ellipsis}
.h-todopane .h-crumbbar__a{flex:none;margin-right:-6px}
.h-todopane .h-crumbbar__a .button--icon-only{width:30px;min-width:30px}
/* the Triage chat at pane width (pane 2's default tab) */
.h-tri{display:flex;flex-direction:column;flex:1;min-height:0}
.h-tri__head{flex-direction:column;align-items:flex-start;gap:6px;padding:var(--s2) var(--s3)}
.h-tri__t{font-size:1.125rem;font-weight:600;line-height:1.5rem;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-tri__head .h-tlink{max-width:100%}
.h-tri .h-thread__col{gap:var(--s3);padding:var(--s3)}
.h-tri__m{display:flex;align-items:flex-start;gap:var(--s2)}
.h-tri__m .avatar--sm.h-av{width:24px;height:24px;flex:none;margin-top:1px}
.h-tri__m .h-prose{min-width:0}
.h-divider--new{color:var(--accent-soft-foreground);font-weight:600}
.h-divider--new::before,.h-divider--new::after{border-top-color:color-mix(in oklab,var(--accent) 40%,transparent)}
.h-tri .h-thread__foot{padding:0 var(--s3) var(--s3)}
.h-tri__in{display:flex;align-items:center;gap:var(--s2);padding:4px 4px 4px var(--s3);border-radius:20px;background:var(--surface-secondary)}
.h-tri__f{flex:1;min-width:0;height:32px;border:0;background:none;font:inherit;color:var(--foreground);outline:none}
.h-tri__in:focus-within{box-shadow:0 0 0 2px var(--focus)}
.h-tri__f::placeholder{color:var(--field-placeholder)}
/* board as a tab: one-line switch label; tighter card rows so labels show whole at tab width */
.h-page--board .h-switch__l{white-space:nowrap}
.h-intab.h-page--board .h-board{gap:8px}
.h-intab.h-page--board .h-col{padding-left:4px;padding-right:4px}
.h-intab.h-page--board .h-card{padding-left:9px;padding-right:9px}
.h-intab.h-page--board .h-card__r3{gap:4px}
.h-intab.h-page--board .h-card__r3 .h-label{padding:0 5px 0 6px;gap:4px}
`;
const PX = { 1: 4, 2: 8, 3: 12, 4: 16, 5: 20, 6: 24, 8: 32 };
export const px = css => css.replace(/var\(--s(\d)\)/g, (m, n) => PX[n] + "px");
export default px(raw);
