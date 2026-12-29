// What both directions share. Every colour is a token the app ships (HeroUI's, with globals.css's nudges) except the six
// board hues, which are the one addition. No blur, no gradient text, no shadow on anything that does not float.
export default String.raw`
[data-theme=light]{--lift-page:0%;--lift-picked:30%;--accent:oklch(53% .195 253.83);--muted:oklch(48% .014 286);--danger-ink:color-mix(in oklab,var(--danger) 55%,var(--foreground));--warn-ink:color-mix(in oklab,var(--warning) 40%,var(--foreground));
  --b-studio:oklch(38% .17 270);--b-support:oklch(52% .095 178);--b-research:oklch(41% .17 340);--b-personal:oklch(55% .2 302);--b-moss:oklch(55% .14 128);--b-forest:oklch(41% .11 148)}
[data-theme=dark]{--lift-page:30%;--lift-picked:0%;--accent:oklch(64% .195 253.83);--accent-foreground:var(--eclipse);--danger-ink:color-mix(in oklab,var(--danger) 70%,var(--foreground));--warn-ink:color-mix(in oklab,var(--warning) 80%,var(--foreground));
  --b-studio:oklch(43% .17 270);--b-support:oklch(52% .095 178);--b-research:oklch(42% .17 338);--b-personal:oklch(56% .2 302);--b-moss:oklch(55% .14 128);--b-forest:oklch(44% .12 150)}
:root{--ink:var(--foreground);--ink2:color-mix(in oklab,var(--foreground) 30%,var(--muted));--rule:color-mix(in oklab,var(--foreground) 8%,transparent);--rule2:color-mix(in oklab,var(--foreground) 14%,transparent);--wash:color-mix(in oklab,var(--foreground) 5%,transparent)}
.b-studio{--b:var(--b-studio)}.b-support{--b:var(--b-support)}.b-research{--b:var(--b-research)}.b-personal{--b:var(--b-personal)}
body{font:400 14px/1.45 Inter,system-ui,sans-serif;background:var(--background);color:var(--ink);overflow:hidden}
button{border:0;background:none;padding:0;text-align:left;cursor:pointer}small{font-size:12px}em,i{font-style:normal}.grow{flex:1}h1,h2,h3{font-weight:600}
:is(button,a,input,[tabindex]):focus-visible{outline:2px solid var(--accent);outline-offset:1px}
*{scrollbar-width:thin;scrollbar-color:var(--rule2) transparent}

/* shell */
.app{display:flex;height:100vh;padding:8px 8px 8px 0}
.rail{width:56px;flex:none;display:flex;flex-direction:column;align-items:center;gap:4px;padding-top:6px}
.rail__i{width:44px;height:42px;border-radius:12px;display:grid;place-items:center;color:var(--ink2)}.rail__i.is-on{background:var(--default);color:var(--ink)}
.side{width:280px;flex:none;margin-right:8px;background:var(--surface);border-radius:16px;box-shadow:var(--surface-shadow);display:flex;flex-direction:column;min-height:0;overflow:hidden}
.work{flex:1;min-width:0;display:flex;gap:8px}
.pane{flex:1;min-width:0;background:var(--surface);border-radius:16px;box-shadow:var(--surface-shadow);display:flex;flex-direction:column;overflow:hidden}
.pane__b{flex:1;min-height:0;position:relative;display:flex;flex-direction:column}
.tabs-strip{height:36px;flex:none;background:var(--surface-secondary);display:flex;align-items:center;gap:2px;padding:0 6px;position:relative}
.tab{height:28px;display:flex;align-items:center;gap:6px;padding:0 10px;border-radius:9px;font-size:12px;font-weight:500;color:var(--ink2);white-space:nowrap;position:relative}
.tab.is-on{background:var(--surface);color:var(--ink);box-shadow:var(--surface-shadow)}.tab__x{display:grid;color:var(--ink2)}
.tab.has-mark::before{content:"";position:absolute;left:-2px;top:2px;bottom:2px;width:2px;border-radius:1px;background:var(--accent)}

/* buttons: one height (32px), one radius, one filled button a screen */
.bt{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:32px;padding:0 12px;border-radius:16px;font-size:13px;font-weight:500;white-space:nowrap;color:var(--ink);flex:none}
.bt--soft{background:var(--wash)}.bt--main{background:var(--accent);color:var(--accent-foreground)}.bt--quiet{color:var(--ink2);padding:0 8px}.bt--ghost{color:var(--ink2)}.bt--danger{color:var(--danger-ink)}
.bt--icon{width:32px;padding:0}.bt--sm{height:28px;padding:0 10px;font-size:12px}.bt--sm.bt--icon{width:28px;padding:0}.bt--44{height:44px;border-radius:22px;padding:0 16px;font-size:14px}.bt--44.bt--icon{width:44px;padding:0}
.bt.is-open{background:var(--wash);color:var(--ink)}.bt.is-dragged{color:var(--ink2);background:none;outline:1.5px dashed var(--accent)}
.seg{display:flex;background:var(--wash);border-radius:16px;padding:2px}.seg button{height:28px;padding:0 12px;border-radius:14px;font-size:13px;font-weight:500;color:var(--ink2)}.seg .is-on{background:var(--segment);color:var(--segment-foreground);box-shadow:var(--surface-shadow)}

/* toolbar: one row, then the grid */
.bar{height:52px;flex:none;display:flex;align-items:center;gap:8px;padding:0 16px 0 20px}.bar h1{font-size:22px;line-height:28px;letter-spacing:-.015em;white-space:nowrap}.bar h1 span{font-weight:400;color:var(--ink2)}.bar__nav{display:flex;margin-left:8px}

/* grid */
.cal{flex:1;min-height:0;display:flex;flex-direction:column;position:relative}
.heads,.strip,.hours{display:grid}
.heads{flex:none;padding-right:8px}.hd{display:flex;align-items:baseline;gap:6px;padding:4px 8px 6px;min-width:0;white-space:nowrap}
.hd__wd{font-size:13px;color:var(--ink2)}.hd__n{font-size:18px;font-weight:600;line-height:24px;font-variant-numeric:tabular-nums}.hd__load{margin-left:auto;font-size:11px;color:var(--ink2);display:inline-flex;gap:3px;align-items:center;}.hd{container-type:inline-size}@container (max-width:118px){.hd__load.is-easy{display:none}}.hd__load.is-over{color:var(--warn-ink);font-weight:600}
.strips{flex:none;display:flex;flex-direction:column;gap:2px;padding:0 8px 2px 0;width:100%}.strip__l{font-size:11px;line-height:20px;letter-spacing:-.01em;color:var(--ink2);text-align:right;padding-right:4px;white-space:nowrap}.strip__c{display:flex;flex-direction:column;padding:0 3px 0 2px;min-width:0}
.due,.any{display:flex;align-items:center;gap:4px;height:20px;font-size:12px;padding:0 6px;min-width:0;width:100%;border-radius:5px}.due>span,.any>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}.due{font-weight:500}.due b{margin-left:auto;font-weight:600;font-size:11px;white-space:nowrap}
.due.is-late{background:color-mix(in oklab,var(--danger) 14%,var(--surface));color:var(--danger-ink)}
.any{color:var(--ink2);border:1px dashed color-mix(in oklab,var(--foreground) 30%,transparent)}
.due em{font-size:11px;font-weight:400;white-space:nowrap;flex:none;margin-left:2px;font-variant-numeric:tabular-nums}.strip__r{display:flex;align-items:center;min-width:0}.strip__r>:first-child{flex:1;width:auto}.more{flex:none;height:20px;padding-left:2px;font-size:11px;color:var(--ink2);white-space:nowrap;display:flex;align-items:center}
.scroll{overflow-anchor:none;flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;position:relative;border-top:1px solid var(--rule2);scrollbar-gutter:stable}.scroll::-webkit-scrollbar{width:8px}
.hours{position:relative;background-image:repeating-linear-gradient(to bottom,var(--rule) 0 1px,transparent 1px var(--pph));background-position:var(--gut) 0;background-repeat:no-repeat}
.gut{position:relative}.gut span{position:absolute;right:10px;transform:translateY(-50%);font-size:11px;line-height:14px;color:var(--ink2);font-variant-numeric:tabular-nums}
.col{position:relative;min-width:0;border-left:1px solid var(--rule)}
.shut{position:absolute;left:0;right:0;background:color-mix(in oklab,var(--foreground) 3%,transparent)}

.ev{position:absolute;display:flex;flex-direction:column;border-radius:6px;padding:3px 7px;overflow:hidden;min-width:0;font-size:12.5px;line-height:16px;z-index:1}
.ev.is-over{outline:2px solid var(--surface);z-index:2}
.ev__t{display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden;font-weight:600;overflow-wrap:break-word;flex:none}.ev__t .ic{margin:-2px 4px 0 0}
.ev__meta{font-size:11px;line-height:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums;flex:none}
.ev__at{font-weight:400;font-size:11px;margin-left:6px;font-variant-numeric:tabular-nums}
.ev.is-tiny{justify-content:center;padding-block:0}.ev.is-thin{font-size:11.5px;line-height:13px;border-radius:4px}.ev.is-tiny .ev__t{display:block;white-space:nowrap;text-overflow:ellipsis}
.ev__left{display:block;height:4px;border-radius:2px;background:color-mix(in oklab,currentColor 25%,transparent);margin:5px 0 3px;flex:none}.ev__left i{display:block;height:100%;border-radius:2px;background:currentColor}
.ev.is-half{font-size:12px;padding-inline:6px}
/* blocked time: hatched, and nothing else is. Its note is set on plain ground, so no stripe runs through a letter. */
.ev--block{border-radius:0;z-index:0;padding:5px 7px;background:repeating-linear-gradient(135deg,color-mix(in oklab,var(--foreground) 13%,var(--surface)) 0 1.5px,var(--surface) 1.5px 7px);display:block}
.ev__note{display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden;font-size:11px;line-height:14px;font-weight:500;color:var(--ink2);background:var(--surface);border-radius:3px;padding:0 4px;width:fit-content;max-width:100%}
.ev.is-picked{outline:2px solid var(--ink);outline-offset:1.5px;z-index:3}.ev--block.is-picked{outline-offset:-2px}
.now{position:absolute;left:0;right:4px;border-top:1.5px solid var(--ink);margin-top:-1px;z-index:0;pointer-events:none}.now::before{content:"";position:absolute;left:-4px;top:-5px;width:8px;height:8px;border-radius:50%;background:var(--ink);box-shadow:0 0 0 1.5px var(--surface)}
.gut .nowat{color:var(--background);background:var(--ink);border-radius:4px;padding:1px 5px;right:4px;font-weight:600}
.ghost{position:absolute;left:2px;right:3px;border-radius:6px;background:color-mix(in oklab,var(--accent) 16%,var(--surface));box-shadow:inset 0 0 0 1.5px var(--accent);padding:4px 7px;font-size:12px;font-weight:600;z-index:3}

/* sidebar */
.side__top{display:flex;align-items:center;gap:6px;padding:9px 12px 5px 16px}.side__top h2{font-size:16px;flex:1}
.side__day{display:flex;align-items:center;padding:4px 8px 2px 16px;font-size:13px}.side__day button:first-child{display:flex;align-items:center;gap:6px;height:28px}.side__day b{font-weight:600}.side .days{padding:0 8px 6px}.side .days button{height:40px;border-radius:10px}.side .days b{font-size:14px;line-height:18px}.side .days small{line-height:14px}
.mini__h{display:flex;align-items:center;padding-left:6px;font-size:13px}.mini__h b{font-weight:600}
.mini__g{display:grid;grid-template-columns:repeat(7,1fr);justify-items:center}.mini__wd{font-size:11px;color:var(--ink2);padding:4px 0}
.mini__g button{width:28px;height:26px;border-radius:8px;text-align:center;font-size:12px;font-variant-numeric:tabular-nums;position:relative}.mini__g .is-out{color:var(--ink2)}.mini__g .is-today{background:var(--ink);color:var(--background);font-weight:600}.mini__g .is-picked{background:var(--accent);color:var(--accent-foreground);font-weight:600}
.rows{flex:none;border-top:1px solid var(--rule2);padding:4px}.row{display:flex;align-items:center;gap:8px;height:32px;width:100%;padding:0 10px;border-radius:10px;font-size:13px;color:var(--ink2)}.row b{color:var(--ink);font-weight:600;font-variant-numeric:tabular-nums}.row.is-warn b{color:var(--warn-ink)}.row em{font-size:12px}

/* popovers */
.pop{position:absolute;z-index:20;background:var(--overlay);border-radius:16px;box-shadow:var(--overlay-shadow),0 0 0 1px var(--rule2);padding:6px}
.pop__h{font-size:12px;font-weight:500;color:var(--ink2);padding:6px 10px 4px;display:flex;align-items:center}
.mi{display:flex;gap:12px;align-items:center;width:100%;padding:7px 10px;border-radius:10px}.mi.is-hover{background:var(--wash)}.mi b{display:block;font-weight:500;font-size:14px;line-height:19px}.mi small{display:block;color:var(--ink2);line-height:16px}.mi .ic{color:var(--ink2)}.mi.is-late :is(b,small,.ic){color:var(--danger-ink)}
.form{width:340px;padding:14px 16px 16px;display:flex;flex-direction:column;gap:12px}.form__h{display:flex;align-items:center}.form__h h2{font-size:16px;flex:1}.form__2{display:grid;grid-template-columns:1fr 1fr;gap:10px}.form__f{display:flex;gap:8px;align-items:center}
.fl{display:flex;flex-direction:column;gap:4px;min-width:0}.fl__l{font-size:12px;font-weight:500;color:var(--ink2)}.fl small{color:var(--ink2)}
.in{display:flex;align-items:center;gap:8px;height:36px;width:100%;border:0;border-radius:12px;background:var(--default);padding:0 12px;font-size:14px;color:var(--ink);font-variant-numeric:tabular-nums}.in.is-open{box-shadow:0 0 0 2px var(--accent)}
.dp{padding:10px;width:252px}.dp .mini__h{justify-content:space-between;padding:0 0 2px}.dp .mini__g button{width:32px;height:32px}
.tl{width:150px}.tl button{display:flex;justify-content:space-between;align-items:center;width:100%;height:32px;padding:0 10px;border-radius:9px;font-size:13px;font-variant-numeric:tabular-nums}.tl small{color:var(--ink2)}.tl .is-picked{background:var(--accent);color:var(--accent-foreground)}.tl .is-picked small{color:inherit}
.moves{display:flex;flex-direction:column;gap:8px}.moves li{display:flex;gap:10px;font-size:13px;font-weight:500}.moves small{display:block;font-weight:400;color:var(--ink2)}
.dot{--lift:var(--lift-page);width:8px;height:8px;border-radius:50%;background:color-mix(in oklab,white var(--lift),var(--b,var(--ink2)));flex:none;display:inline-block}.moves .dot,.li .dot{margin-top:6px}
.sw{width:14px;height:14px;border-radius:4px;background:var(--b);flex:none;position:relative;overflow:hidden}.whose{display:flex;align-items:center;gap:8px;font-size:14px}.whose b:not(.sw){font-weight:600}.whose span{color:var(--ink2);font-size:13px}.key{display:grid;grid-template-columns:1fr 1fr;gap:8px 16px;width:100%;font-size:13px}.key li{display:flex;align-items:center;gap:8px}
.facts{display:grid;grid-template-columns:72px 1fr;font-size:12px;gap:4px;margin:0;padding-top:10px;border-top:1px solid var(--rule)}.facts dt{color:var(--ink2)}.facts dd{margin:0}
.dragged{position:fixed;left:470px;top:42px;z-index:40;height:28px;display:flex;align-items:center;gap:6px;padding:0 12px;border-radius:9px;background:var(--overlay);box-shadow:var(--overlay-shadow),0 0 0 1px var(--rule2);font-size:12px;font-weight:500}

/* lists beside the grid */
.with-lists{flex:1;min-height:0;display:flex}.with-lists__c{flex:1;min-width:0;display:flex;flex-direction:column}
.lists{width:288px;flex:none;border-left:1px solid var(--rule2);padding:16px;display:flex;flex-direction:column;gap:24px;overflow:auto}.lists section{display:flex;flex-direction:column;gap:8px;align-items:flex-start}.lists h2{font-size:14px;width:100%;display:flex;justify-content:space-between;align-items:baseline}.lists h2 em{font-size:12px;font-weight:400;color:var(--ink2)}
.li{display:flex;gap:8px;font-size:13px;font-weight:500;width:100%}.li small{display:block;color:var(--ink2);font-weight:400}.li--drag>.ic{margin-top:3px;color:var(--ink2)}
.none{display:flex;flex-direction:column;gap:10px;align-items:flex-start;border-radius:12px;padding:14px;width:100%;box-shadow:inset 0 0 0 1px var(--rule2)}.none p{font-size:13px;color:var(--ink2)}.none p b{display:block;color:var(--ink);font-weight:600}

/* month */
.month{flex:1;min-height:0;display:flex;flex-direction:column}.month__wd{display:grid;grid-template-columns:repeat(7,1fr);font-size:12px;color:var(--ink2);padding:0 0 6px}.month__wd span{padding-left:10px}
.month__g{flex:1;min-height:0;display:grid;grid-template-columns:repeat(7,minmax(0,1fr));grid-auto-rows:minmax(0,1fr);border-top:1px solid var(--rule2)}
.mc{display:flex;flex-direction:column;justify-content:flex-start;gap:2px;padding:6px 5px;border-right:1px solid var(--rule);border-bottom:1px solid var(--rule);min-width:0;overflow:hidden}.mc:nth-child(7n){border-right:0}
.mc__h{display:flex;align-items:center;gap:6px;padding:0 4px 2px;height:26px}.mc__h b{font-size:14px;font-weight:600;font-variant-numeric:tabular-nums}.mc__h em{margin-left:auto;font-size:11px;color:var(--ink2)}.mc.is-out .mc__h b{color:var(--ink2);font-weight:400}.mc.is-today .mc__h b{background:var(--ink);color:var(--background);border-radius:8px;padding:2px 7px;margin-left:-4px}
.ml{display:flex;align-items:center;gap:5px;height:20px;border-radius:5px;padding:0 6px;font-size:12px;min-width:0}.ml>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ml i{font-size:11px;font-variant-numeric:tabular-nums;flex:none}

/* planned */
.split{flex:1;min-height:0;display:flex}.boardy{flex:none;width:340px;border-right:1px solid var(--rule2)}.lane{padding:0 16px;display:flex;flex-direction:column;gap:8px}.lane h2{font-size:13px}.lane h2 em{font-weight:400;color:var(--ink2)}
.card{border-radius:12px;padding:12px;background:var(--surface);box-shadow:inset 0 0 0 1px var(--rule2);display:flex;flex-direction:column;gap:6px}.card p{font-weight:500}.card__id{font-size:12px;color:var(--ink2);display:flex;align-items:center;gap:6px}.card__p{font-size:12px;display:flex;gap:6px;align-items:center;color:var(--ink)}.card__p.is-none{color:var(--ink2)}
.todo{flex:1;min-width:0;display:flex}.todo__m{flex:1;padding:28px 32px;display:flex;flex-direction:column;gap:12px;max-width:640px}.todo__m h1{font-size:22px;line-height:28px;letter-spacing:-.015em}.todo__m h2{font-size:14px;margin-top:20px}.todo__m p{line-height:1.6;max-width:62ch}.todo__m .todo__id{font-size:12px;color:var(--ink2)}
.todo__r{width:312px;flex:none;margin-left:auto;padding:24px 20px;display:flex;flex-direction:column;gap:24px;border-left:1px solid var(--rule2)}.todo__r h2{font-size:13px;margin-bottom:8px}
.plan ol{display:flex;flex-direction:column;gap:2px}.plan li button{width:100%;display:flex;align-items:center;gap:8px;height:30px;padding:0 10px;border-radius:6px;font-size:13px;font-variant-numeric:tabular-nums}.plan li button span{width:84px}.plan li b{font-weight:600}.plan li em{margin-left:auto;font-size:12px;font-weight:600}.plan .is-done{color:var(--ink2)}.plan .is-done .ic{margin-left:auto}.plan p{font-size:13px;display:flex;gap:6px;align-items:center;color:var(--ink2)}.plan__f{display:flex;gap:4px;margin-top:10px}
.prop{display:flex;justify-content:space-between;height:30px;align-items:center;font-size:13px}.prop span{color:var(--ink2)}.prop b{font-weight:500}

/* chat stand-in */
.chat{flex:1;display:flex;flex-direction:column;max-width:760px;width:100%;margin:0 auto;padding:32px 24px 20px}.chat__m{flex:1;display:flex;flex-direction:column;gap:20px}.chat__u{align-self:flex-end;background:var(--default);padding:10px 16px;border-radius:18px;max-width:75%}.chat__a{display:flex;flex-direction:column;gap:10px;line-height:1.6}.chat__c{background:var(--surface-secondary);border-radius:20px;padding:14px 12px 10px 18px;color:var(--ink2)}.chat__c>div{display:flex;margin-top:14px}

/* phone */
.ph__lists{flex:none;display:flex;justify-content:space-between;border-top:1px solid var(--rule2);padding:0 6px}.ph__lists button{height:44px;padding:0 12px;font-size:13px;color:var(--ink2)}.ph__lists b{color:var(--ink);font-weight:600}.ph__lists .is-warn b{color:var(--warn-ink)}
.ph{height:100vh;display:flex;flex-direction:column;background:var(--surface)}.ph__b{flex:1;min-height:0;display:flex;flex-direction:column}
.ph__nav{height:68px;flex:none;display:grid;grid-template-columns:repeat(4,1fr);border-top:1px solid var(--rule2);padding-bottom:12px}.ph__nav a{display:grid;place-items:center;color:var(--ink2)}.ph__nav .is-on{color:var(--accent)}
.ph__top{display:flex;gap:8px;align-items:center;padding:8px 16px 6px}.ph__top div{flex:1;min-width:0}.ph__top h1{font-size:28px;line-height:32px;letter-spacing:-.02em}.ph__top p{font-size:14px;color:var(--ink2)}
.days{display:grid;grid-template-columns:repeat(7,1fr);gap:2px;padding:0 10px 6px}.days button{height:54px;border-radius:14px;display:flex;flex-direction:column;align-items:center;justify-content:center;position:relative}.days small{font-size:11px;color:var(--ink2)}.days b{font-size:17px;font-weight:600;line-height:22px}.days .is-closed b{font-weight:400;color:var(--ink2)}.mark{position:absolute;left:calc(100% + 2px);top:50%;width:9px;height:9px;margin-top:-5px;fill:var(--ink2)}.mark.is-late{fill:var(--danger)}:is(.is-on,.is-picked) .mark.is-due{fill:currentColor}:is(.days,.pm__g) b{position:relative}.days .is-today:not(.is-on){box-shadow:inset 0 0 0 1.5px color-mix(in oklab,var(--foreground) 34%,var(--surface))}.days .is-on{background:var(--ink);color:var(--background)}.days .is-on :is(small,b){color:inherit}
.is-mobile .strips{min-height:44px}.is-mobile .strip__l{line-height:22px}.is-mobile .strip__c{padding-right:6px}.is-mobile .strip :is(.due,.any){height:22px;font-size:14px;border-radius:6px}.is-mobile .strip :is(.due em,.more){font-size:12px}.is-mobile .more{height:22px}
.is-mobile .ev{font-size:14px;line-height:18px;border-radius:8px;padding:6px 10px}.is-mobile .ev.is-tiny{padding-block:0;overflow:visible}.is-mobile .ev.is-tiny::after{content:"";position:absolute;left:0;right:0;bottom:0;height:44px}.is-mobile .ev__meta{font-size:12px}.is-mobile .ev__note{font-size:12px}
.scrim{position:fixed;inset:0;background:var(--backdrop);z-index:30}.sheet{position:fixed;left:0;right:0;bottom:0;z-index:31;background:var(--overlay);border-radius:24px 24px 0 0;padding:8px 10px 28px}.sheet__g{display:block;width:36px;height:4px;border-radius:2px;background:var(--rule2);margin:2px auto 6px}.sheet .pop__h{font-size:14px;color:var(--ink);font-weight:600}.sheet .mi{min-height:56px}.sheet .mi b{font-size:16px;line-height:22px}
.pm{padding:0 10px}.pm__g{display:grid;grid-template-columns:repeat(7,1fr)}.pm__g button{height:52px;border-radius:12px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px}.pm__g b{font-weight:500;font-size:16px;line-height:20px;font-variant-numeric:tabular-nums}.pm__g .is-out b{color:var(--ink2);font-weight:400}.pm__g span{display:flex;gap:3px;height:6px}.pm__g .dot{width:6px;height:6px}.pm__g .is-today b{text-decoration:underline;text-decoration-thickness:2px;text-underline-offset:4px;font-weight:700}.pm__g .is-picked{background:var(--ink);color:var(--background)}.pm__g .is-picked .dot{--lift:var(--lift-picked)}.pm__g .is-picked .dot.is-ev{background:none;box-shadow:inset 0 0 0 1.5px currentColor}
.pl{flex:1;min-height:0;overflow:auto;border-top:1px solid var(--rule2);margin-top:8px;padding:14px 16px;display:flex;flex-direction:column;gap:2px}.pl h2{font-size:16px;margin-bottom:6px}.pl .due{height:32px;font-size:14px;padding:0 10px;border-radius:8px}.pl__r{display:flex;align-items:center;gap:10px;min-height:48px;font-size:15px;font-weight:500}.pl__r i{width:44px;font-size:13px;font-weight:400;color:var(--ink2);font-variant-numeric:tabular-nums}.pl__r small{display:block;font-weight:400;color:var(--ink2)}

/* where the popovers sit over a week at 1440: against the slot they came from (--slot), a direction's columns being its own */
.at-create{left:var(--slot);top:306px;width:296px}.at-open{left:var(--open);top:330px}.at-form{left:var(--slot);top:236px}.at-date{left:calc(var(--slot) + var(--date-x));top:calc(236px + 190px)}.at-block{left:var(--block);top:322px}.at-time{left:calc(var(--block) + 175px);top:592px}.at-status{right:262px;top:48px}
`;
