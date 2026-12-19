// The layer on top of Hero's stylesheet: layout, the charts and the grant bars. Hero tokens only; no raw colours, no
// glass or blur. Every state has an icon and a word as well as a style (the bars below differ in fill, border and icon).
export const css = String.raw`
/* ---------------------------------------------------------------- page frame */
.w-page{display:flex;flex-direction:column;flex:1;min-height:0;padding:var(--s4) var(--s6) 0}
.w-page .h-pagehead{padding-bottom:var(--s2);min-height:44px}
.w-page .h-pagehead__t{align-items:center;gap:var(--s5)}
.w-scroll{position:relative;flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:var(--s3);padding-bottom:var(--s5)}
.w-fullpage .w-scroll{overflow:visible}
body.is-full{overflow:visible;height:auto}
body.is-full .h-app{height:auto;min-height:100vh}
.w-sum{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s2) var(--s4)}
.w-when{font-size:var(--fs-sm);color:var(--ink-2);white-space:nowrap;margin-right:var(--s2)}
.w-legendrow{padding-bottom:var(--s2)}
.w-sum__i{display:inline-flex;align-items:center;gap:6px;font-size:var(--fs-sm);color:var(--ink-2)}
.w-sum__i b{font-size:var(--fs-lg);line-height:1.5rem;font-weight:600;color:var(--foreground);font-variant-numeric:tabular-nums}
.w-legend{display:flex;flex-wrap:wrap;gap:4px var(--s3);font-size:var(--fs-xs);color:var(--ink-2)}
.w-legend li{display:inline-flex;align-items:center;gap:5px}
.w-key{width:18px;height:10px;border-radius:3px;border:1px solid var(--separator);background:var(--default)}
.w-key--running{background:var(--accent);border-color:var(--accent)}
.w-key--queued{background:none;border:1.5px dashed var(--foreground)}
.w-key--failed{background:var(--danger-soft);border-color:var(--danger)}
.w-key--timed_out{background:var(--warning-soft);border-color:var(--warning)}
.w-key--cancelled{background:none}
.w-sic{display:inline-flex}
.w-sic--running{color:var(--accent)}.w-sic--finished{color:var(--success-soft-foreground)}.w-sic--failed{color:var(--danger-soft-foreground)}.w-sic--timed_out{color:var(--warning-soft-foreground)}
.w-range{flex:none}
.w-range .tabs__tab{white-space:nowrap}
.w-kind--cooperative{border:1px dashed var(--foreground)}
.w-who{display:inline-flex;align-items:center;gap:6px;min-width:0;white-space:nowrap}
.w-who__n{font-size:var(--fs-sm)}
.w-cpus{display:inline-flex;align-items:center;padding:0 7px;height:20px;border-radius:10px;background:var(--default);font-size:var(--fs-xs);font-weight:500;white-space:nowrap}
.w-notm{display:inline-flex;align-items:center;gap:5px;font-weight:500}
.w-a{color:var(--accent-soft-foreground);text-decoration:underline}

/* readings: label over value, never colour alone (High carries the word) */
.w-read{display:inline-flex;flex-direction:column;gap:1px;min-width:0;padding:0 var(--s3);border-left:1px solid var(--separator)}
.w-read:first-child{border-left:0;padding-left:0}
.w-read__l{display:inline-flex;align-items:center;gap:5px;font-size:var(--fs-xs);color:var(--ink-2);white-space:nowrap}
.w-read__v{font-size:var(--fs-sm);font-weight:600;white-space:nowrap}
.w-read--no .w-read__v{font-weight:500;color:var(--ink-2);font-style:italic}
.w-read--high .w-read__v,.w-read--warn .w-read__v{text-decoration:underline;text-decoration-style:solid;text-underline-offset:3px}

/* ---------------------------------------------------------------- charts */
.w-svg{display:block;overflow:visible}
.w-ax{font:500 12px var(--font);fill:var(--muted)}
.w-grid{stroke:var(--separator);stroke-width:1}
.w-vgrid{stroke:var(--separator);stroke-width:1;stroke-opacity:.55}
.w-line{fill:none;stroke:var(--accent);stroke-width:2;stroke-linejoin:round;stroke-linecap:round}
.w-area{fill:var(--accent);fill-opacity:.14}
.w-press{fill:var(--warning);fill-opacity:.55}
.w-setaside{stroke:var(--foreground);stroke-opacity:.5;stroke-width:1;stroke-dasharray:4 3}
.w-now{stroke:var(--foreground);stroke-width:1.5}
.w-hatch{stroke:var(--muted);stroke-opacity:.45;stroke-width:1.5}
.w-asleepband{fill-opacity:1}
.w-notmeasured{fill-opacity:1}
.w-asked{fill:var(--foreground);fill-opacity:.07;stroke:var(--foreground);stroke-opacity:.6;stroke-width:1.5;stroke-dasharray:3 3}
.w-plot{position:relative}
.w-plot__lbl{position:absolute;display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:var(--r-sm);background:var(--surface);color:var(--foreground);font-size:var(--fs-xs);font-weight:500;white-space:nowrap;box-shadow:var(--surface-shadow, none)}
.w-plot__lbl--l{left:44px}
.w-rowlbl{position:absolute;left:44px;font-size:var(--fs-xs);line-height:1rem;color:var(--ink-2)}
.w-xaxis{position:relative;height:18px;margin-top:2px}
.w-xaxis span{position:absolute;transform:translateX(-50%);font-size:var(--fs-xs);color:var(--ink-2);font-variant-numeric:tabular-nums;white-space:nowrap}
.w-xaxis .w-xaxis__now{transform:translateX(-100%);color:var(--foreground);font-weight:600}

/* bars: a grant is a dotted line while it waits, then a block while it runs */
.w-bars{position:relative;margin-top:6px}
.w-bars::after{content:"";position:absolute;right:0;top:-6px;bottom:0;border-left:1.5px solid var(--foreground);pointer-events:none}
.w-bar{position:absolute;display:flex;align-items:center;gap:5px;padding:0 6px;border-radius:6px;border:1px solid var(--separator);background:var(--default);color:var(--default-foreground);font:inherit;font-size:var(--fs-xs);line-height:1;overflow:hidden;white-space:nowrap;cursor:pointer;min-width:0}
.w-bar__i{display:inline-flex;flex:none}
.w-bar__t{min-width:0;overflow:hidden;text-overflow:ellipsis;font-family:var(--mono);line-height:16px;height:16px}
.w-bar__c{margin-left:auto;padding-left:6px}
.w-bar:hover{border-color:var(--foreground)}
.w-bar.is-open{outline:2px solid var(--focus);outline-offset:1px}
.w-bar--running{background:var(--accent);border-color:var(--accent);color:var(--accent-foreground)}
.w-bar--finished{background:var(--default);color:var(--default-foreground)}
.w-bar--failed{background:var(--danger-soft);border-color:var(--danger);color:var(--danger-soft-foreground)}
.w-bar--timed_out{background:var(--warning-soft);border-color:var(--warning);border-style:dashed;color:var(--warning-soft-foreground)}
.w-bar--cancelled{background:var(--surface);border-color:var(--separator);color:var(--ink-2)}
.w-bar--cancelled .w-bar__t{text-decoration:line-through}
.w-bar--queued{background:var(--surface);border:1.5px dashed var(--foreground);color:var(--foreground)}
.w-wait{position:absolute}
.w-wait::before{content:"";position:absolute;left:0;right:0;top:50%;border-top:2px dotted var(--muted)}

/* ---------------------------------------------------------------- queue rows */
.w-qlist{display:flex;flex-direction:column;gap:var(--s2)}
.w-q{display:grid;grid-template-columns:22px minmax(0,1fr);gap:var(--s2);align-items:start;padding:6px var(--s3);border-radius:var(--r-md);background:var(--surface)}
.w-q__n--run{border:0}
.w-q.is-open{outline:2px solid var(--focus);outline-offset:-2px}
.w-q__n{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:11px;border:1.5px dashed var(--foreground);font-size:var(--fs-xs);font-weight:600}
.w-q__b{min-width:0;display:flex;flex-direction:column;gap:2px}
.w-q__r1,.w-q__r2{flex-wrap:wrap;display:flex;align-items:center;gap:var(--s2);min-width:0}
.w-q__cmd{border:0;background:none;padding:0;font:inherit;font-family:var(--mono);font-size:var(--fs-sm);font-weight:500;color:var(--foreground);min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left;cursor:pointer}
.w-q__w{display:inline-flex;align-items:center;gap:4px;font-size:var(--fs-xs);color:var(--ink-2);white-space:nowrap}
.w-q__host{white-space:nowrap;font-size:var(--fs-xs);font-family:var(--mono);color:var(--ink-2)}
.w-q__why{font-size:var(--fs-xs);color:var(--ink-2);line-height:1rem}
.w-none{display:flex;align-items:center;gap:var(--s2);padding:var(--s3);border-radius:var(--r-md);background:var(--surface);color:var(--ink-2);font-size:var(--fs-sm)}

/* ---------------------------------------------------------------- grant detail */
.w-detail{display:flex;flex-direction:column;gap:var(--s3);padding:var(--s4);border-radius:var(--r-lg);background:var(--surface-secondary);min-width:0}
.w-d__head{display:flex;flex-direction:column;gap:var(--s2)}
.w-d__t{display:flex;align-items:center;gap:var(--s2)}
.w-d__cmd{font-size:var(--fs-md);line-height:1.5rem;font-weight:600;word-break:break-word}
.w-d__h{font-size:var(--fs-xs);font-weight:600;color:var(--ink-2);text-transform:none}
.w-dl{display:grid;grid-template-columns:116px minmax(0,1fr);gap:var(--s2) var(--s3);font-size:var(--fs-sm)}
.w-dl dt{color:var(--ink-2)}
.w-dl dd{min-width:0}
.w-d__host{font-family:var(--mono);font-weight:500}
.w-steps{display:flex;flex-direction:column;gap:var(--s2)}
.w-steps li{display:flex;align-items:center;gap:var(--s2);font-size:var(--fs-sm);color:var(--ink-2)}
.w-steps li b{color:var(--foreground);font-weight:600}
.w-steps__d{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:11px;border:1.5px dashed var(--muted);flex:none}
.w-steps .is-done .w-steps__d{border:0;background:var(--default);color:var(--default-foreground)}
.w-steps .is-now .w-steps__d{border:0;background:var(--accent);color:var(--accent-foreground)}
.w-use{display:flex;flex-direction:column;align-items:flex-start;gap:6px}
.w-use__bar{display:block;width:120px;height:8px;border-radius:4px;background:var(--default);overflow:hidden;flex:none}
.w-use__bar span{display:block;height:100%;background:var(--accent)}
.w-out{margin:0;padding:var(--s2) var(--s3);border-radius:var(--r-md);background:var(--surface);font-size:var(--fs-xs);line-height:1.25rem;overflow:auto;white-space:pre}
.w-d__res{font-size:var(--fs-sm)}
.w-d__acts{display:flex;flex-wrap:wrap;gap:var(--s2)}

/* the four-way split: each layer has a tone and a texture */
.w-L-g{fill:var(--accent);fill-opacity:.62}
.w-L-s{fill:var(--success);fill-opacity:.5}
.w-L-c{fill:var(--warning);fill-opacity:.5}
.w-L-o{fill:var(--muted);fill-opacity:.32}
.w-lay--tex{fill-opacity:1}
.w-tex{stroke:var(--foreground);stroke-opacity:.55;stroke-width:1.2}
.w-texdot{fill:var(--foreground);fill-opacity:.6}
.w-texnone{fill:none}
.w-total{fill:none;stroke:var(--foreground);stroke-width:1.5;stroke-linejoin:round}
.w-key--g{background:var(--accent);border-color:var(--accent)}
.w-key--s{background:var(--success);border-color:var(--success);background-image:repeating-linear-gradient(-45deg,var(--foreground) 0 1px,transparent 1px 4px)}
.w-key--c{background:var(--warning);border-color:var(--warning);background-image:radial-gradient(var(--foreground) 1px,transparent 1.4px);background-size:5px 5px}
.w-key--o{background:var(--muted);border-color:var(--muted)}
.w-split{align-items:center}
.w-cnt-run{fill:none;stroke:var(--accent);stroke-width:1.75}
.w-cnt-run-a{fill:var(--accent);fill-opacity:.25}
.w-cnt-wait{fill:none;stroke:var(--foreground);stroke-width:1.5;stroke-dasharray:4 3}
.w-cl{display:inline-flex;align-items:center;gap:6px;font-size:var(--fs-xs);color:var(--ink-2)}
.w-cl__k{width:18px;height:0;border-top:2.5px solid var(--accent)}
.w-cl__k--wait{border-top:2px dashed var(--foreground)}
.w-cl__k--max{border-top:1px dashed var(--foreground);opacity:.6}
.w-cnt{position:relative;margin-top:10px}
.w-cnt__l{display:flex;gap:var(--s3);flex-wrap:wrap;padding-left:38px}

.w-host__why{display:flex;align-items:center;gap:6px;font-size:var(--fs-xs);color:var(--ink-2)}
.w-legendrow--2{padding-top:0}
`;
