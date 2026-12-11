/**
 * Procedural models for the featured organisms. Proportions are stylized but
 * keep approximate relative scale (1 unit ≈ 1 m); scale is part of content review.
 * Shapes stay simple; the detail lives in painted skins (see skins.ts).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { contourFin, outlineFin, profiledBody, type Profile } from './fishkit.ts';
import { blotches, countershade, eyeTexture, finTexture, grain, normalMap, paint, rimSheen, scales } from './skins.ts';
import { range, rng, type Rand } from './util.ts';

export const std = (color: THREE.ColorRepresentation, extra: THREE.MeshStandardMaterialParameters = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness: 0.7, metalness: 0, ...extra });

/**
 * A fish body along +x (head at +x), as rings of ellipses. UVs are an
 * "unrolled side view": u from tail (0) to head (1), v from belly (0) to back
 * (1), the same on both sides, so skins can be painted as a side view.
 */
export function fishBody(length: number, height: number, width: number, tailTaper: number, headTaper: number, opts: { stations?: number; radial?: number; squashTail?: number } = {}) {
  const S = opts.stations ?? 40;
  const R = opts.radial ?? 28;
  const peakT = tailTaper / (tailTaper + headTaper);
  const peak = Math.pow(peakT, tailTaper) * Math.pow(1 - peakT, headTaper);
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= S; i++) {
    const t = i / S;
    const p = Math.max(0.004, (Math.pow(t, tailTaper) * Math.pow(1 - t, headTaper)) / peak);
    const h = (height / 2) * p;
    // Fish are flatter side to side toward the tail.
    const w = (width / 2) * p * (1 - (opts.squashTail ?? 0.35) * (1 - t));
    for (let j = 0; j <= R; j++) {
      // Start the seam on the belly, where it can't be seen.
      const a = -Math.PI / 2 + (j / R) * Math.PI * 2;
      const s = Math.sin(a);
      // A slightly fuller belly than back.
      const y = s * h * (s < 0 ? 1.06 : 1);
      pos.push((t - 0.5) * length, y, Math.cos(a) * w);
      uv.push(t, 0.5 + 0.5 * s);
    }
  }
  for (let i = 0; i < S; i++)
    for (let j = 0; j < R; j++) {
      const a = i * (R + 1) + j;
      const b = a + R + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * A flat fin from an outline. UVs are normalised so the fin texture's rays run
 * from the fin's base outward: `up` (dorsal), `down` (anal, pelvic) or `back` (tail).
 */
export function finShape(points: [number, number][], rays: 'up' | 'down' | 'back' = 'up') {
  const shape = new THREE.Shape();
  shape.moveTo(points[0][0], points[0][1]);
  for (const [x, y] of points.slice(1)) shape.lineTo(x, y);
  shape.closePath();
  const g = new THREE.ShapeGeometry(shape, 8);
  g.computeBoundingBox();
  const b = g.boundingBox!;
  const dx = b.max.x - b.min.x || 1;
  const dy = b.max.y - b.min.y || 1;
  const pos = g.attributes.position;
  const uv = g.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const nx = (pos.getX(i) - b.min.x) / dx;
    const ny = (pos.getY(i) - b.min.y) / dy;
    if (rays === 'up') uv.setXY(i, nx, ny);
    else if (rays === 'down') uv.setXY(i, nx, 1 - ny);
    else uv.setXY(i, ny, 1 - nx);
  }
  return g;
}

/** A fin material: the shared ray texture tinted with the fin's colour. */
export function finMat(color: THREE.ColorRepresentation, extra: THREE.MeshStandardMaterialParameters = {}) {
  return std(color, { map: finTexture(), transparent: true, alphaTest: 0.05, side: THREE.DoubleSide, roughness: 0.5, depthWrite: true, ...extra });
}

/** A pair of eyes: domes with a painted iris and pupil facing outward. */
export function eyes(group: THREE.Group, x: number, y: number, z: number, r: number, iris = '#d8b24a') {
  const geo = new THREE.SphereGeometry(r, 16, 12);
  // Project the eye texture straight on from the side, so the iris sits in the middle of the outward face.
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, 0.5 + (0.5 * pos.getX(i)) / r, 0.5 + (0.5 * pos.getY(i)) / r);
  const mat = std('#ffffff', { map: eyeTexture(iris), roughness: 0.12 });
  mat.userData.noSkin = true;
  for (const side of [1, -1]) {
    const eye = new THREE.Mesh(geo, mat);
    eye.position.set(x, y, z * side);
    eye.scale.set(1, 1, 0.7);
    group.add(eye);
  }
}

export interface FishRig {
  group: THREE.Group;
  tail: THREE.Object3D;
}

// ── Skins ────────────────────────────────────────────────────────────────────

/**
 * Stoplight parrotfish, terminal phase (the colourful adult male), from field-guide
 * descriptions: a robust oval body with a bluntly rounded face, beak-like fused teeth,
 * big scales in clear rows, vivid green with three diagonal orange bands on the upper
 * head, a yellow spot near the gill cover and another at the base of the tail, and a
 * crescent tail with an orange crescent inside it. Side profile in units of length
 * (tail base t = 0, snout t = 1).
 */
const PARROT: Profile = {
  // A steep, rounded forehead down to a blunt snout; the snout closes, so there is no hole at the tip.
  top: [[0, 0.05], [0.06, 0.056], [0.2, 0.1], [0.42, 0.152], [0.62, 0.166], [0.78, 0.156], [0.88, 0.138], [0.94, 0.112], [0.975, 0.08], [0.992, 0.05], [0.998, 0.025], [1, 0]],
  bottom: [[0, -0.05], [0.06, -0.054], [0.2, -0.088], [0.42, -0.135], [0.62, -0.148], [0.78, -0.134], [0.88, -0.11], [0.94, -0.085], [0.975, -0.06], [0.992, -0.038], [0.998, -0.02], [1, 0]],
  width: [[0, 0.02], [0.1, 0.03], [0.4, 0.068], [0.65, 0.076], [0.85, 0.066], [0.94, 0.052], [0.975, 0.04], [0.992, 0.028], [0.998, 0.015], [1, 0]],
};

/**
 * The big scales, as one lattice shared by the colour skin and the normal map so the
 * painted edges and the lit edges line up. Columns run from the tail to behind the gill
 * cover (the head has no big scales); rows run from the back (canvas top) to the belly.
 * Drawn tail-first, so each scale's exposed edge is the crescent facing the tail.
 */
function parrotScales(w: number, h: number, each: (x: number, y: number, r: number, col: number, row: number) => void) {
  const cols = 21;
  const rows = 14;
  const x0 = 0.05 * w;
  const x1 = 0.8 * w;
  const dx = (x1 - x0) / cols;
  const dy = h / rows;
  for (let c = 0; c <= cols; c++)
    for (let r = -1; r <= rows; r++) {
      const x = x0 + c * dx;
      const y = (r + (c % 2 ? 0.5 : 0)) * dy;
      each(x, y, dx * 0.78, c, r);
    }
}

const parrotSkin = () =>
  paint('parrotfish-tp', 1024, 512, (ctx, w, h) => {
    // Deep green on the back, vivid emerald on the flanks, paler green-yellow on the belly.
    countershade(ctx, w, h, [
      [0, '#0b6a4c'],
      [0.35, '#16a06c'],
      [0.62, '#2fc283'],
      [0.82, '#7ed79a'],
      [1, '#b8eab0'],
    ]);
    // The big scales: a lighter centre and a darker crescent edge.
    parrotScales(w, h, (x, y, r) => {
      const g = ctx.createRadialGradient(x + r * 0.25, y, r * 0.1, x, y, r);
      g.addColorStop(0, 'rgba(170, 255, 205, 0.28)');
      g.addColorStop(0.7, 'rgba(60, 200, 140, 0.0)');
      g.addColorStop(1, 'rgba(4, 60, 40, 0.0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(5, 70, 46, 0.55)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(x, y, r * 0.98, Math.PI * 0.55, Math.PI * 1.45);
      ctx.stroke();
    });
    // The head: smooth skin, fading in over the last scales.
    const head = ctx.createLinearGradient(0.72 * w, 0, 0.86 * w, 0);
    head.addColorStop(0, 'rgba(26, 160, 108, 0)');
    head.addColorStop(1, 'rgba(26, 160, 108, 0.85)');
    ctx.fillStyle = head;
    ctx.fillRect(0.72 * w, 0, 0.28 * w, h * 0.62);
    const headLow = ctx.createLinearGradient(0.72 * w, 0, 0.86 * w, 0);
    headLow.addColorStop(0, 'rgba(120, 214, 150, 0)');
    headLow.addColorStop(1, 'rgba(120, 214, 150, 0.8)');
    ctx.fillStyle = headLow;
    ctx.fillRect(0.72 * w, h * 0.62, 0.28 * w, h * 0.38);
    // Three diagonal orange bands across the upper half of the head, running back from the snout.
    ctx.strokeStyle = '#f2874a';
    ctx.lineCap = 'round';
    ctx.lineWidth = h * 0.038;
    for (const [x0, y0, x1, y1] of [
      [0.995, 0.36, 0.875, 0.1],
      [0.995, 0.46, 0.86, 0.24],
      [0.99, 0.56, 0.855, 0.4],
    ]) {
      ctx.beginPath();
      ctx.moveTo(x0 * w, y0 * h);
      ctx.quadraticCurveTo(((x0 + x1) / 2) * w, ((y0 + y1) / 2 + 0.02) * h, x1 * w, y1 * h);
      ctx.stroke();
    }
    // The "stoplight": a bright yellow spot on the upper gill cover, near the pectoral fin.
    const spot = (x: number, y: number, rx: number, ry: number) => {
      const g = ctx.createRadialGradient(x, y, 0, x, y, rx);
      g.addColorStop(0, '#ffe14a');
      g.addColorStop(0.75, '#ffd02a');
      g.addColorStop(1, 'rgba(255, 208, 42, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
    };
    spot(0.795 * w, 0.32 * h, h * 0.055, h * 0.045);
    // And another at the base of the tail, on its upper side.
    spot(0.05 * w, 0.2 * h, h * 0.075, h * 0.085);
    grain(ctx, w, h, 23, 0.1);
  });

/** Height for the normal map: each scale's tail-facing edge stands proud of the scale behind it. */
const parrotScaleNormals = () =>
  normalMap('parrotfish-tp-n', 1024, 512, (ctx, w, h) => {
    ctx.fillStyle = 'rgb(128,128,128)';
    ctx.fillRect(0, 0, w, h);
    parrotScales(w, h, (x, y, r) => {
      const g = ctx.createLinearGradient(x - r, 0, x + r, 0);
      g.addColorStop(0, 'rgb(200,200,200)');
      g.addColorStop(0.35, 'rgb(150,150,150)');
      g.addColorStop(1, 'rgb(105,105,105)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    });
    // The head is smooth.
    const fade = ctx.createLinearGradient(0.72 * w, 0, 0.85 * w, 0);
    fade.addColorStop(0, 'rgba(128,128,128,0)');
    fade.addColorStop(1, 'rgba(128,128,128,1)');
    ctx.fillStyle = fade;
    ctx.fillRect(0.72 * w, 0, 0.28 * w, h);
  }, 2.4);

/** The crescent tail: green, with an orange crescent inside following the trailing edge. */
const parrotTailSkin = () =>
  paint('parrotfish-tail', 256, 256, (ctx, w, h) => {
    // u runs up the fin (bottom lobe to top lobe); canvas top is the trailing edge, bottom the base.
    ctx.fillStyle = '#1b9c6c';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#f08a3c';
    ctx.lineWidth = h * 0.13;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(w * 0.1, h * 0.18);
    ctx.quadraticCurveTo(w * 0.5, h * 0.95, w * 0.9, h * 0.18);
    ctx.stroke();
    // Darker margin along the trailing edge, and fine rays.
    const edge = ctx.createLinearGradient(0, 0, 0, h * 0.25);
    edge.addColorStop(0, 'rgba(6, 70, 48, 0.75)');
    edge.addColorStop(1, 'rgba(6, 70, 48, 0)');
    ctx.fillStyle = edge;
    ctx.fillRect(0, 0, w, h * 0.25);
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 2;
    for (let i = 0; i <= 14; i++) {
      ctx.beginPath();
      ctx.moveTo((i / 14) * w, h);
      ctx.lineTo(w * 0.5 + (i / 14 - 0.5) * w * 1.3, 0);
      ctx.stroke();
    }
  });

const barracudaSkin = () =>
  paint('barracuda', 1024, 192, (ctx, w, h) => {
    countershade(ctx, w, h, [
      [0, '#3a4b5d'],
      [0.28, '#8e9eac'],
      [0.5, '#d4dde4'],
      [1, '#f4f7f9'],
    ]);
    // Dark, slanted bars along the upper side, fading toward the head.
    for (let i = 0; i < 20; i++) {
      const x = (0.1 + i * 0.033) * w;
      ctx.fillStyle = `rgba(28,40,54,${0.55 - Math.max(0, i - 14) * 0.08})`;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + 0.013 * w, 0);
      ctx.lineTo(x - 0.006 * w, 0.44 * h);
      ctx.lineTo(x - 0.018 * w, 0.44 * h);
      ctx.fill();
    }
    // Scattered black blotches on the lower side toward the tail.
    blotches(ctx, w, h, 17, 18, 6, 10, 'rgba(10,14,18,1)', 0.85, [0.06, 0.5, 0.55, 0.72]);
    // Lateral line.
    ctx.strokeStyle = 'rgba(40,50,60,0.45)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0.03 * w, 0.48 * h);
    ctx.quadraticCurveTo(0.5 * w, 0.42 * h, 0.82 * w, 0.42 * h);
    ctx.stroke();
    scales(ctx, w, h, 8, '#ffffff', 0.1, 0.03, 0.8);
    // The curved edge of the gill cover, and a darker, smoother head.
    ctx.strokeStyle = 'rgba(25,32,40,0.85)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(0.825 * w, 0.06 * h);
    ctx.quadraticCurveTo(0.8 * w, 0.55 * h, 0.835 * w, 0.95 * h);
    ctx.stroke();
    const head = ctx.createLinearGradient(0.83 * w, 0, w, 0);
    head.addColorStop(0, 'rgba(120,135,150,0)');
    head.addColorStop(1, 'rgba(120,135,150,0.35)');
    ctx.fillStyle = head;
    ctx.fillRect(0.83 * w, 0, 0.17 * w, h * 0.5);
  });

const blueFishSkin = () =>
  paint('shelter-fish', 256, 128, (ctx, w, h) => {
    countershade(ctx, w, h, [
      [0, '#1d47b8'],
      [0.6, '#3f74e6'],
      [1, '#a9c4ff'],
    ]);
    scales(ctx, w, h, 9, '#0d2a7a', 0.45, 0.05, 0.85);
  });

// ── Featured fish ────────────────────────────────────────────────────────────

/**
 * `photo`: a skin unwrapped from a side-view picture (public/textures/parrotfish_skin.jpg).
 * Its scales' relief comes from its own brightness. Without it, the painted skin is used.
 */
export function buildParrotfish(photo?: THREE.Texture): FishRig {
  const g = new THREE.Group();
  const L = 0.45;
  const photoNormals = (img: CanvasImageSource) =>
    normalMap('parrotfish-photo-n', 1024, 512, (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h), 3.2);
  const skin = photo
    ? std('#ffffff', { map: photo, normalMap: photoNormals(photo.image as CanvasImageSource), roughness: 0.38, metalness: 0.04 })
    : std('#ffffff', { map: parrotSkin(), normalMap: parrotScaleNormals(), roughness: 0.36, metalness: 0.04 });
  skin.normalScale.set(photo ? 0.55 : 0.7, photo ? 0.55 : 0.7);
  skin.userData.noSkin = true;
  // A wet sheen along the edges of the body as it turns in the light.
  rimSheen(skin, '#a8ffe0', 0.32);
  g.add(new THREE.Mesh(profiledBody(L, PARROT, { stations: 48, radial: 28, arcUV: true }), skin));
  // The beak: fused teeth form two solid pale plates at the front of the snout, the lower one
  // slightly in front of the upper, so it overlaps it when the mouth is closed.
  const beak = (y: number, forward: number, shade: string) => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 14), std(shade, { roughness: 0.25, emissive: '#1b2f26' }));
    m.scale.set(0.024 * L, 0.0135 * L, 0.026 * L);
    m.position.set(L * (0.489 + forward), y, 0);
    return m;
  };
  g.add(beak(0.007 * L, 0, '#d5ebdd'), beak(-0.01 * L, 0.005, '#c6e2cf'));
  const fin = (color: THREE.ColorRepresentation) => finMat(color, { roughness: 0.45 });
  // A long, low dorsal fin and a shorter anal fin, both following the body's outline.
  g.add(new THREE.Mesh(contourFin(L, PARROT, 0.26, 0.82, [[0, 0.02], [0.15, 0.045], [0.8, 0.05], [1, 0.03]], 'top'), fin('#1f9e72')));
  g.add(new THREE.Mesh(contourFin(L, PARROT, 0.18, 0.46, [[0, 0.02], [0.2, 0.045], [0.85, 0.045], [1, 0.025]], 'bottom'), fin('#24a676')));
  // Rounded pectoral fins (parrotfish swim with them), set behind the gill cover.
  for (const s of [1, -1]) {
    const pec = new THREE.Mesh(outlineFin(L, [[0, 0.01], [-0.06, 0.04], [-0.12, 0.03], [-0.13, -0.005], [-0.08, -0.025], [0, -0.012]], 'back'), fin('#7fe0b6'));
    pec.position.set(L * 0.21, -0.015 * L, s * 0.064 * L);
    pec.rotation.y = s * 0.45;
    g.add(pec);
  }
  // Pelvic fins, small, under the belly.
  for (const s of [1, -1]) {
    const pel = new THREE.Mesh(outlineFin(L, [[0, 0], [-0.05, -0.04], [-0.08, -0.035], [-0.03, 0]], 'down'), fin('#2db07c'));
    pel.position.set(L * 0.12, -0.13 * L, s * 0.02 * L);
    g.add(pel);
  }
  // The crescent tail: long upper and lower lobes, a shallow notch between them.
  const tail = new THREE.Group();
  const tailMat = std('#ffffff', { map: parrotTailSkin(), side: THREE.DoubleSide, roughness: 0.45 });
  tailMat.userData.noSkin = true;
  tail.add(new THREE.Mesh(outlineFin(L, [[0.015, 0.048], [-0.06, 0.1], [-0.16, 0.15], [-0.12, 0.055], [-0.1, 0], [-0.12, -0.055], [-0.16, -0.15], [-0.06, -0.1], [0.015, -0.048]], 'back'), tailMat));
  tail.position.set(-L * 0.5, 0, 0);
  g.add(tail);
  // A large eye set high on the blunt head.
  eyes(g, L * 0.385, L * 0.045, L * 0.053, L * 0.03, '#e9b44c');
  return { group: g, tail };
}

/** Great barracuda, traced from a side-view photo: long and torpedo-shaped, with a pointed head and an underbite. */
const BARRACUDA: Profile = {
  top: [[0, 0.013], [0.08, 0.021], [0.25, 0.043], [0.5, 0.058], [0.72, 0.057], [0.84, 0.047], [0.93, 0.03], [0.99, 0.01], [1, 0.006]],
  bottom: [[0, -0.013], [0.08, -0.021], [0.25, -0.042], [0.5, -0.058], [0.72, -0.054], [0.84, -0.044], [0.93, -0.03], [0.99, -0.02], [1, -0.016]],
  width: [[0, 0.008], [0.1, 0.014], [0.4, 0.038], [0.7, 0.04], [0.9, 0.027], [1, 0.006]],
};

export function buildBarracuda(): FishRig {
  const g = new THREE.Group();
  const L = 1.3;
  const body = new THREE.Mesh(profiledBody(L, BARRACUDA), std('#ffffff', { map: barracudaSkin(), metalness: 0.35, roughness: 0.3 }));
  g.add(body);
  const silver = std('#c9d3dc', { metalness: 0.4, roughness: 0.3 });
  // The lower jaw juts out past the upper jaw.
  const jaw = new THREE.Mesh(new THREE.ConeGeometry(0.028, 0.22, 16), silver);
  jaw.rotation.z = -Math.PI / 2 - 0.1;
  jaw.scale.set(1, 1, 0.75);
  jaw.position.set(L * 0.43, -0.046, 0);
  g.add(jaw);
  // The open gape, with sharp teeth in both jaws.
  const gape = new THREE.Mesh(new THREE.SphereGeometry(0.05, 16, 8), std('#2a1c1e', { roughness: 0.8 }));
  gape.scale.set(2.1, 0.22, 0.5);
  gape.position.set(L * 0.425, -0.032, 0);
  g.add(gape);
  // All the teeth in one mesh.
  const teeth: THREE.BufferGeometry[] = [];
  for (const s of [1, -1])
    for (let i = 0; i < 6; i++) {
      const up = new THREE.ConeGeometry(0.005, 0.022, 6);
      up.rotateX(Math.PI);
      up.translate(L * 0.37 + i * 0.024, -0.03, s * (0.02 - i * 0.002));
      const low = new THREE.ConeGeometry(0.005, 0.022, 6);
      low.translate(L * 0.38 + i * 0.024, -0.036 - i * 0.0025, s * (0.018 - i * 0.002));
      teeth.push(up, low);
    }
  g.add(new THREE.Mesh(mergeGeometries(teeth), std('#f4f1e6', { roughness: 0.3 })));
  teeth.forEach((t) => t.dispose());
  const fin = finMat('#4a5b6e');
  // Spiny first dorsal fin mid-body; the second dorsal and anal fins sit far back.
  g.add(new THREE.Mesh(outlineFin(L, [[0.02, 0.054], [0.11, 0.055], [0.08, 0.075], [0.04, 0.11], [0.015, 0.09]], 'up'), fin));
  g.add(new THREE.Mesh(outlineFin(L, [[-0.33, 0.035], [-0.25, 0.041], [-0.27, 0.06], [-0.31, 0.085], [-0.335, 0.06]], 'up'), fin));
  g.add(new THREE.Mesh(outlineFin(L, [[-0.33, -0.034], [-0.25, -0.04], [-0.28, -0.06], [-0.32, -0.08], [-0.335, -0.055]], 'down'), fin));
  for (const s of [1, -1]) {
    const pelvic = new THREE.Mesh(outlineFin(L, [[0, 0], [-0.07, -0.012], [-0.06, -0.028], [-0.01, -0.012]], 'back'), finMat('#a4b2bf'));
    pelvic.position.set(L * 0.04, -L * 0.048, s * 0.022);
    pelvic.rotation.x = s * 0.35;
    g.add(pelvic);
    const pec = new THREE.Mesh(outlineFin(L, [[0, 0], [-0.075, 0.01], [-0.08, -0.004], [-0.01, -0.01]], 'back'), finMat('#a4b2bf'));
    pec.position.set(L * 0.3, -0.032, s * 0.045);
    pec.rotation.y = s * 0.35;
    g.add(pec);
  }
  // Deeply forked tail, dark with pale tips.
  const tail = new THREE.Group();
  tail.add(
    new THREE.Mesh(
      outlineFin(L, [[0.01, 0.012], [-0.06, 0.05], [-0.13, 0.105], [-0.115, 0.065], [-0.075, 0.0], [-0.115, -0.065], [-0.13, -0.105], [-0.06, -0.05], [0.01, -0.012]], 'back'),
      finMat('#33404e'),
    ),
  );
  tail.position.set(-L * 0.5, 0, 0);
  g.add(tail);
  eyes(g, L * 0.39, 0.03, 0.034, 0.02, '#d9d3b5');
  return { group: g, tail };
}

/** A small, unprofiled reef fish used only to show shelter use. */
export function buildSmallFish(): FishRig {
  const g = new THREE.Group();
  const L = 0.14;
  g.add(new THREE.Mesh(fishBody(L, 0.075, 0.035, 0.5, 0.35), std('#ffffff', { map: blueFishSkin(), roughness: 0.35, emissive: '#0a1640' })));
  g.add(new THREE.Mesh(finShape([[-0.04, 0.025], [0.03, 0.03], [-0.03, 0.05]]), finMat('#5b86f0')));
  const tail = new THREE.Group();
  tail.add(new THREE.Mesh(finShape([[0, 0.006], [-0.04, 0.035], [-0.03, 0], [-0.04, -0.035], [0, -0.006]], 'back'), finMat('#f5d23f', { emissive: '#3a2c00' })));
  tail.position.set(-L * 0.47, 0, 0);
  g.add(tail);
  eyes(g, L * 0.33, 0.01, 0.014, 0.007);
  return { group: g, tail };
}

// ── Green sea turtle ─────────────────────────────────────────────────────────

/**
 * Cells for scute and scale patterns: nearest and second-nearest of a set of
 * seed points, drawn pixel by pixel (the image is small, so this is fast).
 */
function cellPaint(ctx: CanvasRenderingContext2D, w: number, h: number, seeds: [number, number][], fill: (i: number, d1: number, edge: number, ang: number, x: number, y: number) => [number, number, number]) {
  const img = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const u = x / w;
      const v = y / h;
      let d1 = 9;
      let d2 = 9;
      let k = 0;
      for (let i = 0; i < seeds.length; i++) {
        const d = Math.hypot(u - seeds[i][0], v - seeds[i][1]);
        if (d < d1) {
          d2 = d1;
          d1 = d;
          k = i;
        } else if (d < d2) d2 = d;
      }
      const [r, g, b] = fill(k, d1, d2 - d1, Math.atan2(v - seeds[k][1], u - seeds[k][0]), u, v);
      const o = (y * w + x) * 4;
      img.data[o] = r;
      img.data[o + 1] = g;
      img.data[o + 2] = b;
      img.data[o + 3] = 255;
    }
  ctx.putImageData(img, 0, 0);
}

/** The carapace seen from above: five central scutes, four on each side and a ring of small ones at the rim. */
const shellSkin = () =>
  paint('turtle-shell', 512, 512, (ctx, w, h) => {
    const seeds: [number, number][] = [];
    // u runs tail (0) to head (1); v runs across the shell.
    for (let i = 0; i < 5; i++) seeds.push([0.2 + i * 0.15, 0.5]);
    for (const side of [0.24, 0.76]) for (let i = 0; i < 4; i++) seeds.push([0.25 + i * 0.165, side]);
    for (let i = 0; i < 26; i++) {
      const a = (i / 26) * Math.PI * 2;
      seeds.push([0.5 + Math.cos(a) * 0.47, 0.5 + Math.sin(a) * 0.47]);
    }
    const r = rng(9);
    const tint = seeds.map(() => 0.85 + r() * 0.3);
    cellPaint(ctx, w, h, seeds, (k, d1, edge, ang) => {
      // Each scute has a sunburst of pale streaks radiating from its centre.
      const burst = 0.5 + 0.5 * Math.sin(ang * 9 + k * 1.7 + Math.sin(ang * 3) * 1.5);
      const streak = burst * Math.min(1, d1 * 9) * 0.55;
      const base = [128, 78, 38].map((c) => c * tint[k]);
      const light = [222, 168, 96];
      let c = base.map((x, i) => x + (light[i] - x) * streak);
      // Pale seams between scutes.
      if (edge < 0.012) c = c.map((x, i) => x + ([232, 214, 160][i] - x) * (1 - edge / 0.012) * 0.7);
      return c as [number, number, number];
    });
    grain(ctx, w, h, 13, 0.15);
  });

/** Head and flipper skin: large polygonal scales with pale edges. */
const scaleSkin = () =>
  paint('turtle-skin', 256, 256, (ctx, w, h) => {
    const r = rng(21);
    const seeds: [number, number][] = Array.from({ length: 70 }, () => [r(), r()]);
    // Dark brown scales with bright yellow edges, as on a green turtle's head and flippers.
    cellPaint(ctx, w, h, seeds, (k, _d1, edge) => {
      const t = 0.8 + ((k * 37) % 11) / 30;
      const base: [number, number, number] = [86 * t, 62 * t, 36 * t];
      if (edge < 0.028) {
        const e = 1 - edge / 0.028;
        return base.map((x, i) => x + ([236, 214, 120][i] - x) * Math.min(1, e * 1.4)) as [number, number, number];
      }
      return base;
    });
  });

/** UVs from a top-down projection, normalised to the geometry's footprint. */
function topUV(g: THREE.BufferGeometry) {
  g.computeBoundingBox();
  const b = g.boundingBox!;
  const pos = g.attributes.position;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    uv[i * 2] = (pos.getX(i) - b.min.x) / (b.max.x - b.min.x || 1);
    uv[i * 2 + 1] = (pos.getZ(i) - b.min.z) / (b.max.z - b.min.z || 1);
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

/** A flat, rounded paddle (flipper) from an outline in the x–z plane, with bevelled edges. */
function paddle(outline: [number, number][], thickness: number) {
  const shape = new THREE.Shape();
  shape.moveTo(outline[0][0], outline[0][1]);
  for (let i = 1; i < outline.length; i++) {
    const [x, z] = outline[i];
    const [px, pz] = outline[i - 1];
    shape.quadraticCurveTo(px, pz, (px + x) / 2, (pz + z) / 2);
    shape.lineTo(x, z);
  }
  shape.closePath();
  const g = new THREE.ExtrudeGeometry(shape, { depth: thickness * 0.4, bevelEnabled: true, bevelThickness: thickness * 0.3, bevelSize: thickness * 0.5, bevelSegments: 3, curveSegments: 10 });
  g.translate(0, 0, -thickness * 0.2);
  // Shape y becomes z (sideways), extrusion becomes vertical.
  g.rotateX(Math.PI / 2);
  topUV(g);
  g.computeVertexNormals();
  return g;
}

export interface TurtleRig {
  group: THREE.Group;
  flippers: THREE.Object3D[];
  head: THREE.Object3D;
}

export function buildTurtle(): TurtleRig {
  const g = new THREE.Group();
  // Carapace: a low dome, a little narrower at the back, with the scute pattern mapped from above.
  const shellGeo = new THREE.SphereGeometry(0.5, 48, 18, 0, Math.PI * 2, 0, Math.PI / 2);
  const sp = shellGeo.attributes.position;
  for (let i = 0; i < sp.count; i++) {
    const x = sp.getX(i);
    const y = sp.getY(i);
    const z = sp.getZ(i);
    const rear = Math.max(0, -x / 0.5);
    // Flatter crown, a slight keel down the middle, and a tapered rear.
    sp.setXYZ(i, x, Math.pow(Math.max(0, y) / 0.5, 0.8) * 0.5 * 0.34 + Math.max(0, 0.02 - Math.abs(z) * 0.06), z * 0.82 * (1 - 0.16 * rear * rear));
  }
  topUV(shellGeo);
  shellGeo.computeVertexNormals();
  const shell = new THREE.Mesh(shellGeo, std('#ffffff', { map: shellSkin(), roughness: 0.5 }));
  shell.position.y = 0.02;
  g.add(shell);
  // Rim of the shell and the pale underside (plastron).
  const plastron = new THREE.Mesh(new THREE.SphereGeometry(0.47, 32, 12), std('#e1d2a2', { roughness: 0.7 }));
  plastron.scale.set(1, 0.12, 0.74);
  plastron.position.y = 0.0;
  g.add(plastron);
  const skinTex = scaleSkin();
  const skin = std('#ffffff', { map: skinTex, roughness: 0.75 });
  // Head: blunt and rounded, on a short neck.
  const head = new THREE.Group();
  const skullGeo = new THREE.SphereGeometry(0.1, 24, 16);
  const kp = skullGeo.attributes.position;
  for (let i = 0; i < kp.count; i++) {
    const x = kp.getX(i);
    // Taper toward a short, rounded snout.
    const k = x > 0 ? 1 - (x / 0.1) * 0.25 : 1;
    kp.setXYZ(i, x * 1.35, kp.getY(i) * 0.82 * k, kp.getZ(i) * 0.92 * k);
  }
  skullGeo.computeVertexNormals();
  const skull = new THREE.Mesh(skullGeo, skin);
  head.add(skull);
  // A darker beak line along the mouth.
  const mouth = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.006, 6, 20, Math.PI * 0.6), std('#3b3020'));
  mouth.rotation.set(Math.PI / 2, 0, -Math.PI * 0.3);
  mouth.position.set(0.03, -0.035, 0);
  head.add(mouth);
  eyes(head, 0.07, 0.025, 0.06, 0.017, '#6b4a22');
  head.position.set(0.58, 0.05, 0);
  g.add(head);
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.082, 0.18, 16), skin);
  neck.rotation.z = Math.PI / 2;
  neck.position.set(0.47, 0.035, 0);
  g.add(neck);
  // Flippers: long, swept-back front flippers and short, rounded rear ones.
  const flippers: THREE.Object3D[] = [];
  const front: [number, number][] = [[0.06, 0], [0.06, 0.1], [-0.02, 0.32], [-0.18, 0.56], [-0.25, 0.54], [-0.15, 0.3], [-0.07, 0.07]];
  const rear: [number, number][] = [[0.02, 0], [0.01, 0.07], [-0.07, 0.16], [-0.15, 0.17], [-0.16, 0.09], [-0.09, 0.01]];
  for (const [x, z, outline, side] of [
    [0.24, 0.3, front, 1],
    [0.24, -0.3, front, -1],
    [-0.32, 0.24, rear, 1],
    [-0.32, -0.24, rear, -1],
  ] as const) {
    const pivot = new THREE.Group();
    pivot.position.set(x, 0.015, z);
    const fl = new THREE.Mesh(paddle(outline.map(([px, pz]) => [px, pz * side] as [number, number]), 0.035), skin);
    pivot.add(fl);
    g.add(pivot);
    flippers.push(pivot);
  }
  return { group: g, flippers, head };
}

// ── Queen conch ──────────────────────────────────────────────────────────────

const conchSkin = () =>
  paint('conch', 256, 256, (ctx, w, h) => {
    countershade(ctx, w, h, [
      [0, '#cdb084'],
      [1, '#a98a5e'],
    ]);
    // Wavy growth bands and a periostracum (outer skin) of algae-tinged brown.
    ctx.strokeStyle = 'rgba(120,88,52,0.45)';
    for (let i = 0; i < 18; i++) {
      ctx.lineWidth = 2 + (i % 3);
      ctx.beginPath();
      for (let x = 0; x <= w; x += 8) ctx.lineTo(x, i * (h / 18) + Math.sin(x * 0.08 + i) * 3);
      ctx.stroke();
    }
    blotches(ctx, w, h, 31, 18, 8, 22, 'rgba(110,124,64,1)', 0.35);
    grain(ctx, w, h, 33, 0.2);
  });

export function buildConch(): THREE.Group {
  const g = new THREE.Group();
  const shellMat = std('#ffffff', { map: conchSkin(), roughness: 0.7 });
  const algaeMat = std('#7d8a47', { roughness: 0.9 });
  // Body whorl and stepped spire as one lathe, lying on its side.
  const profile: THREE.Vector2[] = [];
  const n = 26;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    // Wide body whorl tapering to a stepped, pointed spire.
    const r = t < 0.55 ? 0.11 * Math.sin((t / 0.55) * Math.PI * 0.5 + 0.35) : 0.11 * (1 - (t - 0.55) / 0.45) * (0.9 + 0.1 * Math.cos(t * 40));
    profile.push(new THREE.Vector2(Math.max(0.002, r), t * 0.3 - 0.12));
  }
  const body = new THREE.Mesh(new THREE.LatheGeometry(profile, 28), shellMat);
  body.rotation.z = Math.PI / 2 + 0.15;
  body.scale.set(1, 1, 0.85);
  g.add(body);
  // A crown of knobs on the shoulder of each whorl.
  for (let i = 0; i < 9; i++) {
    const t = i / 9;
    const knob = new THREE.Mesh(new THREE.ConeGeometry(0.016, 0.045, 8), i % 3 === 0 ? algaeMat : shellMat);
    const a = t * Math.PI * 2.5;
    const rad = 0.085 * (1 - t * 0.5);
    knob.position.set(-0.03 - t * 0.09, Math.cos(a) * rad, Math.sin(a) * rad);
    knob.lookAt(knob.position.clone().multiplyScalar(2).setX(knob.position.x));
    knob.rotateX(Math.PI / 2);
    g.add(knob);
  }
  // The flared, glossy pink lip: a curved sheet rather than a flat cut-out.
  const lipGeo = new THREE.SphereGeometry(0.15, 20, 12, 0, Math.PI * 0.75, Math.PI * 0.2, Math.PI * 0.45);
  const lip = new THREE.Mesh(lipGeo, std('#f2a3a0', { side: THREE.DoubleSide, roughness: 0.2, emissive: '#3a1010' }));
  lip.scale.set(1, 0.45, 1);
  lip.rotation.set(0, Math.PI * 0.15, 0);
  lip.position.set(0.0, -0.03, 0.0);
  g.add(lip);
  return g;
}

// ── Elkhorn coral ────────────────────────────────────────────────────────────

export interface CoralColony {
  group: THREE.Group;
  /** Branches removed in the "fewer hiding places" example. */
  removable: THREE.Mesh | null;
  rubble: THREE.Mesh | null;
}

const ELK_BASE = new THREE.Color('#7e5219');
const ELK_MID = new THREE.Color('#c08a3a');
const ELK_TIP = new THREE.Color('#f0e2bb');

/**
 * One flattened, antler-like branch: an elliptical cross-section that widens
 * toward the tip (palmate), stays thin top to bottom, curves gently upward and
 * ends in a rounded, pale growing edge.
 */
function branch(r: Rand, from: THREE.Vector3, dir: THREE.Vector3, len: number, radius: number, base: number, tip: number, widen = 1.6) {
  const d = dir.clone().normalize();
  const up = new THREE.Vector3(0, 1, 0);
  const bend = range(r, 0.05, 0.18);
  const curve = new THREE.CatmullRomCurve3([
    from.clone(),
    from.clone().addScaledVector(d, len * 0.35),
    from.clone().addScaledVector(d, len * 0.7).addScaledVector(up, len * bend * 0.6),
    from.clone().addScaledVector(d, len).addScaledVector(up, len * bend),
  ]);
  const S = 14;
  const R = 16;
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const c = new THREE.Color();
  for (let i = 0; i <= S; i++) {
    const t = i / S;
    const p = curve.getPointAt(t);
    const T = curve.getTangentAt(t);
    // Flat side faces the light: width runs horizontally, thickness vertically.
    let side = new THREE.Vector3().crossVectors(T, up);
    if (side.lengthSq() < 1e-4) side = new THREE.Vector3(1, 0, 0);
    side.normalize();
    const N = new THREE.Vector3().crossVectors(side, T).normalize();
    const cap = t > 0.82 ? Math.sqrt(Math.max(0, 1 - ((t - 0.82) / 0.18) ** 2)) : 1;
    const w = radius * (1 + (widen - 1) * Math.pow(t, 0.9)) * (0.85 + 0.15 * Math.sin(t * 7 + r())) * Math.max(cap, 0.05);
    const h = radius * 0.55 * (1 - 0.45 * t) * Math.max(cap, 0.05);
    for (let j = 0; j <= R; j++) {
      const a = (j / R) * Math.PI * 2;
      const ca = Math.cos(a);
      const v = p.clone().addScaledVector(side, ca * w).addScaledVector(N, Math.sin(a) * h);
      pos.push(v.x, v.y, v.z);
      // Darker at the base, golden along the branch, a pale growing rim at the tip and edges.
      const along = base + (tip - base) * t;
      c.copy(ELK_BASE).lerp(ELK_MID, Math.min(1, along * 1.6));
      const rim = Math.max(0, Math.abs(ca) - 0.75) * 4 * Math.max(0, t - 0.4) + Math.max(0, t - 0.8) * 3;
      c.lerp(ELK_TIP, Math.min(0.85, rim * tip));
      col.push(c.r, c.g, c.b);
    }
  }
  for (let i = 0; i < S; i++)
    for (let j = 0; j < R; j++) {
      const a = i * (R + 1) + j;
      const b = a + R + 1;
      idx.push(a, a + 1, b, b, a + 1, b + 1);
    }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Array((pos.length / 3) * 2).fill(0), 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return { geo, end: curve.getPointAt(0.92), dir: curve.getTangentAt(0.92) };
}

/**
 * An elkhorn coral colony: a stout trunk with broad, flattened branches that
 * spread outward and up, each splitting into flat lobes like a moose's antler.
 * With `split`, half of the branches are kept in a separate mesh so the
 * shelter comparison can remove them.
 */
export function buildElkhorn(seed: number, scale = 1, split = false): CoralColony {
  const r = rng(seed);
  const kept: THREE.BufferGeometry[] = [];
  const removable: THREE.BufferGeometry[] = [];
  const trunk = branch(r, new THREE.Vector3(0, -0.05, 0), new THREE.Vector3(0.05, 1, 0), 0.52 * scale, 0.16 * scale, 0, 0.15, 1.3);
  kept.push(trunk.geo);
  const trunkTop = new THREE.Vector3(0, 0.42 * scale, 0);
  const primaries = 6;
  for (let i = 0; i < primaries; i++) {
    const a = (i / primaries) * Math.PI * 2 + range(r, -0.3, 0.3);
    const tilt = range(r, 0.3, 0.6);
    const dir = new THREE.Vector3(Math.cos(a) * Math.cos(tilt), Math.sin(tilt), Math.sin(a) * Math.cos(tilt));
    const len = range(r, 0.7, 1.0) * scale;
    const bucket = split && i % 2 === 1 ? removable : kept;
    const main = branch(r, trunkTop, dir, len, 0.1 * scale, 0.15, 0.55, 1.9);
    bucket.push(main.geo);
    // The flat end splits into two or three lobes.
    const lobes = r() > 0.5 ? 3 : 2;
    for (let k = 0; k < lobes; k++) {
      const spread = (k - (lobes - 1) / 2) * range(r, 0.45, 0.7);
      const d2 = main.dir.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), spread);
      d2.y = Math.max(0.12, d2.y + range(r, -0.05, 0.25));
      bucket.push(branch(r, main.end, d2, range(r, 0.32, 0.55) * scale, 0.11 * scale, 0.55, 1, 1.5).geo);
    }
  }
  // A little self-light so the shaded undersides of the flat branches stay readable.
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, emissive: '#4a3214', emissiveIntensity: 0.55 });
  const group = new THREE.Group();
  const keptMesh = new THREE.Mesh(mergeGeometries(kept), mat);
  keptMesh.castShadow = true;
  group.add(keptMesh);
  let removableMesh: THREE.Mesh | null = null;
  let rubbleMesh: THREE.Mesh | null = null;
  if (removable.length) {
    removableMesh = new THREE.Mesh(mergeGeometries(removable), mat);
    removableMesh.castShadow = true;
    group.add(removableMesh);
    const pieces: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 7; i++) {
      const a = range(r, 0, Math.PI * 2);
      const from = new THREE.Vector3(Math.cos(a) * range(r, 0.5, 1.3), 0.03, Math.sin(a) * range(r, 0.5, 1.3));
      pieces.push(branch(r, from, new THREE.Vector3(Math.cos(a + 1.3), 0.02, Math.sin(a + 1.3)), range(r, 0.25, 0.45), 0.06, 0.2, 0.6, 1.4).geo);
    }
    rubbleMesh = new THREE.Mesh(mergeGeometries(pieces), new THREE.MeshStandardMaterial({ color: '#a89f8a', roughness: 1 }));
    rubbleMesh.visible = false;
    group.add(rubbleMesh);
  }
  for (const geo of [...kept, ...removable]) geo.dispose();
  return { group, removable: removableMesh, rubble: rubbleMesh };
}
