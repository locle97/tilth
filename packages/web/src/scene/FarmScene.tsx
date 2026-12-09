import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { PLACES, standingTile, type FarmView, type Place } from "../farm-state.ts";
import { GRID_H, GRID_W, fitZoom, isoCameraPosition, tileToWorld } from "./grid.ts";

/**
 * The M1 farm: coloured boxes on the isometric grid (art arrives in M6), the
 * fixed Seed Shed → Plot → Barn layout, and one capsule farmhand who walks to
 * wherever the job is. The scene only renders state; it never delays work.
 */

export interface FrameStats {
  fps: number;
  frames: number;
  clicks: number;
  selected: boolean;
}

declare global {
  interface Window {
    __tilth?: FrameStats;
  }
}

const LABELS: Record<Place, string> = {
  farmhouse: "Farmhouse (Brain)",
  notice: "Notice Board",
  tank: "Water Tank",
  seed: "Seed Shed",
  plot: "Plot",
  barn: "Barn",
};

function Tiles() {
  const ref = useRef<THREE.InstancedMesh>(null);
  const count = GRID_W * GRID_H;
  useLayoutEffect(() => {
    const m = new THREE.Matrix4();
    const c = new THREE.Color();
    for (let y = 0; y < GRID_H; y++) {
      for (let x = 0; x < GRID_W; x++) {
        const i = y * GRID_W + x;
        const [wx, , wz] = tileToWorld(x, y);
        m.makeTranslation(wx, -0.05, wz);
        ref.current!.setMatrixAt(i, m);
        c.set((x + y) % 2 === 0 ? "#7da453" : "#739a4b");
        ref.current!.setColorAt(i, c);
      }
    }
    ref.current!.instanceMatrix.needsUpdate = true;
    if (ref.current!.instanceColor) ref.current!.instanceColor.needsUpdate = true;
  }, []);
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, count]}>
      <boxGeometry args={[0.96, 0.1, 0.96]} />
      <meshLambertMaterial />
    </instancedMesh>
  );
}

function Box({ at, size, color, y = 0, onClick, name }: { at: [number, number]; size: [number, number, number]; color: string; y?: number; onClick?: () => void; name?: string }) {
  const [wx, , wz] = tileToWorld(at[0], at[1]);
  return (
    <mesh
      position={[wx, y + size[1] / 2, wz]}
      name={name}
      onClick={
        onClick
          ? (e) => {
              e.stopPropagation();
              onClick();
            }
          : undefined
      }
    >
      <boxGeometry args={size} />
      <meshLambertMaterial color={color} />
    </mesh>
  );
}

/** A flat brown strip from one tile to another (a path). */
function PathStrip({ from, to }: { from: [number, number]; to: [number, number] }) {
  const a = tileToWorld(from[0], from[1]);
  const b = tileToWorld(to[0], to[1]);
  const len = Math.hypot(b[0] - a[0], b[2] - a[2]);
  const angle = Math.atan2(b[2] - a[2], b[0] - a[0]);
  return (
    <mesh position={[(a[0] + b[0]) / 2, 0.01, (a[2] + b[2]) / 2]} rotation={[0, -angle, 0]}>
      <boxGeometry args={[len, 0.02, 0.35]} />
      <meshLambertMaterial color="#9b7a4c" />
    </mesh>
  );
}

function Plot({ look }: { look: FarmView["plot"] }) {
  const crop = useRef<THREE.Mesh>(null);
  useFrame((_, dt) => {
    const m = crop.current;
    if (!m) return;
    const target = look === "crop" ? 0.6 : look === "growing" ? 0.35 : look === "wilted" ? 0.15 : 0.001;
    const s = THREE.MathUtils.damp(m.scale.y, target, 3, dt);
    m.scale.set(1, s, 1);
    m.position.y = 0.12 + s / 2;
  });
  const [wx, , wz] = tileToWorld(PLACES.plot[0], PLACES.plot[1]);
  const cropColor = look === "wilted" ? "#8c8c6a" : look === "crop" ? "#d9b13b" : "#5fae3e";
  return (
    <group>
      <Box at={PLACES.plot} size={[2.6, 0.12, 1.8]} color="#6b4a2b" />
      <mesh ref={crop} position={[wx, 0.12, wz]} scale={[1, 0.001, 1]}>
        <boxGeometry args={[2.2, 1, 1.4]} />
        <meshLambertMaterial color={cropColor} />
      </mesh>
    </group>
  );
}

function Farmhand({ view }: { view: FarmView }) {
  const group = useRef<THREE.Group>(null);
  const crate = useRef<THREE.Mesh>(null);
  const start = useMemo(() => tileToWorld(...standingTile("farmhouse")), []);
  useFrame(({ clock }, dt) => {
    const g = group.current;
    if (!g) return;
    const [tx, , tz] = tileToWorld(...standingTile(view.target));
    const dx = tx - g.position.x;
    const dz = tz - g.position.z;
    const dist = Math.hypot(dx, dz);
    const speed = 4; // tiles per second
    const t = clock.elapsedTime;
    if (dist > 0.02) {
      const step = Math.min(dist, speed * dt);
      g.position.x += (dx / dist) * step;
      g.position.z += (dz / dist) * step;
      g.rotation.y = Math.atan2(dx, dz);
      g.position.y = Math.abs(Math.sin(t * 12)) * 0.12;
    } else if (view.working) {
      g.position.y = Math.abs(Math.sin(t * 5)) * 0.08;
      g.rotation.y = Math.PI; // face the building
    } else {
      g.position.y = THREE.MathUtils.damp(g.position.y, 0, 8, dt);
    }
    if (crate.current) crate.current.visible = view.carrying;
  });
  return (
    <group ref={group} position={start} name="farmhand">
      <mesh position={[0, 0.45, 0]}>
        <capsuleGeometry args={[0.2, 0.45, 6, 12]} />
        <meshLambertMaterial color="#3d6fb6" />
      </mesh>
      <mesh position={[0, 0.88, 0]}>
        <sphereGeometry args={[0.16, 16, 12]} />
        <meshLambertMaterial color="#f0c9a0" />
      </mesh>
      <mesh ref={crate} position={[0, 0.5, 0.28]} visible={false}>
        <boxGeometry args={[0.3, 0.22, 0.22]} />
        <meshLambertMaterial color="#c98a3a" />
      </mesh>
    </group>
  );
}

function IsoCamera() {
  const size = useThree((s) => s.size);
  const set = useThree((s) => s.set);
  const ref = useRef<THREE.OrthographicCamera>(null);
  useLayoutEffect(() => {
    const cam = ref.current!;
    cam.lookAt(0, 0, 0);
    cam.updateProjectionMatrix();
    set({ camera: cam });
  }, [set, size]);
  const [w, h] = [size.width / 2, size.height / 2];
  return (
    <orthographicCamera
      ref={ref}
      position={isoCameraPosition()}
      zoom={fitZoom(size.width, size.height)}
      left={-w}
      right={w}
      top={h}
      bottom={-h}
      near={0.1}
      far={200}
    />
  );
}

/** Projects building positions to the screen every frame and moves the DOM labels. */
function LabelTracker({ place }: { place: (p: Place, x: number, y: number) => void }) {
  const v = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera, size }) => {
    for (const p of Object.keys(PLACES) as Place[]) {
      const [x, y] = PLACES[p];
      const [wx, , wz] = tileToWorld(x, y);
      v.set(wx, p === "plot" ? 0.3 : 1.5, wz).project(camera);
      place(p, ((v.x + 1) / 2) * size.width, ((1 - v.y) / 2) * size.height);
    }
  });
  return null;
}

function Stats() {
  const acc = useRef({ frames: 0, windowStart: 0, windowFrames: 0, fps: 0 });
  useFrame(() => {
    const a = acc.current;
    const now = performance.now();
    if (a.windowStart === 0) a.windowStart = now;
    a.frames++;
    a.windowFrames++;
    if (now - a.windowStart >= 1000) {
      a.fps = (a.windowFrames * 1000) / (now - a.windowStart);
      a.windowFrames = 0;
      a.windowStart = now;
    }
    window.__tilth = { fps: a.fps, frames: a.frames, clicks: 0, selected: false };
  });
  return null;
}

export function FarmScene({ view, water, onOpen }: { view: FarmView; water: string; onOpen: (panel: "board" | "result") => void }) {
  const light = useMemo(() => new THREE.Vector3(10, 20, 5), []);
  const labels = useRef<Partial<Record<Place, HTMLDivElement | null>>>({});
  const [hovered, setHovered] = useState(false);
  const place = (p: Place, x: number, y: number) => {
    const el = labels.current[p];
    if (el) el.style.transform = `translate(-50%, -100%) translate(${x}px, ${y}px)`;
  };
  return (
    <div style={{ position: "absolute", inset: 0, cursor: hovered ? "pointer" : "default" }}>
      <Canvas orthographic frameloop="always" style={{ background: "#cfe3c3" }}>
        <IsoCamera />
        <ambientLight intensity={0.7} />
        <directionalLight position={light} intensity={1.6} />
        <Tiles />
        <PathStrip from={PLACES.seed} to={PLACES.plot} />
        <PathStrip from={PLACES.plot} to={PLACES.barn} />
        <PathStrip from={standingTile("farmhouse")} to={standingTile("seed")} />
        <Box at={PLACES.farmhouse} size={[1.6, 1.2, 1.6]} color="#e6dccb" />
        <group onPointerOver={() => setHovered(true)} onPointerOut={() => setHovered(false)}>
          <Box at={PLACES.notice} size={[1.2, 0.9, 0.2]} color="#8a6239" y={0.2} onClick={() => onOpen("board")} name="notice" />
          <Box at={PLACES.barn} size={[1.8, 1.4, 1.6]} color={view.barnFull ? "#c4543f" : "#a8402f"} onClick={() => onOpen("result")} name="barn" />
        </group>
        <Box at={PLACES.tank} size={[1, 1.3, 1]} color="#6aa3c8" />
        <Box at={PLACES.seed} size={[1.2, 0.9, 1.2]} color={view.seedLit ? "#e9b949" : "#b8955a"} />
        <Plot look={view.plot} />
        <Farmhand view={view} />
        <LabelTracker place={place} />
        <Stats />
      </Canvas>
      {(Object.keys(PLACES) as Place[]).map((p) => (
        <div
          key={p}
          ref={(el) => {
            labels.current[p] = el;
          }}
          className="scene-label"
        >
          {p === "tank" ? `${LABELS[p]}: ${water}` : LABELS[p]}
        </div>
      ))}
    </div>
  );
}
