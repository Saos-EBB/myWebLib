#!/usr/bin/env bash
# Herkunft: alte Website (privat), tools/stylize.sh. Voraussetzungen: ImageMagick 6 (convert, identify), für MASK: node tools/cutout.mjs.
# Reihenfolge der Asset-Pipeline: cutout.mjs (Maske) → stylize.sh (Tinte + Raster) oder inkify.py (Schraffur).
# Turns photos (and video frames) into the page's manga look, as two masks:
#   <name>-ink.webp   lines (edges) + the deepest shadows as solid black
#   <name>-tone.webp  halftone dots for the mid tones
# Both are black with the drawing in the alpha channel, so the page colors
# them per colorway in CSS (mask-image + background: var(--text) / var(--accent)).
# The palette is not baked in: one asset works for all four looks.
#
# usage: tools/stylize.sh [file …]   (no args: everything in assets/raw/)
#   settings as env vars, e.g. CALM=2.5 EDGES=15%+35% tools/stylize.sh assets/raw/x.jpg
# needs: ImageMagick 6 (convert); for MASK: node tools/cutout.mjs <photo> <mask.png>
set -euo pipefail

RAW=assets/raw
OUT=assets/styled
MAX=${MAX:-1600}        # longest side in px
LINE=${LINE:-1.6}       # line weight: dilation radius of the edges
DOT=${DOT:-h6x6a}       # halftone pattern (ImageMagick ordered-dither map)
SHADOW=${SHADOW:-16%}   # darker than this becomes solid ink
CALM=${CALM:-0.8}       # blur before the edges: higher = fewer lines in busy backgrounds (leaves, grass)
EDGES=${EDGES:-8%+22%}  # canny thresholds: higher = only strong edges
KEY=${KEY:-}            # "green": leaves and grass turn into plain paper (outdoor shots)
KEYCLOSE=${KEYCLOSE:-6} # how much the green key swallows: lower keeps thin things (a skateboard)
PROTECT=${PROTECT:-}    # person mask the green key must not touch
MASK=${MASK:-}          # person mask from tools/cutout.mjs: background becomes paper, people get a bold outline
OUTLINE=${OUTLINE:-3}   # outline width around the mask
GROW=${GROW:-0}         # grow the mask by this many px (the model cuts ears and fingers short)
LEVEL=${LEVEL:-}        # e.g. "0%,70%": re-spread the tones inside the mask (dark fur, backlight)
COVER=${COVER:-}        # "x,y,w,h" in whole % of the image: erased from both masks, so a face there is in
                        # no file at all; die Seite legt ein Siegel über das Loch (z. B. ein Gesicht, das nicht erkennbar sein soll)
FLAT=${FLAT:-}          # polygon "x,y x,y …" in % of the image (needs MASK): people inside become a
                        # flat silhouette, no lines or dots inside, nothing to recognize (Personen, die nicht erkennbar sein sollen)

mkdir -p "$OUT"
files=("$@")
[ ${#files[@]} -eq 0 ] && files=("$RAW"/*)

for f in "${files[@]}"; do
  [ -f "$f" ] || continue
  name=$(basename "${f%.*}")
  tmp=$(mktemp -d)

  # gray, contrast stretched, transparency counts as white paper, light blur against sensor noise
  convert "$f" -auto-orient -resize "${MAX}x${MAX}>" -background white -alpha remove \
    -colorspace Gray -auto-level "$tmp/gray.png"

  # green key: saturated green areas become white paper before anything is drawn
  if [ "$KEY" = green ]; then
    convert "$f" -auto-orient -resize "${MAX}x${MAX}>" -fx "(hue>0.1 && hue<0.55 && saturation>0.07) ? 1 : 0" \
      -colorspace Gray -morphology Open Disk:2 -morphology Close "Disk:$KEYCLOSE" -blur 0x2 -threshold 50% "$tmp/key.png"
    if [ -n "$PROTECT" ]; then
      convert "$PROTECT" -colorspace Gray -resize "$(identify -format %wx%h "$tmp/key.png")!" -threshold 50% \
        -morphology Dilate Disk:4 -negate "$tmp/protect.png"
      convert "$tmp/key.png" "$tmp/protect.png" -compose darken -composite "$tmp/key.png"
    fi
    convert "$tmp/gray.png" "$tmp/key.png" -compose lighten -composite "$tmp/gray.png"
  fi

  # person mask: everything else becomes paper, the people get a contour
  if [ -n "$MASK" ]; then
    size=$(identify -format %wx%h "$tmp/gray.png")
    # islands under 1/300 of the picture (false hits) out, holes closed, edges smoothed
    convert "$MASK" -colorspace Gray -resize "$size!" -threshold 50% \
      -define connected-components:area-threshold=$(( $(identify -format "%w*%h" "$tmp/gray.png") / 300 )) \
      -define connected-components:mean-color=true -connected-components 8 \
      -morphology Close Disk:12 -blur 0x1.5 -threshold 50% "$tmp/mask.png"
    # fill enclosed holes: whatever background the image border can't reach becomes person
    convert "$tmp/mask.png" -bordercolor black -border 1 -fill white -draw "color 0,0 floodfill" -shave 1x1 -negate "$tmp/holes.png"
    convert "$tmp/mask.png" "$tmp/holes.png" -compose lighten -composite "$tmp/mask.png"
    [ "$GROW" != 0 ] && convert "$tmp/mask.png" -morphology Dilate "Disk:$GROW" "$tmp/mask.png"
    [ -n "$LEVEL" ] && convert "$tmp/gray.png" -level "$LEVEL" "$tmp/gray.png"
    convert "$tmp/gray.png" \( "$tmp/mask.png" -negate \) -compose lighten -composite "$tmp/gray.png"
    convert "$tmp/mask.png" -morphology EdgeOut "Disk:$OUTLINE" "$tmp/outline.png"
  fi

  # lines: canny edges, thickened so they read inked, not traced
  convert "$tmp/gray.png" -blur "0x$CALM" -canny "0x1.2+$EDGES" -morphology Dilate "Disk:$LINE" "$tmp/lines.png"

  # solid blacks
  convert "$tmp/gray.png" -threshold "$SHADOW" -negate "$tmp/solid.png"

  # halftone for the mid tones (light areas stay paper)
  convert "$tmp/gray.png" -level 18%,88% -ordered-dither "$DOT" -negate "$tmp/dots.png"

  # ink layer: lines + solid blacks (+ the outline)
  convert "$tmp/lines.png" "$tmp/solid.png" -compose lighten -composite "$tmp/ink.png"
  [ -n "$MASK" ] && convert "$tmp/ink.png" "$tmp/outline.png" -compose lighten -composite "$tmp/ink.png"

  # silhouette: inside the FLAT polygon ∩ person, no ink at all, the tone layer filled solid
  if [ -n "$FLAT" ] && [ -n "$MASK" ]; then
    W=$(identify -format %w "$tmp/gray.png"); H=$(identify -format %h "$tmp/gray.png")
    pts=$(for p in $FLAT; do echo -n "$((W*${p%,*}/100)),$((H*${p#*,}/100)) "; done)
    convert -size "${W}x${H}" xc:black -fill white -draw "polygon $pts" "$tmp/rect.png"
    convert "$tmp/rect.png" "$tmp/mask.png" -compose darken -composite "$tmp/flat.png"
    convert "$tmp/ink.png" \( "$tmp/flat.png" -negate \) -compose darken -composite "$tmp/ink.png"
    convert "$tmp/flat.png" -morphology EdgeIn "Disk:$OUTLINE" "$tmp/flat-edge.png"
    convert "$tmp/ink.png" "$tmp/flat-edge.png" -compose lighten -composite "$tmp/ink.png"
    convert "$tmp/dots.png" "$tmp/flat.png" -compose lighten -composite "$tmp/dots.png"
  fi
  # cover: nothing of this rectangle survives, in either mask
  if [ -n "$COVER" ]; then
    IFS=, read -r cx cy cw ch <<< "$COVER"
    W=$(identify -format %w "$tmp/gray.png"); H=$(identify -format %h "$tmp/gray.png")
    box="rectangle $((W*cx/100)),$((H*cy/100)) $((W*(cx+cw)/100)),$((H*(cy+ch)/100))"
    for part in ink dots; do convert "$tmp/$part.png" -fill black -draw "$box" "$tmp/$part.png"; done
  fi

  # white = ink → alpha; color black
  for part in ink dots; do
    convert "$tmp/$part.png" -alpha copy -channel RGB -evaluate set 0 +channel \
      -define webp:lossless=false -quality 80 -define webp:alpha-quality=60 "$tmp/$part.webp"
  done
  mv "$tmp/ink.webp" "$OUT/$name-ink.webp"
  mv "$tmp/dots.webp" "$OUT/$name-tone.webp"
  rm -r "$tmp"
  echo "$name → $OUT/$name-ink.webp, $name-tone.webp"
done
