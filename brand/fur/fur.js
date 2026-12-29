// Paints fur on a 2D canvas, one hair at a time. Runs in a browser page; see render.mjs.
// A shape is a signed distance function (inside < 0) plus a colour function, so one half,
// an ear and the tail all come out of the same brush.

const rand = seed => () => ((seed = Math.imul(seed ^ (seed >>> 15), 1 | seed), seed ^= seed + Math.imul(seed ^ (seed >>> 7), 61 | seed), (seed ^ (seed >>> 14)) >>> 0) / 4294967296);
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

const perm = (() => { const r = rand(77), p = Array.from({ length: 256 }, (_, i) => i); for (let i = 255; i > 0; i--) { const j = (r() * (i + 1)) | 0; [p[i], p[j]] = [p[j], p[i]]; } return p.concat(p); })();
const noise = (x, y) => {
  const X = Math.floor(x), Y = Math.floor(y), u = x - X, v = y - Y, f = t => t * t * (3 - 2 * t);
  const h = (i, j) => perm[perm[(X + i) & 255] + ((Y + j) & 255)] / 127.5 - 1;
  return lerp(lerp(h(0, 0), h(1, 0), f(u)), lerp(h(0, 1), h(1, 1), f(u)), f(v));
};

const C = { gold: [214, 150, 84], light: [236, 190, 132], dark: [44, 27, 19], cream: [250, 236, 212], pink: [222, 150, 130] };

const roundRect = (x0, y0, x1, y1, r) => (x, y) => {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const dx = Math.abs(x - cx) - (x1 - x0) / 2 + r, dy = Math.abs(y - cy) - (y1 - y0) / 2 + r;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
};

// Bengal stripes: warped bands that swell, thin out and break. Continuous over the whole
// body, so they only line up when the two halves do.
const stripes = (x, y) => {
  const wx = 34 * noise(x / 190, y / 120) + 12 * noise(x / 60 + 9, y / 50);
  const band = Math.sin((y + wx + 0.16 * Math.abs(x - 600)) / 13.5);
  const gate = 0.12 + 0.55 * noise(x / 120 + 40, y / 38 + 7);
  return smooth(gate, gate + 0.28, band);
};

// opts: sdf, box, colour(x,y), round (how far the edge curves away), comb [dx,dy], len, step, seed;
// form: the shape to light, if it is not the one being cut out
function fur(ctx, o) {
  const r = rand(o.seed ?? 1), [x0, y0, x1, y1] = o.box, e = 1.5, form = o.form ?? o.sdf, hairs = [];
  for (let y = y0; y < y1; y += o.step) for (let x = x0; x < x1; x += o.step) {
    const px = x + r() * o.step, py = y + r() * o.step, d = form(px, py);
    if (o.sdf(px, py) > 0) continue;
    const gx = (form(px + e, py) - form(px - e, py)) / (2 * e), gy = (form(px, py + e) - form(px, py - e)) / (2 * e);
    const k = clamp(1 + d / o.round), nx = gx * k, ny = gy * k, nz = Math.sqrt(Math.max(0, 1 - Math.min(1, nx * nx + ny * ny)));
    hairs.push([px, py, nx, ny, nz, d]);
  }
  ctx.lineCap = 'round';
  // dark undercoat, then the coat, then a few long bright hairs
  for (const [lw, len, shade, keep] of [[2.6, .6, .5, .7], [1.25, 1, 1, 1], [.8, 1.3, 1.28, .16]]) {
    // hairs lie downwards: paint from the bottom up so each one covers the root below it
    for (let i = hairs.length - 1; i >= 0; i--) {
      if (r() > keep) continue;
      const [x, y, nx, ny, nz] = hairs[i];
      const swirl = noise(x / 46, y / 46) * .55 + (r() - .5) * .5;
      let dx = o.comb[0] + nx * 1.15 + swirl, dy = o.comb[1] + ny * .9 + swirl * .3;
      const m = Math.hypot(dx, dy) || 1, L = o.len * len * (.7 + r() * .6) * (o.length ? o.length(x, y) : 1);
      dx = dx / m * L; dy = dy / m * L;
      // key light from the upper left, warm bounce from below
      const lit = .36 + .86 * clamp(-.42 * nx - .62 * ny + .66 * nz) + .1 * clamp(ny);
      const clump = 1 + .16 * noise(x / 9, y / 14) + (r() - .5) * .22;
      const c = o.colour(x, y, r), s = lit * clump * shade;
      ctx.strokeStyle = `rgb(${c[0] * s | 0},${c[1] * s | 0},${c[2] * s | 0})`;
      ctx.lineWidth = lw * (.8 + r() * .5);
      ctx.beginPath(); ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + dx * .55 + nx * 2, y + dy * .4 + ny * 2, x + dx, y + dy);
      ctx.stroke();
    }
  }
}
