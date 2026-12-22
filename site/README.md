# Project site

The Hundredfold landing page and user docs, built with [VitePress](https://vitepress.dev).
Nothing under `docs/` is copied: `.vitepress/config.mts` reads `docs/*.md`
from where they are and maps them to site URLs.

```sh
pnpm site:dev       # live preview
pnpm site:build     # production build into site/.vitepress/dist; fails on dead links
pnpm site:preview   # serve the build
```

- **Landing page:** one tall painting of a city, cut into floors, with a feature on each floor.
  - The words, links and positions are in `.vitepress/theme/city.ts`. Positions are pixels on a 1440-wide page and match the
    gaps in the painting, so a repainted floor needs its numbers checked. `CityPage.vue` puts the floors in order.
  - The paintings are in `site/art`, made with an image model: two widths of each floor for 1100px and up, and a `-phone`
    crop for anything narrower.
  - Each `loop-*.webm` is a panel of that painting, laid exactly over it, so its box in `loops` has to match the panel it
    was made from. The rooms never move. The agents are jointed cut-outs that act in them, and the leaves turn on their own
    stems. Each still shows its loop's first frame. A panel's outer edge never moves, which keeps the join out of sight.
  - A loop is fetched as it comes near and plays only on screen. The pause button stops them all, the parcels in the tubes and the clip.
    With the reduced-motion setting the page shows the stills until the reader presses play.
  - The pictures in the windows are real screenshots, from `assets/screenshots`.
- **Navigation:** the `sidebar` in `.vitepress/config.mts`. A new page in `docs/` is published
  automatically, but only appears in the sidebar once you add it there.
- **Kept off the site:** `docs/internals` (contributor notes), `plans`, `qa`, `superpowers`, `design`, `adr` and a few working notes,
  listed in `EXCLUDED_DOC_*` in the config. Links to them from published pages point at GitHub.
- **Look:** `.vitepress/theme/style.css` gives the docs the landing page's colours. Headings are Gabarito, in `site/fonts`;
  code is Geist Mono, from `packages/web/src/fonts`.
- **Base path:** `/hundredfold/` for `hundredfoldhq.github.io/hundredfold/`. Build with
  `SITE_BASE=/` for a custom domain.
- **Deploy:** `.github/workflows/pages.yml`.
