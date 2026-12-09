# Fracify

Fills in the FRAC club's Affinity Designer templates in the browser — type the
texts, drop in the photos, export a full-resolution PNG — so that posting to
Instagram no longer means opening Affinity.

![The paired editor: one form on the left, the post and the story previewed side by side](docs/screenshot.jpg)

Everything runs client side. There is no build step, no bundler and no
dependency that is not committed to this repo: `index.html`, `app.js`,
`styles.css`, the fonts and the templates are served exactly as they are.
Nothing you type or upload leaves the browser. The one request the editor makes
beyond its own files is a read of the meeting questions, and only when the
organiser asks for it (see [Meeting questions](#meeting-questions)).

The interface is in French, because the club is. Everything a person reads on
the page — labels, hints, warnings, buttons, the placeholders each field opens
on — is French; the code, its comments, this README and the diagnostics that go
to the browser console stay in English.

## The templates

Eleven templates ship with it, all exported from Affinity Designer. They are the
source of truth — the app only substitutes text and swaps image data, it never
redraws artwork. The picker groups them the way the manifest says.

| Group | Template | Size | What changes |
| --- | --- | --- | --- |
| Instagram | Post + story | 1080 × 1080 and 1080 × 1920 | two photos, place, time, theme, day, month |
| Announcement | Announcement | 1080 × 1920 | photo, a two-line message |
| Presentation | Cover | 1080 × 1080 | four separate lines |
| Presentation | Discussion 1 / 2 | 1080 × 1080 | title and three question blocks |
| Presentation | Speed dating 1 / 2 | 1080 × 1080 | title and three question blocks |
| Presentation | Vocabulary | 1080 × 1080 | title and ten French/Czech pairs |
| Presentation | Grand débat | 1080 × 1080 | banner, two-line title, the debate question |

Every field opens on a French placeholder rather than on the last real post,
so nothing has to be cleared before it can be filled in. Inside a group, a
**Suivant** button in the top bar walks to the following template, which is how
you get through the seven presentation slides without going back to the picker
between each one.

The post and the story always carry the same words, so they are one entry:
filling them in twice was only ever a way to get them out of step. A `pair` in
the manifest opens several templates in one editor, where every field drives the
slot of the same name in each of them, each preview updates as you type, and
either one can be exported on its own or both at once. The photo is uploaded
once and framed per template: a **Post · 1:1 / Story · 9:16** switch above the
sliders says which one X, Y and zoom are setting, because the part of a picture
worth showing in a square is rarely the part that works in a nine-by-sixteen.

The presentation templates share a fixed background, which is not offered for
replacement. Groups, their order and the order of the templates inside them all
come from `templates/manifest.json`; a template that names no group lands in an
"Other" section rather than disappearing.

## Running it

Any static file server will do, and so will GitHub Pages — this repo deploys
itself there from `.github/workflows/pages.yml` on every push to `main`.
The deploy replaces the `?v=dev` on every script and stylesheet link with the
commit, so a browser cannot keep running an old `app.js` against a new
manifest.

Locally:

```sh
python3 -m http.server 8000        # then open http://localhost:8000/
```

A server is needed because browsers refuse to read the `templates/` folder over
`file://`; opening `index.html` straight off the disk shows an explanation
rather than failing silently.

In a container:

```sh
docker compose up -d --build       # then open http://<host>:8105/
```

The container is a static file server with a health endpoint at `/api/health`
and nothing else. It writes nothing to disk and keeps no state, so it can be
thrown away and rebuilt at any time.

| Variable | Default | Meaning |
| --- | --- | --- |
| `FRACIFY_PORT` | `8105` | host port the container is published on |
| `FRACIFY_UID` | `1000` | user id the container runs as |
| `FRACIFY_GID` | `1000` | group id the container runs as |

Every variable has a default in `compose.yml`, so the service starts without a
`.env` file. Copy `.env.example` to `.env` if you need to override one.

## What it has to work around

Affinity's SVG export is not built for substitution, and a number of things
bite:

**Templates have no line wrapping.** Every visual line is its own `<text>` with
an absolute `x` and `y`; a longer sentence would simply run out of the box it
sits in. So a slot's lines are regenerated: the text is wrapped to the width the
slot allows, measured with `getComputedTextLength()` on a live element, and if
it still does not fit in the number of lines the design has room for, the font
size drops in 2 px steps until it does. Line spacing comes from the gap between
the original elements, not from a guess. When a field has been shrunk the form
says so, because the result is smaller than the design intends.

**Affinity bakes kerning into tspans.** A heading comes out as
`SB Co<tspan x="-127.342px -63.905px">wo</tspan>rk 1. patr<tspan x="302.516px">o</tspan>`,
where those `x` lists pin individual glyphs. Replacing just the string scatters
the letters, so an edited line is rebuilt from scratch — same `style`, same
start point, same parent transform, no tspans.

**Fonts have to travel inside the SVG.** An SVG loaded into an `<img>` to be
drawn on a canvas is an isolated document: the page's `@font-face` rules never
reach it, and Metropolis would quietly become whatever the system offers. Before
rasterising, the faces are inlined into `<defs>` as `data:font/woff2;base64`.
See [fonts/README.md](fonts/README.md) for what is shipped and why Arial and
French Script MT are not. The "Frac" wordmark is stored as curves instead of
text, so it needs no font at all:

```sh
python3 tools/outline-logo.py --font /path/to/FRSCRIPT.TTF templates/post.svg
```

That is the same thing Affinity's "convert to curves" does on export. It only
touches the text elements set in that font, leaves the rest of the file byte for
byte alone, and never puts the font in the repo.

**A rectangle has nowhere to put a photo.** The post is built from a photo
across the whole canvas and a straight-edged cutout of a second one over it.
Exported cleanly those arrive as two plain `<rect>`s — and both covering
everything, because the cut that makes the upper one a cutout does not survive
either. `tools/photo-slots.py` turns each rectangle into an `<image>` of the
same geometry holding a swatch of its colour, so there is something whose data
can be replaced, and rewrites the upper one's clip from a full-canvas rectangle
to the straight cut. (`tools/split-photo-layer.py` does the same job for an
export where the two layers were rasterised into a single bitmap: it fits the
edge between the two flat regions and splits the element in two.)

**A photo slot has to be the frame, not the file.** An upload is cropped to the
width and height of the `<image>` it is written into, so those have to be the
box the photo fills on the artboard. Affinity sometimes exports a placed
photograph the other way round — the bitmap parked in `<defs>` at its own pixel
size, drawn through a scaled `<use>` — which looks identical on screen but
leaves the app cutting a crop to the shape of the source file and dropping it
into a frame that shows no more than a window of it. The two announcement
templates arrived that way, and it is what made their framing sliders pan and
zoom mostly off-screen while the post and the story behaved. The `<image>`
placed itself, at `0,0` over the artboard and with
`preserveAspectRatio="xMidYMid slice"`, is what the app reads;
`tools/check-manifest.py` now fails a photo slot left in `<defs>`.

**SVG cannot fill one shape with three colours.** The plate behind the
wordmark is the French flag, so a clean export writes the whole thing as
`fill:white` and the flag is gone. `tools/fill-shape.py` keeps the path exactly
as it is and uses it as a clip, drawing `templates/logo-plate.png` through it
across the shape's own bounding box, so the corners and the transforms are
untouched.

**Affinity bakes kerning against its own cut of Metropolis.** Every heading
comes out with tspans pinning individual glyphs to absolute positions worked out
against the exact font file the designer has installed. Any other build lays the
run out a hair narrower, the pinned glyph stays where it was told, and a gap
opens mid-word — "patr o" instead of "patro". The app rebuilds a line without
tspans as soon as it is edited; `tools/strip-kerning.py` does the same to the
template so the placeholder is right before anyone touches it.

**Affinity flattens a translucent layer on export.** The blue panel on the post
and the story is drawn over the photos at 80 % opacity. The SVG export
rasterises it and bakes whatever happened to be behind it into the bitmap, so
the panel arrives fully opaque with a ghost of the stock photo frozen inside —
change the photo and the panel keeps showing the old one.
`tools/unflatten-panel.py` measures what the layer was, by rendering the
template once without it and fitting `baked = opacity × colour + (1 − opacity) ×
behind` over the panel's pixels, then writes the layer back as its own colour at
its own opacity. It refuses to touch a panel that does not turn out to be one
flat colour.

**Affinity draws a shape's stroke into the bitmap it rasterises.** The same blue
panel is a rounded rectangle with a one-pixel white stroke, and the stroke ends
up inside the PNG, where no amount of editing the SVG reaches it — the panel
carries a thin white rim that belongs to no layer anyone can turn off.
`tools/strip-outline.py` works on the pixels instead: a bitmap whose opaque area
is one flat colour is a plate, and any lighter pixel sitting on its edge is the
stroke. Those pixels keep their alpha, so the shape and its anti-aliasing are
exactly as they were, and take the plate's own colour. The same stroke also
leaves white *behind* the transparent pixels around the shape, where it faded
out: invisible until something resamples the bitmap — which is any preview drawn
smaller than the artwork — and then it mixes back into the visible edge as a
fringe. So every pixel the shape does not fully cover is repainted the plate's
colour as well, alpha untouched. Only the rim is looked at, never the middle,
and a plate has to fill its bitmap to count as one, which is what keeps the tool
off the sponsor logos — those are white on blue too, but their white is inside
the shape, and they float in empty space rather than filling it.

**The root has no pixel size.** The templates say `width="100%" height="100%"`,
which Safari renders blank or badly scaled once the file is in an `<img>`. The
root is pinned to the `viewBox` size before anything is drawn.

A text field you have not touched keeps its original nodes untouched, so an
export made without editing anything is identical to the template, down to the
pixel. `tools/fidelity-test.py` is what proves it.

## Re-exporting a template from Affinity

The worst of the problems above are export settings, not design problems. When
the artwork changes, export it like this and none of them happen:

- **Rasterise: Nothing.** The default, "Unsupported properties", is what
  flattens the panel and merges the photo layers — Affinity decides what it
  cannot express and bakes whatever sits behind it into the bitmap along the
  way. "Everything" turns the whole artboard into one image and leaves nothing
  to fill in at all.
- **Leave "Convert text to curves" off**, or every field disappears. The one
  exception is the "Frac" wordmark: convert that layer to curves *in the
  document* instead, so it needs no font and everything else stays editable.
- **Keep the two photos as two layers.** If they are already merged in the
  document, no export setting will separate them again.

Then check what actually came out:

```sh
python3 tools/check-manifest.py --list post
```

Two 1080 × 1080 images for the photos rather than one, no `<image>` for the
panel, five `<text>` elements, and nothing left in FrenchScriptMT. If any of
that is off, the three tools in `tools/` put it right — `split-photo-layer.py`,
`unflatten-panel.py` and `outline-logo.py`, in that order — but each one is
measurement standing in for information the export threw away, so a clean export
is always better.

## Adding a template

Drop the SVG into `templates/` and give the app a way to find the editable
parts. Either is enough:

1. **Name the layers in Affinity.** A layer called `slot:theme` becomes a field
   named "Theme"; an image layer called `slot:photo-main` becomes a photo slot.
   Options can be appended: `slot:theme|lines=2|width=700|align=center|label=Topic`.
   Anything left out is worked out from the template itself — how wide the
   longest existing line is, and whether Affinity centred the block.
2. **Map it in `templates/manifest.json`.** For files already exported without
   slot names, a slot lists the indices of the `<text>` elements it owns, in
   document order, or the `id` of the `<image>` whose data gets replaced. A
   `placeholder` is what the field opens on; `maxLines` is how many lines the
   design has room for before the text has to start shrinking. Leaving a text
   out of every slot keeps it in the artwork and out of the form, which is what
   fixed labels want.

   Where the block sits is normally read off the template, but two keys
   override that when the template cannot be trusted. `centre` pins a centred
   slot's middle to an x in the artboard's own coordinates — 540 on a 1080 wide
   template — for a block Affinity left off-centre, or one that has to line up
   across a pair. `vcentre` keeps a block on the vertical middle the design gave
   it, so a one-line message in a banner drawn for two does not sit high in the
   space. Both work as `slot:message|centre=540|vcentre` in a layer name too.

   For text inside a box, `middle` is the better tool: the y of the box's
   middle on the artboard. The block is centred on it by the top of its
   capitals and its last baseline, which is what the eye reads as the text, so
   one line or three sit in the middle alike — and it does not depend on how
   well the designer centred the sample text. `left` does for a left-aligned
   block what `centre` does for a centred one, pinning where its lines start.
   The question boxes on the presentation slides use both: Affinity had them
   starting anywhere between 216 and 225 px and centred only for the sample
   question's own number of lines.

Either way, add the file to the `templates` array in the manifest so it turns up
in the picker. A template with neither slot names nor a mapping is shown as
unsupported, with the reason, rather than failing quietly.

```sh
python3 tools/check-manifest.py                # validate every mapping
python3 tools/check-manifest.py --list mots    # list a file's texts and images
python3 tools/make-thumbs.py                   # redraw the picker thumbnails
```

## Tests

```sh
pip install pillow
python3 tools/fidelity-test.py                 # all eleven templates
python3 tools/fidelity-test.py post --stress   # plus a long-text pass
node tools/test-apps-script.js                 # the questions backend
```

For each template, headless Chrome renders the untouched file and the same file
run through the whole pipeline, then the two PNGs are compared. Any difference
at all is a failure. `--stress` additionally renders every text slot filled with
a sentence far too long for it, which is the quickest way to see wrapping,
shrinking and overflow behave.

## Photos

A photo is cropped to fill its slot, never letterboxed, and resized to the
slot's own dimensions before being embedded — a 12 Mpx phone photo would
otherwise add a third again as much base64 to the file. Four sliders decide what
you actually see:

| Slider | Range | What it does |
| --- | --- | --- |
| X | −100…100 % | slides the photo left or right within its overhang |
| Y | −100…100 % | the same vertically, which portraits usually need |
| Zoom | −100…150 % | 0 is the plain fill; up pushes in past it, down pulls back to the whole photo |
| Blur | 0…40 px | softens the photo behind the panel so the text on top stays readable |

X, Y and zoom are kept per template; blur is shared by the whole pair.

A crop that fills its slot has slack in one direction only: whichever side the
photograph is long on hangs over the slot, and the other one meets it exactly.
X and Y only ever move the photo within that overhang, and only zoom changes
its size. An axis with no overhang has nothing to slide, so its slider is
switched off and reads *zoomez pour déplacer* until the zoom gives it some.
(They used to scale the crop up to make room instead, which made the photograph
grow and shrink under a slider that says it moves it.)

Zoom below 0 goes the other way and pulls the photo back off the edges of its
slot, down to the whole photograph in view at −100. It stops there because past
that point there is nothing further to reveal, only more margin; a photograph
already shaped like its slot has nothing to give, so the far end of the slider
is never less than half the fill either. What is left around a pulled-back photo
is filled with white — the crop is encoded as a JPEG, which has no transparency,
so the alternative would be black — and the photo sits centred in it, since only
an overhang is something the X and Y sliders can slide.

A photo is kept between visits in the browser's IndexedDB, at the size it is
cropped from, so an export made after a reload is as sharp as one made right
after the upload. The texts and the framing stay in `localStorage`.

Blur is drawn into the bitmap rather than layered over it, and the crop is
rendered with a margin of three times the radius that is thrown away afterwards,
so the faded edge a blur leaves behind never reaches the canvas. Where the
browser has no canvas `filter` — Safari before 17 — it falls back to a
downscale-and-upscale that looks the same behind a panel.

## Meeting questions

`questions.html` is a separate page, with its own link to hand out, where members
send questions for the club's meetings. Every meeting is a tile: the one open
for questions is shown in full at the top, with the form and what has already
been sent, and every other one is a tile below — its date, its title, how many
questions of each type it collected — that opens on its questions at
`questions.html#s/2026-12-09`. The type of a question is marked with the slide
dots: blue for speed dating, white for a theme, red for a debate.

The form asks for a name once, then has a box for each type; **+ une autre
question** under a type adds another box, so one person can send two speed
dating questions, three themes and a debate in one go. Empty boxes are ignored.
The script writes the whole batch or none of it, and takes at most 20 at a
time. A script deployed before batches answers a list with `invalid_type`;
the page then sends the questions one by one, so either can be deployed first.

It is the one part of the project that talks to a server: `questions.js` reads
and writes a Google Sheet through the Apps Script web app in
[apps-script/Code.gs](apps-script/Code.gs). The web app's URL is in
[config.js](config.js), which both pages load.

The editor only reads from it. On every slide the manifest's `questionImport`
names, an **Importer les questions de la séance…** button lists a meeting's
questions by type, with as many ticked as the slides have room for: speed dating
fills *Speed dating 1* and *2*, *Thème* fills *Discussion 1* and *2*, a debate
proposal becomes the *Grand débat* question between guillemets, and the cover
takes the meeting's topic and date. A type with something ticked takes over all
its slots — the rest are emptied, rather than keeping last week's questions — and
a type with nothing ticked is left alone. Each slide is still worth a look with
**Suivant** before exporting, because a long question shrinks to fit.

The spreadsheet has three sheets, none of which has to be edited by hand once
the password is in:

| Sheet | Columns | What it is |
| --- | --- | --- |
| `Setkani` | id, název, uzávěrka, stav | one row per meeting, one tile on the page |
| `Otazky` | timestamp, setkání, jméno, typ, otázka | one row per question |
| `Config` | key, value | only `heslo`, the organiser's password, is still read |

A meeting's id is its date, `2026-12-09`. Its deadline is optional; a date with
no time means the end of that day, and a time written out — `00:00` included —
is taken as written. Its state is `otevřeno` or `zavřeno`; a meeting takes
questions while it is open and its deadline has not passed. Several can be open
at once, and each gets its own form.

`Setkani` is created by the script the first time it runs, from what the sheet
held before there were tiles: the meeting `Config` described — its `tema`
becomes the tile's title — and a closed, untitled tile for every other meeting
`Otazky` mentions. Nothing in `Config` or `Otazky` is changed by that.

The organiser opens `questions.html#admin` and logs in with `heslo`; no
endpoint ever returns it, and with no such row the panel stays off. Logged in,
the page itself becomes the panel: a **Nouvelle séance** tile, **Modifier** on
every meeting — date, title, deadline, open or closed — and **Supprimer** on
every question. Changing a meeting's date carries its questions along. Only a
meeting with no questions can be deleted; one that is over is simply closed.
The backend checks the password on every action. The browser keeps it in
`localStorage` until **Se déconnecter**, so log out on a shared computer.

A few things the code does that are easy to undo by accident:

- **POST is sent as `text/plain`.** With `application/json` the browser sends a
  CORS preflight, which a web app cannot answer.
- **Every written value starts with an apostrophe.** Otherwise Sheets runs a
  question starting with `=` as a formula and turns `1/2` into a date.
- **Date cells are normalised on read.** Sheets converts a typed `2026-11-20`
  into a date, which would stop `Setkani` and `Otazky` matching.
- **The page reads either answer.** The script still sends the single current
  meeting and the archive the page used before tiles, and the page understands
  that older answer too, so neither has to be deployed first.
- **The name lives outside the `fracify.v1.` storage prefix,** which belongs to
  the editor's drafts.
- **Every write holds the script lock.** A delete checks a row and then removes
  it by number; a question appended in between would shift the rows under it.

The sheet's contents, names included, are readable by anyone with the web app
URL. Export is the **Copier en texte** button, which puts one meeting's questions
on the clipboard as `typ | jméno | otázka`.

After changing `Code.gs`, publish it through *Deploy → Manage deployments → Edit
→ Version: New version*, which keeps the URL. A new deployment gets a new URL.
`node tools/test-apps-script.js` runs it against an in-memory sheet first, and
the Pages workflow runs the same test on every push.

## Known quirk

The placeholder text in the presentation templates can show a small gap where
Affinity pinned a single glyph with a `tspan` — "patr o" instead of "patro". That gap is in the exported file itself and shows up in any browser,
because the pinned position assumes the exact cut of Metropolis the designer had
installed. Typing over the field fixes it: an edited line is rebuilt without the
pinned positions.

## License

Released under the MIT License — see [LICENSE](LICENSE). The fonts keep their
own licences, listed in [fonts/README.md](fonts/README.md). The templates and
the FRAC artwork belong to the club.
