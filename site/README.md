# site/ – the public landing page (kp-front.ch)

Static page, no framework – but **generated** since the second language arrived:

```
site/
  index.template.html   ← structure and markup (the text does NOT live here)
  content/config.json   ← which languages exist, and under which URL
  content/de.json       ← the German text – the foundation
  content/fr|it|rm|en.json ← the translations, layered over de.json
  landing.css           ← the shared design of KP Front and KP Rück (the pages carry it minified and inline)
  fonts/                ← Sora + Spline Sans Mono (variable, self-hosted, no CDN)
  shots/                ← screenshots from a real instance (generated): tablet/, phone/, dark/, lage.jpg
  capture.mjs           ← re-captures shots/ and the two install pictures in public/screenshots/
  build.mjs             ← builds the pages from template + texts
  llms.txt              ← product facts for language models – written by hand, not built
  favicon.svg           ← the tab icon, as a file a crawler can fetch
  apple-touch-icon.png  ← the same mark full-bleed at 180 px (iOS home screen, bookmarks)

  index.html            ← built, checked in, what gets served
  fr|it|rm|en/index.html ← ditto
  dist/…/index.html     ← everything embedded, not checked in
```

The phone apps have their own privacy page, `app-datenschutz/` (texts under `appPrivacy`, German and
English). Both stores link to it; change it together with `PRIVACY.md` › «The apps for Android and iPhone».

## Building

```bash
node site/build.mjs            # asks GitHub for the latest release, writes index.html, the fr/ it/ rm/ en/ pages and dist/
node site/build.mjs --offline  # the same from content/release.json, without asking GitHub
node site/build.mjs --check    # writes nothing, only reports drift (this is what CI does – offline)
```

**After publishing a release, rebuild and commit.** The footer line («Aktuelle Version v… · date ·
Release Notes») and the app's `softwareVersion`, `dateModified` and `releaseNotes` come from the
latest GitHub release, stored in `content/release.json`. If GitHub cannot be reached, the stored
release stays; without one, the line and the three properties are left out – never empty.
Each page's `WebPage.dateModified` is the day that language page last changed: a rebuild that
changes nothing keeps it.

⚠️ **`index.html` and the `fr/` `it/` `rm/` `en/` pages are outputs, not sources.** Whoever writes into them
loses it on the next build. They are checked in anyway: GitHub Pages serves `site/` as-is,
so the page in the repo **is** the page on the web. To keep the two from drifting apart,
CI (`node site/build.mjs --check`) verifies on every push that the built pages match the
state of template and texts.

## Languages

German is the foundation, every further language **overlays** it – the same mechanism as in
the app (`src/config/copy/`). A translation only writes what it translates; everything else
visibly falls back to German, carries `lang="de"` so a screen reader pronounces it as German, and
`build.mjs` reports after every run how many texts that is.

Five languages ship today: `de` (the base), `fr`, `it`, `rm` (Rumantsch Grischun) and `en`. Another language is **one
entry in `content/config.json` and one file in `content/`** – the template does not change.
The reverse holds too: **a language only ships once it is listed in `config.json`.** A
half-translated page is worse than none at all.

Decided deliberately, not accidental:

- **Language choices are text links**, without flags, cookies or redirects. Compact headers
  collect them with appearance in one menu; real links stay crawlable and keep the language in
  a shared URL.
- **No redirect based on `Accept-Language`.** A German-speaking firefighter whose browser
  setting sends them to `/fr/` is worse than a switcher they can see.
- **The screenshots stay German, on every language version.** They come from a real
  instance; staged images would be a claim. The other language pages say so in one line.
- **The app's languages are stated in exactly four places, apart from the website's:** the FAQ
  «In welchen Sprachen ist KP Front verfügbar?», the «Betrieb» chapter (`betrieb.p`),
  `product.inLanguage` (`config.json`, → `SoftwareApplication.inLanguage`) and `llms.txt`
  («Product facts»), which `build.mjs` does not touch. Whoever ships another app language updates
  all four, the FAQ and `betrieb.p` in all five texts. The website's languages go on `WebSite`/`WebPage`.
- **A translation that no fire-service person of that language has read says so at the top
  of the page** (`notice` in `fr.json`, `it.json` and `rm.json`). That line disappears once someone has
  proofread it – it is not decoration.
- **The build sets the French punctuation spaces.** Type a plain space before `: ; ? !` and
  inside `« »` in `fr.json`; `build.mjs` (`TYPOGRAPHY`) turns it into a narrow no-break space
  (U+202F) on the page, so the mark never starts a line. Structured data keeps the plain space.

## Theme assets and shared runtime

`theme.js` follows the device appearance until a visitor makes an explicit choice.
Desktop uses a header button; compact headers group language and appearance in one native
menu, closed by Escape or a tap outside. Language choices remain real links. The theme
choice is a local preference (`kp-landing-theme`), shared across language pages on the same
origin. `theme.js`, `build.mjs` and `landing.css` are byte-identical in both repositories:
they are the `landing-runtime` item in [`shared/MANIFEST.json`](../shared/MANIFEST.json), and CI
fails when the two copies differ. Change them as [`shared/README.md`](../shared/README.md) says.
The builder embeds `theme.js` in the page head, including the single-file hand-out. After a
change to the shared runtime, run `node site/build.mjs` in **both** repositories and commit any
pages it changes – `node site/build.mjs --check` in CI flags stale ones.
KP Front lists it as a Knip entry because the builder reads it as text rather than importing it.

The «Lernen» clip strip is KP Front's own: its styles are a `<style>` block in
`index.template.html`, not in `landing.css`, which stays identical with KP Rück. Move them into
`landing.css` (in both repositories) once KP Rück gets a strip too.

The lightbox works in both pages too: a picture inside a `.shot-zoom` button opens enlarged,
and the styles are in `landing.css`. Its script is the section from `// Lightbox` to the end of
the last script block in `index.template.html`. That section is identical in both repositories,
but the manifest does not check it (the rest of the template differs), so change it in both by
hand. It reads the caption from the
figure (`.cap-t`, `.cap-s`) or, without one, from the heading of the picture's section. The
texts are `lightbox.*` in `content/*.json`.

Capture both real app palettes: `shots/<device>/<name>.webp` is light, and
`shots/dark/<device>/<name>.webp` is its night counterpart, with matching names and dimensions.
The link-preview JPEG and README PNGs remain light. Do not simulate night mode by filtering a
day screenshot.

The offline builder preserves and embeds both picture sources; changing the theme must
never make the hand-out request an image from a server.

## Updating screenshots

```bash
node site/capture.mjs                        # against https://demo.kp-front.ch
node site/capture.mjs --base http://localhost:5188
node site/capture.mjs --only feuer,trupps    # only individual images
node site/capture.mjs --theme dark --site-only # night device pictures only
node site/capture.mjs --scale 2 --docs-only  # refresh the README images at 2x
node site/capture.mjs --variants             # only the smaller copies, from the pictures in shots/
node site/build.mjs                          # then rebuild
```

`capture.mjs` drives a running instance with Playwright (from `node_modules`, no extra
dependency), selects day and night mode via the prefs cookie, skips the demo welcome dialog and
hides the DEMO banner and the alarm strips. Two passes:

| Pass | Output | what for |
| --- | --- | --- |
| devices | `shots/tablet/<name>.webp` (1600 × 1090), `shots/phone/<name>.webp` (780 × 1592), each with its `dark/` twin, plus smaller copies in `<device>/<width>/` | the hero and the chapters |
| desktop | `shots/lage.jpg` (1500 × 937) | **only** the link preview (`og:image`): WhatsApp, Facebook and co. don't show WebP |
| desktop | `docs/screenshots/*.png` | the README (see below) |

The device pictures are the app at a real screen size – iPad 1180 × 820 at 2x, iPhone 390 × 844
at 3x – with the safe-area insets emulated, so the app sits where it sits on the device. The
picture keeps only part of that gap (8 pt at the iPad's top, 19/14 pt on the phone); the crop
happens in the file, never in CSS. ⚠️ Playwright's `devices['iPhone 14']` is the Safari
viewport (390 × 664), not the screen – don't use it for these.

New pictures go in as an entry in `deviceShots` in the script **and** under `hero.img` or a
chapter's `img` in `content/de.json` – the filenames are the contract between the two. The
filename lives only in `de.json`; the translations inherit it and only provide the `alt` text.
A chapter with `img.tablet` shows the iPad picture on wide screens and its phone picture on
narrow ones; without one it shows the phone everywhere.

**Every device picture comes in several widths.** The page offers them in `srcset` with a
`sizes` that matches the picture's CSS width, so a phone loads a copy near its own size instead of
the 1600 px file. The widths are `DEVICES.*.widths` in `capture.mjs` and are written out in
`index.template.html`: change both, then run `--variants`. `src/lib/landingImages.test.ts` fails
when a page names a file that does not exist.

**The format is WebP**, encoded in the Chromium that Playwright brings along anyway (no second
dependency, no `cwebp` on the machine).

### Loops

A few device pictures move: the hero's iPad and the Lagebild, Plan, Trupps and Verlauf chapters
play a short muted loop over their still while they are on screen (script «Loops» in
`index.template.html`, its `LOOPS` list names them). The still stays underneath – for crawlers,
the lightbox, reduced motion, Data Saver, a refused autoplay and the single-file hand-out.

```bash
node site/capture.mjs --loops --theme light   # right after a «Demo reset» (gh workflow run "Demo reset")
node site/capture.mjs --loops --theme dark    # after the next reset
```

The Trupps take waits until a clock runs overdue (~10 min), so a run takes about a quarter of an
hour. Each loop is recorded from Chromium's screencast on the still's device and crop – in CSS
pixels, scaled up to the still's size, so a little softer than the still – and is named after it: `loops/tablet/karte.mp4` moves `shots/tablet/karte.webp`, night twin under
`loops/dark/`. The scenes (`loopScenes` in `capture.mjs`) draw, place and type on the demo, so
reset it before each theme and once at the end. The encoding needs **ffmpeg** – on `PATH`, or
`FFMPEG=/path/to/ffmpeg`. A new loop is a scene in `loopScenes` plus its name in `LOOPS`.

Two things about the demo: it is shared with visitors, and it sleeps when nobody uses it and
starts fresh on every wake (otherwise it resets at 00:00 and 12:00 Europe/Zurich). So for clean
images, capture right after a wake – the seeded Trupps run overdue within ~10 minutes – or use
`--base` against a local instance. A sleeping demo needs 10–30 s for its first answer.

A local demo instance (the Musterdorf dataset with `demoMode`, seeded by `app.demo_reset`)
lets the capture in without `--pin`. ⚠️ It needs a `CARTO_API_KEY` that CARTO accepts for
`localhost`: without one the base map is tiled with «API KEY REQUIRED», which spoils every
map picture.

## The demo wake page (`demo/`)

The public demo sleeps when nobody uses it (Railway «Serverless»), so every «Demo» link on the
site – landing, 404, FAQ, the structured data's `product.demo` – goes to `demo/` (`fr/demo/`, …)
instead of the app. That page asks the demo `GET <product.demoApp>api/demo/wake` every 1.5 s,
shows the start for the 10–30 s a wake takes, and opens the demo (`location.replace`) once it
answers ready. An awake demo answers within 0.7 s and the page forwards before it shows
anything. After 90 s it gives up with «Nochmals versuchen» and a direct link; without
JavaScript it is a plain link.

It is a **side page**: `demo.template.html` + the `wake` texts in `content/*.json`, built by
`build.mjs` per language, `noindex` and not in the sitemap. Its look is the `.wake` block in
`landing.css`. The backend half – the readiness route, why a poll does not keep the demo awake,
the reset on every wake – is `backend/app/demo_sleep.py` and `backend/app/api/demo.py`.

## Contact

Three channels, all without a backend of our own: two pre-filled GitHub issue templates
(`.github/ISSUE_TEMPLATE/bug_report.yml` and `feature_request.md`) and a form that posts to
an external form service. Without JavaScript the form remains an ordinary POST.

Whoever renames the templates must update the `?template=…` links in `index.template.html`
along with them.

## Design

The look («Schweizer Plakat × Tageslicht») lives entirely in `landing.css`, and **this file
is identical in kp-front and kp-rueck** (`landing-runtime` in
[`shared/MANIFEST.json`](../shared/MANIFEST.json)). Whoever changes the design copies it over to
the other repo on a branch of the same name – otherwise the shared-files check fails. Only
template and texts differ: content, images and the mutual cross-linking (`kp-front.ch` ⇄
`kp-rueck.ch`, each language page to the same language on the other site – `sister` in
`content/config.json`).

## Hosting

`site/` can be deployed as-is (static files, no server logic). `dist/index.html` and
`dist/fr/index.html` are the same pages as one single file each, with fonts and images
embedded – for passing around or for a host that only accepts one file.

### README images

Shots with `docs:` additionally write the same page state as PNG to `docs/screenshots/` –
which is why the README images used to be half a year older than the landing page. Both
outputs come from one capture but don't want the same resolution: the link preview is 1x,
the README images are viewed enlarged on GitHub.

```bash
node site/capture.mjs                    # device pictures + link preview + README PNGs
node site/capture.mjs --scale 2 --docs-only --only lage,gebaeude,atemschutz,mittel
```

`--docs-only` leaves the landing-page images untouched. The README images are currently 3000 px wide.
