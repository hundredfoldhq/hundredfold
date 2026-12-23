export const css = String.raw`
.w-m{grid-template-rows:auto minmax(0,1fr) auto}
.w-mhead{padding-bottom:var(--s1)}
.w-mhead .tabs{align-self:flex-start}
.w-m__main{min-height:0;overflow:auto;padding:0 var(--s4) var(--s4);display:flex;flex-direction:column;gap:var(--s3)}
.w-sum--m{gap:var(--s1) var(--s4)}
.w-m__legend{padding:var(--s2) 0 var(--s4)}
.w-m__sheet{display:flex;flex-direction:column;gap:var(--s3)}
.w-m__back{margin-left:calc(var(--s2) * -1)}
.w-m .w-dl{grid-template-columns:100px minmax(0,1fr)}
.w-m .w-q__cmd{min-height:44px;display:flex;align-items:center}
.w-m .w-bar{min-height:22px}
.w-m .tabs__tab{min-height:44px}
.w-m .w-a{display:inline-flex;align-items:center;min-height:44px}
.w-q--run .w-q__n--run{border:0;background:var(--accent);color:var(--accent-foreground)}
`;
