# Penrelay

<img src="../app/static/favicon.svg" width="72" alt="A cream stylus and a dark fountain pen pointing in opposite directions">

**Follow the pen.** Use this line in introductions. In the app, give the space to the drawing.

## Mark

Use the [original SVG](../app/static/favicon.svg) for the favicon and library header. Keep the 36° angle
and the dark nib on the right. Export the 180 px Apple touch icon on a solid `#EE4330` square with no alpha channel.
Keep the rounded corners at 192 and 512 px for the [web app manifest](../app/static/manifest.webmanifest).
When the mark sits beside the word Penrelay, give the image an empty alt attribute.

## Library palette

| Colour | Hex | Use |
| --- | --- | --- |
| Red-orange | `#EE4330` | Icon background |
| Cream | `#FFF8ED` | Stylus |
| Ink | `#11141F` | Nib and headings |
| Deep red | `#B52D1D` | Action labels, focus rings and drop targets |
| Paper | `#FFFEFA` | Button surfaces and drawing previews |
| Warm grey | `#F4F3EF` | Page and launch background |

Use the [library CSS variables](../app/static/home.css) for controls. Deep red gives small text more
contrast than the logo colour. Preserve the colours of imported drawings, ink swatches and paper.

## Library layout

![Penrelay library with a search field and three actions above a grid of drawings](screenshots/library.png)

Use the system sans-serif font. Keep drawing names near their previews and put the drawing name
first in the browser tab. The library actions and header links show icons only. Wrap each one in
`Tip` for its hover label and give it an `aria-label`. Upload shows its progress beside the icon. At 600 px
and below, search moves to its own row. The library switches from three columns to two at 800 px.
