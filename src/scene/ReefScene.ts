/**
 * Environment renderer: builds the composite reef, frames fixed guided
 * viewpoints, handles selection and highlights, and exposes quality and motion
 * controls. It knows nothing about lesson rules — the app tells it what to show.
 */
import * as THREE from 'three';
import type { HabitatId } from '../content/types.ts';
import { AmbientLife } from './ambientLife.ts';
import { OCEAN_VIEWS, OpenOcean } from './openOcean3d.ts';
import { DEEP_VIEWS, DeepSea, daylightAt } from './deepSea3d.ts';
import { buildEnvironment, reefLift, terrainHeight, type Environment } from './environment.ts';
import { buildReefGarden } from './reefGarden.ts';
import { buildBarracuda, buildConch, buildElkhorn, buildParrotfish, buildSmallFish, buildTurtle, type CoralColony, type FishRig, type TurtleRig } from './organisms.ts';
import {
  buildBlueTangs,
  buildCushionStar,
  buildEagleRay,
  buildGreenMoray,
  buildHermitCrab,
  buildNurseShark,
  buildOctopus,
  buildSeaCucumber,
  buildSeaUrchin,
  buildSergeantMajors,
  buildSpinyLobster,
  buildStingray,
  type SpotterModel,
} from './spotters.ts';
import { buildLitter, buildSargassum, LITTER_PLACES, type LitterKind } from './changing3d.ts';
import { disposeSkins, setSkinAnisotropy } from './skins.ts';
import { loadReefTextures, texturize, type ReefTextures } from './textures.ts';
import { disposeTree, sharedTime, sunlight, tagOrganism } from './util.ts';

/** The algae-covered side of the rock where the parrotfish grazes. */
const GRAZE_ROCK = { x: -12.95, z: 0.8, radius: 0.3 };
/** Where the barracuda pauses, side-on to the camera, while its card is open. */
const BARRACUDA_HOLD = new THREE.Vector3(-15.0, 1.5, -0.6);

export type Viewpoint = HabitatId | 'shelter' | 'blue' | 'raft' | 'spit' | 'sunlight' | 'twilight' | 'midnight';
export type Quality = 'high' | 'low';

interface View {
  position: THREE.Vector3;
  target: THREE.Vector3;
}

const VIEWS: Record<Viewpoint, View> = {
  reef: { position: new THREE.Vector3(-15.2, 2.7, 7.6), target: new THREE.Vector3(-15.2, 0.8, -0.6) },
  seagrass: { position: new THREE.Vector3(4.6, 1.9, 4.6), target: new THREE.Vector3(4.0, 0.45, 0.2) },
  sand: { position: new THREE.Vector3(18.5, 1.25, 3.2), target: new THREE.Vector3(17.7, 0.15, 0.9) },
  shelter: { position: new THREE.Vector3(-18.1, 1.5, 4.3), target: new THREE.Vector3(-18.0, 0.6, 0.4) },
  // Expedition 3: out past the reef's front edge, in open water.
  ...OCEAN_VIEWS,
  // Expedition 4: straight down from the open water, zone by zone.
  ...DEEP_VIEWS,
};

/** Open-ocean animals that move as schools or sit in a world-placed group: no squash-and-stretch on tap. */
const NO_BOUNCE = new Set(['small-fish', 'cubera-snapper', 'young-fish', 'sargassum-raft', 'lanternfish', 'phytoplankton-cloud', 'marine-snow']);

export interface SceneOptions {
  quality: Quality;
  ambientMotion: boolean;
  instantCamera: boolean;
  onSelect: (id: string) => void;
  onProgress?: (fraction: number, label: string) => void;
  onContextLost?: () => void;
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

export function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas');
    // three.js needs WebGL 2; older boards with only WebGL 1 get the illustrations instead.
    return !!(window.WebGL2RenderingContext && c.getContext('webgl2'));
  } catch {
    return false;
  }
}

export class ReefScene {
  readonly canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.05, 400);
  private clock = new THREE.Timer();
  private env!: Environment;
  /** The main object for each tappable id (framing, ring); `instances` holds every copy (e.g. all sea fans). */
  private organisms = new Map<string, THREE.Object3D>();
  private instances = new Map<string, THREE.Object3D[]>();
  private pickables: THREE.Object3D[] = [];
  private spotterModels = new Map<string, SpotterModel>();
  private eagleRay: SpotterModel | null = null;
  /** Tap reactions in progress: elapsed seconds and total length. */
  private reactions = new Map<string, { t: number; duration: number }>();
  private hintId: string | null = null;
  /** Name tags over the creatures: DOM buttons positioned from the 3D scene each frame. */
  private labelLayer: HTMLDivElement | null = null;
  private labelItems: { id: string; el: HTMLButtonElement; obj: THREE.Object3D; offset: THREE.Vector3 }[] = [];
  /** All tags at once, or only the creature under the pointer and the selected one. */
  private labelsAlways = false;
  private labelKey = '';
  private labelVec = new THREE.Vector3();
  /** The first dive's cue: a pulse on one animal, with a word or two beside it (see lesson/firstDive.ts). */
  private beacon: { key: string; id: string; el: HTMLButtonElement; obj: THREE.Object3D; local: THREE.Vector3 } | null = null;
  private ring!: THREE.Mesh;
  private hoverId: string | null = null;
  private selectedId: string | null = null;
  private raf = 0;
  private time = 0;
  private opts: SceneOptions;
  private dirLight!: THREE.DirectionalLight;
  private hemiLight!: THREE.HemisphereLight;
  /** Expedition 2: sargassum mats (0 → 1 as they drift in) and tappable trash. */
  private sargassum: ReturnType<typeof buildSargassum> | null = null;
  private sargT = 0;
  private sargTarget = 0;
  private litter = new Map<string, { holder: THREE.Group; base: THREE.Vector3; free: boolean; active: boolean; cleanT: number | null }>();
  private camFrom: View = { position: new THREE.Vector3(), target: new THREE.Vector3() };
  private camTo: View = VIEWS.reef;
  private camT = 1;
  private currentTarget = VIEWS.reef.target.clone();
  private parrot!: FishRig;
  private barracuda!: FishRig;
  private smallFish!: FishRig;
  private turtle!: TurtleRig;
  private focusColony!: CoralColony;
  private shelterView: 'before' | 'after' | null = null;
  private fishFrom = new THREE.Vector3();
  private fishTo = new THREE.Vector3(-17.55, 0.62, 0.15);
  private fishT = 1;
  private fishHome = new THREE.Vector3(-17.55, 0.62, 0.15);
  private shelterMarker!: THREE.Mesh;
  private resizeObserver: ResizeObserver;
  private frames = 0;
  private fpsWindowStart = performance.now();
  fps = 0;

  private container: HTMLElement;
  private tex: ReefTextures = {};
  private life: AmbientLife | null = null;
  /** Expedition 3's open water (hidden until it is needed). */
  private ocean: OpenOcean | null = null;
  /** Expedition 4: the dive through the zones, and the submarine's lights. */
  private deep: DeepSea | null = null;
  private deepOn = false;
  private deepLights = true;
  private subLight = new THREE.PointLight('#e6f6ff', 0, 0, 1);
  private backdrop: { top: THREE.Color; mid: THREE.Color; bottom: THREE.Color; base: [THREE.Color, THREE.Color, THREE.Color] } | null = null;
  private oceanT = 0;
  private oceanTarget = 0;

  constructor(container: HTMLElement, opts: SceneOptions) {
    this.container = container;
    this.opts = opts;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.canvas = this.renderer.domElement;
    this.canvas.setAttribute('aria-hidden', 'true');
    this.canvas.tabIndex = -1;
    container.appendChild(this.canvas);
    this.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.opts.onContextLost?.();
    });
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
  }

  async build() {
    const progress = this.opts.onProgress ?? (() => {});
    progress(0.05, 'Filling the water…');
    await nextFrame();
    this.scene.fog = new THREE.FogExp2('#2b93a8', 0.045);
    this.hemiLight = new THREE.HemisphereLight('#c8f6ff', '#3c6a5c', 1.5);
    this.scene.add(this.hemiLight);
    this.dirLight = new THREE.DirectionalLight('#fff3d6', 2.4);
    this.dirLight.position.set(-6, 14, 6);
    this.dirLight.target.position.set(-2, 0, -1);
    this.dirLight.shadow.mapSize.set(2048, 2048);
    const sc = this.dirLight.shadow.camera;
    sc.left = -28;
    sc.right = 28;
    sc.top = 12;
    sc.bottom = -12;
    sc.near = 1;
    sc.far = 40;
    this.dirLight.shadow.bias = -0.0008;
    this.scene.add(this.dirLight, this.dirLight.target);

    setSkinAnisotropy(this.renderer.capabilities.getMaxAnisotropy());
    progress(0.12, 'Painting the sand and rocks…');
    this.tex = await loadReefTextures(this.renderer);
    progress(0.2, 'Shaping the seafloor…');
    await nextFrame();
    // Keep seagrass clear around the turtle, sea star and sea cucumber so children can see them.
    this.env = buildEnvironment([
      { x: 4, z: 0.3, r: 1.1 },
      { x: 2.85, z: 1.35, r: 0.45 },
      { x: 5.3, z: 1.65, r: 0.45 },
    ], this.tex);
    this.scene.add(this.env.root);

    progress(0.55, 'Growing the coral…');
    await nextFrame();
    this.buildOrganisms();

    progress(0.85, 'Waking up the reef…');
    await nextFrame();
    this.applyQuality(this.opts.quality);
    this.setViewpoint('reef', true);
    this.resize();
    this.renderer.compile(this.scene, this.camera);
    progress(1, 'Ready');
    this.loop();
  }

  private place(obj: THREE.Object3D, x: number, z: number, lift: number) {
    obj.position.set(x, terrainHeight(x, z) + lift, z);
  }

  private register(id: string, obj: THREE.Object3D, others: THREE.Object3D[] = []) {
    const all = [obj, ...others];
    all.forEach((o) => tagOrganism(o, id));
    this.organisms.set(id, obj);
    this.instances.set(id, all);
    this.pickables.push(...all);
  }

  /** An invisible, generous tap target so small animals are easy to hit with a finger. */
  private addTapArea(holder: THREE.Object3D, radius: number, y = 0.1) {
    const area = new THREE.Mesh(new THREE.SphereGeometry(radius, 10, 8), new THREE.MeshBasicMaterial({ visible: false }));
    area.position.y = y;
    holder.add(area);
  }

  private addSpotter(id: string, model: SpotterModel, x: number, z: number, opts: { lift?: number; yaw?: number; tap?: number; tapY?: number; free?: boolean } = {}) {
    const holder = new THREE.Group();
    holder.add(model.group);
    if (opts.free) holder.position.set(x, opts.lift ?? 0, z);
    else this.place(holder, x, z, opts.lift ?? 0);
    holder.rotation.y = opts.yaw ?? 0;
    this.addTapArea(holder, opts.tap ?? 0.3, opts.tapY ?? 0.1);
    this.scene.add(holder);
    this.spotterModels.set(id, model);
    this.register(id, holder);
    return holder;
  }

  private buildSpotters() {
    // Reef: things that were already in the scene become tappable…
    this.register('brain-coral', this.env.boulders[0], this.env.boulders.slice(1));
    this.register('sea-fan', this.env.fans[0], this.env.fans.slice(1));
    this.register('tube-sponge', this.env.sponges[0], this.env.sponges.slice(1));
    // …plus new animals placed where the reef stop can see them.
    this.addSpotter('nurse-shark', buildNurseShark(), -14.6, 2.3, { lift: 0.1, yaw: 0.25, tap: 0.6 });
    this.addSpotter('spiny-lobster', buildSpinyLobster(), -13.35, 1.05, { lift: 0.04, yaw: -2.3, tap: 0.32 });
    this.addSpotter('sea-urchin', buildSeaUrchin(), -16.35, 1.55, { tap: 0.3 });
    this.addSpotter('green-moray', buildGreenMoray(), -11.95, -0.39, { tap: 0.3, tapY: 0.2 });
    this.addSpotter('reef-octopus', buildOctopus(), -15.15, 0.65, { yaw: 0.6, tap: 0.33 });
    this.addSpotter('blue-tang', buildBlueTangs(), -13.4, -1.0, { lift: 1.35, free: true, tap: 0.75, tapY: 0.05 });
    this.addSpotter('sergeant-major', buildSergeantMajors(), -18.7, -0.2, { lift: 1.35, free: true, tap: 0.6, tapY: 0.05 });
    // Seagrass meadow.
    this.eagleRay = buildEagleRay();
    this.addSpotter('eagle-ray', this.eagleRay, 4.9, -1.1, { lift: 1.35, free: true, tap: 1.1, tapY: 0 });
    this.addSpotter('cushion-star', buildCushionStar(), 2.85, 1.35, { tap: 0.32 });
    this.addSpotter('sea-cucumber', buildSeaCucumber(), 5.3, 1.65, { yaw: 0.4, tap: 0.32 });
    // Sandy seabed.
    this.addSpotter('southern-stingray', buildStingray('#d6c79c'), 18.6, -0.02, { yaw: 0.5, tap: 0.45, tapY: 0.03 });
    const crab = buildHermitCrab();
    crab.group.scale.setScalar(1.6);
    this.addSpotter('hermit-crab', crab, 16.85, 1.55, { yaw: -0.6, tap: 0.25 });
  }

  /** Coral cover on the reef's rock framework, kept clear of every tappable animal; and life in the distance. */
  private buildGarden() {
    const clear = [
      { x: -17.6, z: -0.2, r: 1.5 },
      { x: -15.1, z: -1.6, r: 1.1 },
      { x: -19.6, z: -2.4, r: 1.3 },
      { x: -13.4, z: 0.4, r: 0.9 },
      { x: GRAZE_ROCK.x, z: GRAZE_ROCK.z, r: 0.7 },
      { x: this.fishHome.x, z: this.fishHome.z, r: 0.6 },
      { x: this.env.shelterElsewhere.x, z: this.env.shelterElsewhere.z, r: 0.6 },
      ...[...this.organisms.values(), ...this.env.boulders, ...this.env.fans, ...this.env.sponges].map((o) => ({ x: o.position.x, z: o.position.z, r: 0.55 })),
      ...[...this.litter.values()].map((l) => ({ x: l.base.x, z: l.base.z, r: 0.45 })),
    ];
    this.scene.add(buildReefGarden(this.tex, clear, this.opts.quality === 'low'));
    this.life = new AmbientLife(this.opts.quality === 'low');
    this.scene.add(this.life.group);
  }

  /** Expedition 3's open water, with its animals registered as tappable like the reef's. */
  private buildOpenOcean() {
    this.ocean = new OpenOcean(this.tex, this.opts.quality === 'low');
    this.scene.add(this.ocean.group);
    for (const t of this.ocean.tappables) {
      if (t.tap && t.main.position.lengthSq() > 0) this.addTapArea(t.main, t.tap, 0);
      this.register(t.id, t.main, t.others ?? []);
    }
  }

  /**
   * Out in the open ocean: shows the open-water world and deepens the water's
   * colour. The reef stays where it is, so the camera swims from one to the other.
   */
  setOpenOcean(on: boolean) {
    this.oceanTarget = on ? 1 : 0;
    if (on) this.ocean?.setVisible(true);
    if (this.opts.instantCamera) this.applyOcean((this.oceanT = this.oceanTarget));
  }

  private applyOcean(f: number) {
    if (f === 0) this.ocean?.setVisible(false);
    // Sargassum dimming (Expedition 2) and open water never run together, so each sets the fog alone.
    if (this.sargT > 0) return;
    const fog = this.scene.fog as THREE.FogExp2;
    fog.color.set('#2b93a8').lerp(new THREE.Color('#14597a'), f);
    fog.density = 0.045 + 0.012 * f;
  }

  /** Expedition 4's deep column, with its animals registered as tappable. */
  private buildDeep() {
    this.deep = new DeepSea(this.opts.quality === 'low');
    this.scene.add(this.deep.group);
    for (const t of this.deep.tappables) {
      if (t.tap && t.main.position.lengthSq() > 0) this.addTapArea(t.main, t.tap, 0);
      this.register(t.id, t.main, t.others ?? []);
    }
    this.scene.add(this.subLight);
    const bd = this.scene.getObjectByName('backdrop') as THREE.Mesh | undefined;
    const u = (bd?.material as THREE.ShaderMaterial | undefined)?.uniforms;
    if (u) this.backdrop = { top: u.top.value, mid: u.mid.value, bottom: u.bottom.value, base: [u.top.value.clone(), u.mid.value.clone(), u.bottom.value.clone()] };
  }

  /**
   * Into the deep: the deep column shows, and from then on the water, the
   * light and the backdrop darken with the camera's depth. Off restores them.
   */
  setDeep(on: boolean) {
    if (on === this.deepOn) return;
    this.deepOn = on;
    this.deep?.setVisible(on);
    if (!on) {
      this.applyDeep(1);
      this.subLight.intensity = 0;
      this.applyOcean(this.oceanT);
    }
  }

  /** Our submarine's lights: on, they light up the animals; off, only the animals' own light shows. */
  setDeepLights(on: boolean) {
    this.deepLights = on;
  }

  private applyDeep(light: number) {
    const fog = this.scene.fog as THREE.FogExp2;
    const sun = new THREE.Color('#14597a');
    const dim = new THREE.Color('#082a4a');
    const dark = new THREE.Color('#010308');
    if (light > 0.17) fog.color.copy(dim).lerp(sun, (light - 0.17) / 0.83);
    else fog.color.copy(dark).lerp(dim, Math.pow(light / 0.17, 0.6));
    fog.density = 0.057 + 0.01 * (1 - light);
    this.hemiLight.intensity = 1.5 * Math.pow(light, 0.7);
    this.dirLight.intensity = 2.4 * light;
    if (this.backdrop) {
      const [top, mid, bottom] = this.backdrop.base;
      // The twilight zone keeps a deep blue glow overhead; only the midnight zone goes black.
      const k = Math.pow(light, 0.45);
      this.backdrop.top.copy(dark).lerp(top, k);
      this.backdrop.mid.copy(dark).lerp(mid, k);
      this.backdrop.bottom.copy(dark).lerp(bottom, k);
    }
    // The submarine's lamp matters only where the sunlight has gone.
    this.subLight.intensity = this.deepLights ? 14 * (1 - light) : 0;
    this.deep?.setLit(this.deepLights ? 1 : Math.min(1, light * 3));
    this.subLight.position.copy(this.camera.position);
  }

  /** Where the class is in the open water; `closeShark` brings the whale shark near for feeding. */
  setOceanStop(stop: 'blue' | 'raft' | 'spit', closeShark = false) {
    this.ocean?.setStop(stop, closeShark);
  }

  /** Gladden Spit: the snappers spawn and the whale sharks come in to feed. */
  setSpawning(on: boolean) {
    this.ocean?.setSpawning(on, this.opts.instantCamera);
  }

  /** The class offered the whale shark food (or something that isn't). */
  feedWhaleShark(food: boolean) {
    this.ocean?.feed(food);
  }

  /** Expedition 2 layers. Built hidden; the app turns them on for The Changing Reef. */
  private buildChanging() {
    this.sargassum = buildSargassum();
    this.sargassum.setAmount(0);
    this.scene.add(this.sargassum.group);
    const kinds: LitterKind[] = ['bag', 'bottle', 'net', 'line', 'bottle', 'bag', 'bottle', 'line', 'bag', 'bottle', 'bag', 'line'];
    kinds.forEach((kind, i) => {
      const id = `litter-${i + 1}`;
      const at = LITTER_PLACES[id];
      const holder = new THREE.Group();
      const model = buildLitter(kind, 300 + i);
      // Bags on the seabed lie flatter than floating ones.
      if (kind === 'bag' && !at.free) model.children[0].rotation.x = -1.42;
      holder.add(model);
      if (at.free) holder.position.set(at.x, at.lift, at.z);
      else this.place(holder, at.x, at.z, at.lift);
      holder.rotation.y = at.yaw;
      this.addTapArea(holder, kind === 'net' ? 0.5 : 0.34, 0.08);
      holder.visible = false;
      tagOrganism(holder, id);
      this.scene.add(holder);
      this.litter.set(id, { holder, base: holder.position.clone(), free: !!at.free, active: false, cleanT: null });
    });
  }

  /** Thick sargassum mats overhead: less light reaches the reef. */
  setSargassum(on: boolean) {
    this.sargTarget = on ? 1 : 0;
    if (this.opts.instantCamera) this.applySargassum((this.sargT = this.sargTarget));
  }

  private applySargassum(f: number) {
    this.sargassum?.setAmount(f);
    this.dirLight.intensity = 2.4 * (1 - 0.62 * f);
    this.hemiLight.intensity = 1.5 * (1 - 0.45 * f);
    const fog = this.scene.fog as THREE.FogExp2;
    fog.color.set('#2b93a8').lerp(new THREE.Color('#2a5f57'), f);
    fog.density = 0.045 + 0.02 * f;
    sunlight.value = 1 - 0.8 * f;
  }

  /**
   * Which pieces of trash are still in the water (null hides them all).
   * A piece that disappears from the list floats up and away.
   */
  setLitter(remaining: string[] | null) {
    for (const [id, l] of this.litter) {
      const show = remaining !== null && remaining.includes(id);
      if (show) {
        l.active = true;
        l.cleanT = null;
        l.holder.visible = true;
        l.holder.scale.setScalar(1);
        l.holder.position.copy(l.base);
      } else if (l.active && remaining !== null && !this.opts.instantCamera) {
        l.active = false;
        l.cleanT = 0;
      } else {
        l.active = false;
        l.cleanT = null;
        l.holder.visible = false;
      }
    }
  }

  /** Objects that bounce on tap. The coral thicket group spans the reef, so only its main colony bounces. */
  private bouncers(id: string): THREE.Object3D[] {
    if (NO_BOUNCE.has(id)) return [];
    return id === 'elkhorn-coral' ? [this.focusColony.group] : (this.instances.get(id) ?? []);
  }

  /** A short "hello" wiggle when tapped. */
  react(id: string) {
    this.reactions.set(id, { t: 0, duration: 1.1 });
  }

  /** Points out an animal for a few seconds: it wiggles and a ring appears around it. */
  hint(id: string | null) {
    this.hintId = id;
    if (id) this.reactions.set(id, { t: 0, duration: 3.3 });
    this.updateHighlights();
  }

  private buildOrganisms() {
    // Elkhorn thicket: the focus colony (used in the shelter comparison) plus companions.
    const coral = new THREE.Group();
    this.focusColony = buildElkhorn(21, 1.05, true);
    this.place(this.focusColony.group, -17.6, -0.2, -0.05);
    coral.add(this.focusColony.group);
    for (const [seed, x, z, s, ry] of [
      [31, -15.1, -1.6, 0.9, 1.1],
      [44, -19.6, -2.4, 1.15, 2.2],
      [57, -13.4, 0.4, 0.7, 0.4],
    ] as const) {
      const colony = buildElkhorn(seed, s);
      this.place(colony.group, x, z, -0.05);
      colony.group.rotation.y = ry;
      coral.add(colony.group);
    }
    // Fine corallite pores over the branches; each colony keeps its own colour.
    texturize(coral, this.tex.coral, this.tex.coralN, 3, 1.2);
    this.register('elkhorn-coral', coral);
    this.scene.add(coral);

    this.parrot = buildParrotfish(this.tex.parrot);
    this.grazeTarget.set(GRAZE_ROCK.x + GRAZE_ROCK.radius + 0.02, terrainHeight(GRAZE_ROCK.x, GRAZE_ROCK.z) + 0.1, GRAZE_ROCK.z);
    this.placeParrot(0.25, 0);
    this.register('stoplight-parrotfish', this.parrot.group);
    this.scene.add(this.parrot.group);
    // Algae growing on the rock face where the parrotfish feeds.
    const algae = new THREE.MeshStandardMaterial({ color: '#5f7a2e', roughness: 0.9 });
    for (let i = 0; i < 9; i++) {
      const blob = new THREE.Mesh(new THREE.SphereGeometry(0.035 + (i % 3) * 0.008, 8, 6), algae);
      blob.scale.set(0.5, 1, 1.2);
      blob.position.set(this.grazeTarget.x - 0.03 + (i % 2) * 0.012, this.grazeTarget.y - 0.06 + (i % 4) * 0.035, this.grazeTarget.z - 0.12 + i * 0.03);
      this.scene.add(blob);
    }

    this.barracuda = buildBarracuda();
    this.barracuda.group.position.set(-12.8, 2.1, -2.2);
    this.register('great-barracuda', this.barracuda.group);
    this.scene.add(this.barracuda.group);

    this.turtle = buildTurtle();
    this.place(this.turtle.group, 4, 0.3, 0.22);
    this.turtle.group.rotation.y = 0.5;
    this.register('green-sea-turtle', this.turtle.group);
    this.scene.add(this.turtle.group);

    const conch = buildConch();
    this.place(conch, 17.6, 0.9, 0.07);
    this.conchPosition.copy(conch.position);
    conch.rotation.y = 2.4;
    this.register('queen-conch', conch);
    this.scene.add(conch);

    // The small, unprofiled reef fish used in the shelter comparison (not selectable).
    // Its hiding place moves up with the rock the coral grows on.
    this.fishHome.y += reefLift(this.fishHome.x, this.fishHome.z);
    this.fishTo.copy(this.fishHome);
    this.smallFish = buildSmallFish();
    this.smallFish.group.position.copy(this.fishHome);
    this.smallFish.group.rotation.y = -0.4;
    this.scene.add(this.smallFish.group);

    this.shelterMarker = new THREE.Mesh(
      new THREE.TorusGeometry(0.16, 0.012, 8, 40),
      new THREE.MeshBasicMaterial({ color: '#7dffb2', transparent: true, opacity: 0.9, depthTest: false }),
    );
    this.shelterMarker.renderOrder = 10;
    this.shelterMarker.visible = false;
    this.scene.add(this.shelterMarker);

    this.ring = new THREE.Mesh(
      new THREE.TorusGeometry(1, 0.03, 8, 64),
      new THREE.MeshBasicMaterial({ color: '#ffe066', transparent: true, opacity: 0.95, depthTest: false }),
    );
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.renderOrder = 10;
    this.ring.visible = false;
    this.scene.add(this.ring);

    this.buildSpotters();
    this.buildChanging();
    this.buildGarden();
    this.buildOpenOcean();
    this.buildDeep();

    // Fine skin texture on every animal (the corals, fans and sponges have their own surfaces).
    const surfaces = new Set(['elkhorn-coral', 'brain-coral', 'sea-fan', 'tube-sponge']);
    for (const [id, list] of this.instances) if (!surfaces.has(id)) for (const obj of list) texturize(obj, this.tex.skin, this.tex.skinN, 4, 0.6);
    texturize(this.smallFish.group, this.tex.skin, this.tex.skinN, 4, 0.6);

    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !o.userData.organismId) return;
      // Small parts (eyes, teeth, fins) add draw calls to the shadow pass but no visible shadow.
      if (!m.geometry.boundingSphere) m.geometry.computeBoundingSphere();
      m.castShadow = (m.geometry.boundingSphere?.radius ?? 1) * Math.max(m.scale.x, m.scale.y, m.scale.z) > 0.07;
    });
  }

  /**
   * Close-up framings used while an organism's card is open, so the class can
   * actually see what the card asks them to observe (a beak, algae on a shell).
   */
  private closeups(): Record<string, View> {
    const g = this.grazeTarget;
    const turtle = this.turtle.group.position;
    const c = this.conchPosition;
    const h = BARRACUDA_HOLD;
    return {
      'stoplight-parrotfish': {
        position: new THREE.Vector3(g.x + 0.6, g.y + 0.3, g.z + 1.15),
        target: new THREE.Vector3(g.x + 0.25, g.y + 0.04, g.z),
      },
      'elkhorn-coral': { position: new THREE.Vector3(-17.4, 1.7 + reefLift(-17.6, -0.2), 3.5), target: new THREE.Vector3(-17.6, 0.65 + reefLift(-17.6, -0.2), -0.2) },
      'great-barracuda': { position: new THREE.Vector3(h.x + 0.3, h.y + 0.25, h.z + 2.6), target: h.clone() },
      'green-sea-turtle': {
        position: new THREE.Vector3(turtle.x + 0.9, turtle.y + 0.75, turtle.z + 1.7),
        target: new THREE.Vector3(turtle.x + 0.15, turtle.y + 0.05, turtle.z),
      },
      'blue-tang': { position: new THREE.Vector3(-13.1, 1.75, 1.1), target: new THREE.Vector3(-13.4, 1.35, -1.0) },
      'sergeant-major': { position: new THREE.Vector3(-18.4, 1.65, 1.5), target: new THREE.Vector3(-18.7, 1.35, -0.2) },
      'eagle-ray': { position: new THREE.Vector3(5.1, 1.95, 1.9), target: new THREE.Vector3(4.9, 1.35, -1.1) },
      'queen-conch': {
        position: new THREE.Vector3(c.x + 0.2, c.y + 0.42, c.z + 0.85),
        target: new THREE.Vector3(c.x, c.y + 0.03, c.z),
      },
    };
  }

  private closeupViews: Record<string, View> | null = null;
  private baseView: View = VIEWS.reef;
  private baseViewName: Viewpoint = 'reef';

  /** Frames a stop. While a card is open the close-up stays; closing the card returns here. */
  setViewpoint(view: Viewpoint, instant = this.opts.instantCamera) {
    this.baseView = VIEWS[view];
    this.baseViewName = view;
    if (this.selectedId && this.closeupFor(this.selectedId)) return;
    this.moveCamera(this.baseView, instant);
    this.canvas.dataset.view = view;
  }

  private closeupFor(id: string): View | null {
    this.closeupViews ??= this.closeups();
    const known = this.closeupViews[id];
    if (known) return known;
    // Anything else: frame its main object from the front, a little above.
    const obj = this.organisms.get(id);
    if (!obj) return null;
    const box = new THREE.Box3().setFromObject(obj);
    const c = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const d = Math.max(0.9, Math.max(size.x, size.y, size.z) * 2.2);
    const view = { position: new THREE.Vector3(c.x + d * 0.2, c.y + d * 0.4 + 0.1, c.z + d), target: c };
    this.closeupViews[id] = view;
    return view;
  }

  private moveCamera(to: View, instant: boolean) {
    if (instant) {
      this.camera.position.copy(to.position);
      this.currentTarget.copy(to.target);
      this.camera.lookAt(this.currentTarget);
      this.camTo = to;
      this.camT = 1;
      return;
    }
    this.camFrom = { position: this.camera.position.clone(), target: this.currentTarget.clone() };
    this.camTo = to;
    this.camT = 0;
  }

  setSelected(id: string | null) {
    const changed = id !== this.selectedId;
    this.selectedId = id;
    this.updateHighlights();
    if (!changed) return;
    const closeup = id ? this.closeupFor(id) : null;
    this.moveCamera(closeup ?? this.baseView, this.opts.instantCamera);
    this.canvas.dataset.view = closeup ? `closeup:${id}` : this.baseViewName;
  }

  /**
   * Shows tappable name tags for these creatures (null hides them). Each tag
   * sits just above its animal and follows it as it moves or the camera turns.
   */
  setLabels(list: { id: string; title: string; done?: boolean }[] | null, always = false) {
    const key = list ? `${always}|${list.map((l) => `${l.id}${l.done ? '+' : ''}`).join(',')}` : '';
    if (key === this.labelKey) return;
    this.labelKey = key;
    this.labelsAlways = always;
    const layer = this.ensureLabelLayer();
    for (const item of this.labelItems) item.el.remove();
    this.labelItems = [];
    for (const { id, title, done } of list ?? []) {
      const obj = id === 'elkhorn-coral' && this.focusColony ? this.focusColony.group : this.organisms.get(id);
      if (!obj) continue;
      // Anchor: the top centre of the model, kept as an offset from its origin so moving animals carry their tag.
      obj.updateWorldMatrix(true, true);
      const box = new THREE.Box3().setFromObject(obj);
      const top = new THREE.Vector3((box.min.x + box.max.x) / 2, box.max.y + 0.05, (box.min.z + box.max.z) / 2);
      const offset = top.sub(obj.getWorldPosition(new THREE.Vector3()));
      const el = document.createElement('button');
      el.type = 'button';
      el.className = `scene-label${done ? ' is-done' : ''}`;
      el.dataset.labelId = id;
      // A dot on the animal, and its name in a pill beside it (✓ once the class has met it).
      el.innerHTML = `<span class="scene-label-dot" aria-hidden="true"></span><span class="scene-label-text"></span>`;
      el.querySelector('.scene-label-text')!.textContent = done ? `${title} ✓` : title;
      // The creature list is the keyboard and screen-reader route; tags are a tap shortcut on the reef itself.
      el.setAttribute('aria-label', `${title}, in the reef`);
      el.tabIndex = -1;
      el.hidden = true;
      layer.appendChild(el);
      this.labelItems.push({ id, el, obj, offset });
    }
    this.updateLabels();
  }

  /** One layer over the canvas for name tags and the first-dive cue; taps on either select the animal. */
  private ensureLabelLayer(): HTMLDivElement {
    if (this.labelLayer) return this.labelLayer;
    const layer = document.createElement('div');
    layer.className = 'scene-labels';
    layer.addEventListener('click', (e) => {
      const tag = (e.target as HTMLElement).closest<HTMLElement>('[data-label-id]');
      if (tag?.dataset.labelId) this.opts.onSelect(tag.dataset.labelId);
    });
    this.container.appendChild(layer);
    this.labelLayer = layer;
    return layer;
  }

  /**
   * Points at one animal so a first-time visitor knows what to touch: a pulse
   * centred on the animal and a short pill beside it. With `instruction` the
   * pill is an instruction ("Tap the fish"); without, it is just the animal's
   * name. The whole cue is a tap target. null removes it.
   */
  setBeacon(cue: { id: string; text: string; instruction: boolean } | null) {
    const key = cue ? `${cue.id}|${cue.text}|${cue.instruction}` : '';
    if (key === (this.beacon?.key ?? '')) return;
    this.beacon?.el.remove();
    this.beacon = null;
    const obj = cue ? this.organisms.get(cue.id) : undefined;
    if (!cue || !obj) return;
    // Anchor: the centre of the model, kept in its local space so it stays on the animal as it swims and turns.
    obj.updateWorldMatrix(true, true);
    const centre = new THREE.Box3().setFromObject(obj).getCenter(new THREE.Vector3());
    const local = obj.worldToLocal(centre);
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `scene-beacon${cue.instruction ? ' is-instruction' : ''}`;
    el.dataset.labelId = cue.id;
    el.innerHTML = `<span class="scene-beacon-pulse" aria-hidden="true"></span><span class="scene-beacon-text"></span>`;
    el.querySelector('.scene-beacon-text')!.textContent = cue.text;
    el.setAttribute('aria-label', cue.instruction ? cue.text : `${cue.text}, in the reef`);
    el.tabIndex = -1;
    el.hidden = true;
    this.ensureLabelLayer().appendChild(el);
    this.beacon = { key, id: cue.id, el, obj, local };
    this.updateBeacon();
  }

  private updateBeacon() {
    const b = this.beacon;
    if (!b) return;
    const v = this.labelVec.copy(b.local);
    b.obj.localToWorld(v);
    v.project(this.camera);
    // Never over a close-up: by then the visitor has found something and the card is talking.
    const closeup = !!this.selectedId && !!this.closeupFor(this.selectedId);
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    const x = ((v.x + 1) / 2) * w;
    const y = ((1 - v.y) / 2) * h;
    // The canvas runs under the lesson panel: only point at an animal the visitor can actually see.
    const right = w - this.insets.right;
    const bottom = h - this.insets.bottom;
    const show = !closeup && v.z < 1 && Math.abs(v.x) < 0.96 && Math.abs(v.y) < 0.96 && x < right - 8 && y < bottom - 8;
    if (b.el.hidden === show) b.el.hidden = !show;
    if (!show) return;
    // The pulse is centred on the animal and the words sit to its right, unless they would run under
    // the panel or off the edge: then they sit to its left.
    const pulse = (b.el.firstElementChild as HTMLElement).offsetWidth;
    const full = b.el.offsetWidth;
    const flip = x - pulse / 2 + full > right - 12;
    if (b.el.classList.contains('is-flipped') !== flip) b.el.classList.toggle('is-flipped', flip);
    const left = flip ? x + pulse / 2 - full : x - pulse / 2;
    b.el.style.transform = `translate(${left}px, ${y}px) translate(0, -50%)`;
  }

  private updateLabels() {
    if (!this.labelItems.length) return;
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    // In a close-up the card is open and the framing says what it is: tags would only cover it.
    const closeup = !!this.selectedId && !!this.closeupFor(this.selectedId);
    const v = this.labelVec;
    for (const item of this.labelItems) {
      item.obj.getWorldPosition(v).add(item.offset);
      const near = v.distanceTo(this.camera.position) < 18;
      v.project(this.camera);
      const wanted = this.labelsAlways || item.id === this.hoverId || item.id === this.selectedId;
      const show = wanted && !closeup && near && v.z < 1 && Math.abs(v.x) < 1.02 && Math.abs(v.y) < 1.02;
      if (item.el.hidden === show) item.el.hidden = !show;
      if (!show) continue;
      item.el.style.transform = `translate(${((v.x + 1) / 2) * w}px, ${((1 - v.y) / 2) * h}px) translate(-0.75em, -50%)`;
      item.el.classList.toggle('is-selected', item.id === this.selectedId);
    }
  }

  /** d = distance of the fish's centre from the rock face; nibble tilts the head. */
  private placeParrot(d: number, nibble: number) {
    const g = this.grazeTarget;
    this.parrot.group.position.set(g.x + d, g.y + 0.06 + (d - 0.25) * 0.12, g.z);
    this.parrot.group.rotation.set(0, Math.PI, -0.25 + nibble * 0.09);
  }

  private grazeTarget = new THREE.Vector3();
  private conchPosition = new THREE.Vector3();
  private barracudaHold = 0;

  /** null = normal scene; before/after = the shelter comparison. */
  setShelterView(view: 'before' | 'after' | null) {
    if (view === this.shelterView) return;
    this.shelterView = view;
    const after = view === 'after';
    if (this.focusColony.removable) this.focusColony.removable.visible = !after;
    if (this.focusColony.rubble) this.focusColony.rubble.visible = after;
    this.shelterMarker.visible = view !== null;
    this.fishFrom.copy(this.smallFish.group.position);
    this.fishTo.copy(after ? this.env.shelterElsewhere : this.fishHome);
    this.fishT = this.opts.instantCamera ? 1 : 0;
    if (this.fishT === 1) this.smallFish.group.position.copy(this.fishTo);
  }

  setQuality(q: Quality) {
    this.opts.quality = q;
    this.applyQuality(q);
  }

  setAmbientMotion(on: boolean) {
    this.opts.ambientMotion = on;
  }

  setInstantCamera(on: boolean) {
    this.opts.instantCamera = on;
  }

  /** Returns the organism id under a client-space point, if any. */
  pick(clientX: number, clientY: number): string | null {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const litter = [...this.litter.values()].filter((l) => l.active).map((l) => l.holder);
    const hit = ray.intersectObjects([...this.pickables, ...litter], true)[0];
    return (hit?.object.userData.organismId as string | undefined) ?? null;
  }

  setHover(id: string | null) {
    if (id === this.hoverId) return;
    this.hoverId = id;
    this.canvas.style.cursor = id ? 'pointer' : '';
    this.updateHighlights();
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    sunlight.value = 1;
    for (const t of Object.values(this.tex)) t?.dispose();
    this.labelLayer?.remove();
    this.labelLayer = null;
    this.labelItems = [];
    this.beacon = null;
    disposeSkins();
    this.resizeObserver.disconnect();
    disposeTree(this.scene);
    this.renderer.dispose();
    this.canvas.remove();
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  private applyQuality(q: Quality) {
    const high = q === 'high';
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, high ? 2 : 1));
    this.renderer.shadowMap.enabled = high;
    this.dirLight.castShadow = high;
    this.env.snow.geometry.setDrawRange(0, high ? (this.env.snow.userData.maxCount as number) : 120);
    this.env.shafts.children.forEach((s, i) => (s.visible = high || i < 2));
    this.env.seagrass.count = high ? (this.env.seagrass.userData.maxCount as number) : Math.floor((this.env.seagrass.userData.maxCount as number) * 0.45);
    // Shadow maps need materials to recompile when toggled.
    this.scene.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (m && 'needsUpdate' in m) m.needsUpdate = true;
    });
    this.resize();
  }

  private updateHighlights() {
    const inCloseup = !!this.selectedId && !!this.closeupFor(this.selectedId);
    for (const [id, list] of this.instances) for (const obj of list) {
      // In a close-up the framing already shows what's selected, so the glow would only wash it out.
      const level = id === this.selectedId ? (inCloseup ? 0 : 0.16) : id === this.hoverId ? 0.08 : 0;
      obj.traverse((o) => {
        const mat = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
        if (mat && 'emissiveIntensity' in mat) {
          if (mat.userData.baseEmissive === undefined) {
            mat.userData.baseEmissive = mat.emissive.getHex();
            mat.userData.baseEmissiveIntensity = mat.emissiveIntensity;
          }
          mat.emissive.setHex(level > 0 ? 0xffd27a : (mat.userData.baseEmissive as number));
          mat.emissiveIntensity = level > 0 ? level : (mat.userData.baseEmissiveIntensity as number);
        }
      });
    }
    const ringId = this.selectedId ?? this.hintId;
    const target = ringId ? this.organisms.get(ringId) : null;
    this.ring.visible = !!target && (!inCloseup || !this.selectedId);
    if (target) {
      const box = new THREE.Box3().setFromObject(target);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      // The coral thicket is wide; ring its focus colony instead.
      const anchor = ringId === 'elkhorn-coral' ? this.focusColony.group.position : center;
      const radius = ringId === 'elkhorn-coral' ? 1.6 : Math.max(size.x, size.z) * 0.65 + 0.08;
      this.ring.scale.setScalar(radius);
      this.ring.userData.baseScale = radius;
      this.ring.position.set(anchor.x, Math.max(box.min.y, terrainHeight(anchor.x, anchor.z)) + 0.04, anchor.z);
    }
  }

  /**
   * Space covered by opaque UI panels. The projection is shifted so the framed
   * subjects sit in the middle of the visible area rather than behind a panel.
   */
  setInsets(right: number, bottom: number, left = 0) {
    this.insets = { right: Math.max(0, right), bottom: Math.max(0, bottom), left: Math.max(0, left) };
    this.resize();
  }

  /** Screen covered by panels: the dock (right or bottom), or the landing page's words (left). */
  private insets = { right: 0, bottom: 0, left: 0 };

  private resize() {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    const { right, bottom, left } = this.insets;
    // A wider virtual frame, viewed through the real one, centres the subjects in the uncovered part:
    // a panel on the right shifts them left; words on the left shift them right.
    const fullW = w + right + left;
    const fullH = h + bottom;
    this.camera.aspect = fullW / fullH;
    // Keep the framed subjects in view on tall/narrow screens.
    this.camera.fov = (w - right - left) / (h - bottom || 1) < 1 ? 68 : 50;
    if (right || bottom || left) this.camera.setViewOffset(fullW, fullH, right, bottom, w, h);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
  }

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    this.clock.update();
    const raw = this.clock.getDelta();
    // Ambient motion uses a capped step; transitions use real time so they never drag on slow devices.
    if (this.opts.ambientMotion) this.time += Math.min(raw, 0.1);
    sharedTime.value = this.time;
    this.animate(Math.min(raw, 0.5));
    this.renderer.render(this.scene, this.camera);
    this.updateLabels();
    this.updateBeacon();
    this.frames++;
    const now = performance.now();
    if (now - this.fpsWindowStart >= 1000) {
      this.fps = (this.frames * 1000) / (now - this.fpsWindowStart);
      this.frames = 0;
      this.fpsWindowStart = now;
    }
  };

  private animate(dt: number) {
    // Camera: eased transition between fixed viewpoints, never continuous drift.
    if (this.camT < 1) {
      this.camT = Math.min(1, this.camT + dt / 1.6);
      const e = this.camT < 0.5 ? 4 * this.camT ** 3 : 1 - (-2 * this.camT + 2) ** 3 / 2;
      this.camera.position.lerpVectors(this.camFrom.position, this.camTo.position, e);
      this.currentTarget.lerpVectors(this.camFrom.target, this.camTo.target, e);
      this.camera.lookAt(this.currentTarget);
    }

    // The shelter fish moves at a calm pace regardless of ambient motion; it is the evidence.
    if (this.fishT < 1) {
      this.fishT = Math.min(1, this.fishT + dt / 3);
      const e = this.fishT * this.fishT * (3 - 2 * this.fishT);
      const p = new THREE.Vector3().lerpVectors(this.fishFrom, this.fishTo, e);
      p.y += Math.sin(e * Math.PI) * 0.35;
      const dir = this.fishTo.clone().sub(this.fishFrom);
      this.smallFish.group.rotation.y = Math.atan2(-dir.z, dir.x);
      this.smallFish.group.position.copy(p);
    }
    if (this.shelterMarker.visible) {
      this.shelterMarker.position.copy(this.smallFish.group.position);
      this.shelterMarker.lookAt(this.camera.position);
    }

    const t = this.time;

    // Barracuda: slow patrol on a gentle ellipse, facing its direction of travel.
    // While its card is open it eases into a side-on hover in front of the camera.
    const a = t * 0.12;
    const patrol = new THREE.Vector3(-15 + Math.cos(a) * 2.2, 2.1 + Math.sin(a * 2) * 0.12, -2.2 + Math.sin(a) * 0.9);
    const patrolYaw = Math.atan2(-Math.cos(a) * 0.9, -Math.sin(a) * 2.2);
    const holdTarget = this.selectedId === 'great-barracuda' ? 1 : 0;
    this.barracudaHold = this.opts.instantCamera
      ? holdTarget
      : THREE.MathUtils.clamp(this.barracudaHold + Math.sign(holdTarget - this.barracudaHold) * (dt / 2), 0, 1);
    const hw = this.barracudaHold * this.barracudaHold * (3 - 2 * this.barracudaHold);
    this.barracuda.group.position.lerpVectors(patrol, BARRACUDA_HOLD, hw);
    const yawDelta = Math.atan2(Math.sin(0 - patrolYaw), Math.cos(0 - patrolYaw));
    this.barracuda.group.rotation.y = patrolYaw + yawDelta * hw;

    // Parrotfish: swims in, nibbles algae off the rock with its beak, backs off, repeats.
    // With motion off it rests with its beak on the algae, so the card still makes sense.
    if (this.opts.ambientMotion) {
      const cycle = (t % 4.5) / 4.5;
      const ease = (x: number) => x * x * (3 - 2 * x);
      if (cycle < 0.3) this.placeParrot(0.6 - 0.35 * ease(cycle / 0.3), 0);
      else if (cycle < 0.72) this.placeParrot(0.25, Math.sin(t * 16));
      else this.placeParrot(0.25 + 0.35 * ease((cycle - 0.72) / 0.28), 0);
    } else {
      this.placeParrot(0.25, 0);
    }

    // Tap reactions run even with ambient motion off: they are direct feedback to a child's tap.
    for (const [id, r] of this.reactions) {
      r.t += dt;
      const p = Math.min(1, r.t / r.duration);
      const cycles = Math.max(1, Math.round(r.duration));
      const phase = (p * cycles) % 1;
      const boing = Math.sin(phase * Math.PI) * (1 - p * 0.3);
      for (const obj of this.bouncers(id)) obj.scale.set(1 - boing * 0.07, 1 + boing * 0.16, 1 - boing * 0.07);
      this.spotterModels.get(id)?.react?.(phase);
      if (p >= 1) {
        for (const obj of this.bouncers(id)) obj.scale.set(1, 1, 1);
        this.spotterModels.get(id)?.react?.(0);
        this.reactions.delete(id);
        if (this.hintId === id) {
          this.hintId = null;
          this.updateHighlights();
        }
      }
    }
    // Sargassum drifting in or out, and trash floating away when cleaned: direct feedback, so always on.
    if (this.sargT !== this.sargTarget) {
      this.sargT = THREE.MathUtils.clamp(this.sargT + Math.sign(this.sargTarget - this.sargT) * (dt / 1.8), 0, 1);
      this.applySargassum(this.sargT * this.sargT * (3 - 2 * this.sargT));
    }
    for (const l of this.litter.values()) {
      if (l.cleanT === null) continue;
      l.cleanT += dt / 1.1;
      const p = Math.min(1, l.cleanT);
      l.holder.position.set(l.base.x, l.base.y + p * p * 1.4, l.base.z);
      l.holder.scale.setScalar(1 - p * 0.9);
      l.holder.rotation.y += dt * 3;
      if (p >= 1) {
        l.cleanT = null;
        l.holder.visible = false;
      }
    }

    // The open water: fades in and out, and its spawning and feeding run even with motion off.
    if (this.oceanT !== this.oceanTarget) {
      this.oceanT = THREE.MathUtils.clamp(this.oceanT + Math.sign(this.oceanTarget - this.oceanT) * (dt / 1.6), 0, 1);
      this.applyOcean(this.oceanT);
    }
    if (this.ocean?.group.visible) {
      this.ocean.update(this.time, dt, this.opts.ambientMotion);
      this.ocean.refreshBounds();
    }
    if (this.deepOn && this.deep) {
      this.deep.update(this.time, dt, this.opts.ambientMotion);
      this.applyDeep(daylightAt(this.camera.position.y));
    }

    if (this.hintId) this.ring.scale.setScalar(this.ring.userData.baseScale * (1 + Math.sin(performance.now() / 160) * 0.06));

    if (!this.opts.ambientMotion) return;

    for (const [id, m] of this.spotterModels) if (!this.reactions.has(id)) m.animate?.(t);
    this.life?.update(t);
    if (this.sargT > 0) this.sargassum?.animate(t);
    for (const [id, l] of this.litter) {
      if (!l.active || !l.free) continue;
      const k = Number(id.slice(7));
      l.holder.position.y = l.base.y + Math.sin(t * 0.7 + k) * 0.06;
      l.holder.rotation.z = Math.sin(t * 0.5 + k) * 0.15;
    }
    if (this.eagleRay) {
      // A slow, gliding loop above the meadow.
      const a = t * 0.22;
      this.eagleRay.group.position.set(Math.cos(a) * 0.9, Math.sin(a * 2) * 0.12, Math.sin(a) * 0.45);
      this.eagleRay.group.rotation.y = Math.atan2(-Math.cos(a) * 0.45, -Math.sin(a) * 0.9);
    }

    this.parrot.tail.rotation.y = Math.sin(t * 5) * 0.35;
    this.barracuda.tail.rotation.y = Math.sin(t * 2.2) * (0.2 - hw * 0.12);
    this.smallFish.tail.rotation.y = Math.sin(t * 8) * 0.4;
    if (this.fishT >= 1) this.smallFish.group.position.y = this.fishTo.y + Math.sin(t * 1.3) * 0.02;
    this.turtle.flippers.forEach((f, i) => (f.rotation.x = Math.sin(t * 0.7 + (i % 2) * Math.PI) * (i < 2 ? 0.18 : 0.08)));
    // The turtle dips its head toward the seagrass now and then.
    const dip = Math.max(0, Math.sin(t * 0.5)) ** 2;
    this.turtle.head.rotation.z = -0.05 - dip * 0.35;
    this.turtle.head.position.y = 0.05 - dip * 0.05;
    for (const fan of this.env.fans) fan.rotation.z = Math.sin(t * 0.6 + (fan.userData.sway as number)) * 0.06;
    this.env.shafts.children.forEach((s) => (s.rotation.z = 0.22 + Math.sin(t * 0.15 + (s.userData.phase as number)) * 0.04));
    this.env.snow.position.y = Math.sin(t * 0.1) * 0.3;
    this.env.snow.position.x = Math.sin(t * 0.05) * 0.4;
  }
}
