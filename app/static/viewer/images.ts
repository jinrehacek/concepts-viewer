import { muted } from './layers.js';
import { gl, edits, manifest } from './boot.js';
import { asMatrix, cum, byTime, times } from './document.js';
import type { Matrix, ManifestImage } from './types.js';

export interface ImageItem extends ManifestImage {
  layer: string;
  flat: Float32Array;
  tex: WebGLTexture | null;
  sel: boolean;
  rank: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

// ---- Pasted images load after the ink, so the writing appears first.
const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
const imageBox = (im: ImageItem) => {
  const f = im.flat,
    xs = [f[0], f[2], f[4], f[6]],
    ys = [f[1], f[3], f[5], f[7]];
  im.x0 = Math.min(...xs);
  im.y0 = Math.min(...ys);
  im.x1 = Math.max(...xs);
  im.y1 = Math.max(...ys);
};
const moveQuad = (f: Float32Array, m: Matrix) => {
  for (let k = 0; k < 8; k += 2) {
    const x = f[k],
      y = f[k + 1];
    f[k] = m[0] * x + m[2] * y + m[4];
    f[k + 1] = m[1] * x + m[3] * y + m[5];
  }
};
const removedImages = new Set(edits.hiddenImages || []);
const hiddenImages = { has: (i: number) => removedImages.has(i) || muted.has(images[i].layer) };
const images = manifest.images.map((im, i) => {
  // imageBox fills in the bounds.
  const item = {
    layer: 'source',
    ...im,
    flat: new Float32Array(im.quad.flat()),
    tex: null,
    sel: false,
    rank: 0,
  } as ImageItem;
  const saved = edits.images?.[i];
  if (saved) {
    const m = asMatrix(saved);
    cum.images.set(i, m);
    moveQuad(item.flat, m);
  }
  // An image appears in a replay just after the last stroke written before it.
  let lo = 0,
    hi = byTime.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[byTime[mid]] < im.t) lo = mid + 1;
    else hi = mid;
  }
  item.rank = lo;
  imageBox(item);
  return item;
});
let failedImages = 0;
const maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE);
// PDF pages come as large as 4096 px. A GPU that can't hold that gets a scaled-down copy.
const fitTexture = (el: HTMLImageElement) => {
  const k = maxTexture / Math.max(el.naturalWidth, el.naturalHeight);
  if (k >= 1) return el;
  const c = document.createElement('canvas');
  c.width = Math.floor(el.naturalWidth * k);
  c.height = Math.floor(el.naturalHeight * k);
  c.getContext('2d')!.drawImage(el, 0, 0, c.width, c.height);
  return c;
};
const loadImage = (im: ImageItem) =>
  new Promise<void>(done => {
    const el = new Image();
    el.onload = () => {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, fitTexture(el));
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 4);
      im.tex = tex;
      done();
    };
    el.onerror = () => {
      failedImages++;
      done();
    };
    el.src = im.src;
  });

export { removedImages, images, hiddenImages, moveQuad, imageBox, failedImages, loadImage };
