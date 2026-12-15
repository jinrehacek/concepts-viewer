"""PDFs for the canvas tests. Each page is one flat colour with a black square in its top-left corner, so a picture
of a placed page shows which page it is and which way up it landed."""

import io

import pypdfium2 as pdfium
from PIL import Image, ImageDraw

COLORS = [(220, 40, 40), (40, 160, 60), (40, 80, 220), (230, 180, 20), (150, 60, 190)]


def page_image(index, size):
    img = Image.new('RGB', size, COLORS[index % len(COLORS)])
    side = min(size) // 4
    ImageDraw.Draw(img).rectangle([0, 0, side, side], fill=(0, 0, 0))
    return img


def make_pdf(sizes, rotations=()):
    """sizes are (width, height) in points, one per page; rotations are degrees for the first pages."""
    images = [page_image(i, size) for i, size in enumerate(sizes)]
    buf = io.BytesIO()
    images[0].save(buf, 'PDF', save_all=True, append_images=images[1:], resolution=72)
    if not any(rotations):
        return buf.getvalue()
    doc = pdfium.PdfDocument(buf.getvalue())
    for i, degrees in enumerate(rotations):
        doc[i].set_rotation(degrees)
    out = io.BytesIO()
    doc.save(out)
    doc.close()
    return out.getvalue()


def with_boxes(pdf, boxes):
    """The same PDF with each page's media box set to (width, height) in points, for sizes Pillow can't draw."""
    doc = pdfium.PdfDocument(pdf)
    for i, (w, h) in enumerate(boxes):
        doc[i].set_mediabox(0, 0, w, h)
    out = io.BytesIO()
    doc.save(out)
    doc.close()
    return out.getvalue()
