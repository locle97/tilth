import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import * as THREE from "three";
import type { NodeType } from "@tilth/shared";
import { FIXED, FIXED_LABELS, standingTile, type FarmView, type FixedPlace, type NodeLook, type SceneHand, type SceneNode } from "../farm-state.ts";
import { GRID_H, GRID_W, fitZoom, isoCameraPosition, tileToWorld } from "./grid.ts";

/**
 * The farm: coloured boxes on the isometric grid (art arrives in M6). M2 draws
 * any layout read-only from its node positions: paths brown, channels blue,
 * a status lamp on each building, and one capsule per farmhand who walks to
 * the building it is working. The scene only renders state; it never delays work.
 */

/** Build mode's overlay on the scene: cursor, marks, glow, and pointer hooks. */
export interface SceneEdit {
  cursor: [number, number];
  connectFrom: string | null;
  /** Buildings that would accept a connection from `connectFrom`. */
  targets: Set<string>;
  marks: Record<string, "error" | "warning">;
  ghost: { type: NodeType; at: [number, number] } | null;
  onTileDown: (at: [number, number]) => void;
  onTileUp: (at: [number, number]) => void;
  onTileHover: (at: [number, number]) => void;
  onNodeDown: (id: string) => void;
  onNodeUp: (id: string) => void;
  onPortDown: (id: string) => void;
}

/** The keyboard cursor: a ring on the tile and a marker floating above it, so it shows even under a big building. */
function Cursor({ at, color }: { at: [number, number]; color: string }) {
  const [wx, , wz] = tileToWorld(at[0], at[1]);
  const marker = useRef<THREE.Mesh>(null);
  useFrame(({ clock }) => {
    if (marker.current) marker.current.position.y = 2.3 + Math.sin(clock.elapsedTime * 3) * 0.12;
  });
  return (
    <group name="cursor">
      <mesh position={[wx, 0.04, wz]} rotation={[-Math.PI / 2, 0, Math.PI / 4]}>
        <ringGeometry args={[0.62, 0.74, 4, 1]} />
        <meshBasicMaterial color={color} transparent opacity={0.9} side={THREE.DoubleSide} />
      </mesh>
      <mesh ref={marker} position={[wx, 2.3, wz]} rotation={[Math.PI, 0, 0]}>
        <coneGeometry args={[0.22, 0.45, 4]} />
        <meshBasicMaterial color={color} />
      </mesh>
    </group>
  );
}

function Ghost({ type, at }: { type: NodeType; at: [number, number] }) {
  const shape = SHAPES[type];
  const [wx, , wz] = tileToWorld(at[0], at[1]);
  return (
    <mesh position={[wx, shape.size[1] / 2, wz]} name="ghost">
      <boxGeometry args={shape.size} />
      <meshLambertMaterial color={shape.color} transparent opacity={0.45} />
    </mesh>
  );
}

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

function Tiles({ edit }: { edit?: SceneEdit | undefined }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const tileOf = (id: number | undefined): [number, number] | null => (id === undefined ? null : [id % GRID_W, Math.floor(id / GRID_W)]);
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
  const on = (fn: ((at: [number, number]) => void) | undefined) =>
    fn
      ? (e: ThreeEvent<PointerEvent>) => {
          const t = tileOf(e.instanceId);
          if (!t) return;
          e.stopPropagation();
          fn(t);
        }
      : undefined;
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, count]} onPointerDown={on(edit?.onTileDown)} onPointerUp={on(edit?.onTileUp)} onPointerMove={on(edit?.onTileHover)} name="tiles">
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

/** An auto-routed edge: one strip per segment of its polyline. */
function Route({ points, kind }: { points: [number, number][]; kind: "path" | "channel" }) {
  return (
    <group>
      {points.slice(1).map((p, i) => (
        <Strip key={i} from={points[i]!} to={p} kind={kind} />
      ))}
    </group>
  );
}

/** A flat strip from one tile to another: a brown path or a blue channel. */
function Strip({ from, to, kind = "path" }: { from: [number, number]; to: [number, number]; kind?: "path" | "channel" }) {
  const a = tileToWorld(from[0], from[1]);
  const b = tileToWorld(to[0], to[1]);
  const len = Math.hypot(b[0] - a[0], b[2] - a[2]);
  const angle = Math.atan2(b[2] - a[2], b[0] - a[0]);
  return (
    <mesh position={[(a[0] + b[0]) / 2, kind === "channel" ? 0.02 : 0.01, (a[2] + b[2]) / 2]} rotation={[0, -angle, 0]}>
      <boxGeometry args={[len + (kind === "channel" ? 0.2 : 0.35), 0.02, kind === "channel" ? 0.2 : 0.35]} />
      <meshLambertMaterial color={kind === "channel" ? "#4a8fc4" : "#9b7a4c"} />
    </mesh>
  );
}

const SHAPES: Record<NodeType, { size: [number, number, number]; color: string }> = {
  seed_shed: { size: [1.2, 0.9, 1.2], color: "#b8955a" },
  plot: { size: [1.8, 0.12, 1.4], color: "#6b4a2b" },
  barn: { size: [1.8, 1.4, 1.6], color: "#a8402f" },
  inspector_hut: { size: [1, 1, 1], color: "#7d6aa8" },
  crossroads: { size: [0.6, 1.2, 0.6], color: "#8d8d8d" },
  rain_gauge: { size: [0.5, 1.4, 0.5], color: "#5b9bc9" },
  long_table: { size: [2.2, 0.6, 0.9], color: "#a7773f" },
  market_stall: { size: [1.4, 1, 1], color: "#d08a3a" },
};

const LAMP: Record<NodeLook, string | null> = { idle: null, running: "#2c8be0", done: "#4fb03a", failed: "#d0402c", skipped: "#9a9a9a" };

/** A plot grows a crop while it is worked; other buildings get a status lamp. */
function Building({ node, onClick, edit }: { node: SceneNode; onClick?: (() => void) | undefined; edit?: SceneEdit | undefined }) {
  const crop = useRef<THREE.Mesh>(null);
  const lamp = useRef<THREE.Mesh>(null);
  const shape = SHAPES[node.type];
  useFrame(({ clock }, dt) => {
    const m = crop.current;
    if (m) {
      const target = node.look === "done" ? 0.6 : node.look === "running" ? 0.35 : node.look === "failed" || node.look === "skipped" ? 0.15 : 0.001;
      const s = THREE.MathUtils.damp(m.scale.y, target, 3, dt);
      m.scale.set(1, s, 1);
      m.position.y = 0.12 + s / 2;
    }
    if (lamp.current) lamp.current.scale.setScalar(node.look === "running" ? 1 + Math.abs(Math.sin(clock.elapsedTime * 4)) * 0.4 : 1);
  });
  const [wx, , wz] = tileToWorld(node.at[0], node.at[1]);
  const cropColor = node.look === "failed" || node.look === "skipped" ? "#8c8c6a" : node.look === "done" ? "#d9b13b" : "#5fae3e";
  const lampColor = LAMP[node.look];
  const mark = edit?.marks[node.id];
  const glow = edit?.targets.has(node.id);
  const top = Math.max(shape.size[1], 0.8);
  const stop = (fn: (id: string) => void) => (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    fn(node.id);
  };
  return (
    <group>
      {edit ? (
        <mesh position={[wx, shape.size[1] / 2, wz]} name={node.id} onPointerDown={stop(edit.onNodeDown)} onPointerUp={stop(edit.onNodeUp)} onPointerMove={(e) => {
            e.stopPropagation();
            edit.onTileHover(node.at);
          }}>
          <boxGeometry args={shape.size} />
          <meshLambertMaterial color={shape.color} emissive={glow ? "#7fe05a" : "#000000"} emissiveIntensity={glow ? 0.55 : 0} />
        </mesh>
      ) : (
        <Box at={node.at} size={shape.size} color={shape.color} onClick={onClick} name={node.id} />
      )}
      {edit && (
        // The out-port: drag from here to another building to connect (§5.3).
        <mesh position={[wx + 0.55, 0.25, wz]} name={`port-${node.id}`} onPointerDown={stop(edit.onPortDown)}>
          <sphereGeometry args={[0.14, 12, 10]} />
          <meshLambertMaterial color={edit.connectFrom === node.id ? "#2c8be0" : "#f4e9c9"} emissive={edit.connectFrom === node.id ? "#2c8be0" : "#000000"} emissiveIntensity={0.4} />
        </mesh>
      )}
      {mark && (
        // A scarecrow for an error, a crow for a warning (§5.3 live validation).
        <mesh position={[wx - 0.35, top + 0.35, wz - 0.35]} name={`${mark}-${node.id}`}>
          {mark === "error" ? <coneGeometry args={[0.18, 0.5, 8]} /> : <sphereGeometry args={[0.14, 10, 8]} />}
          <meshLambertMaterial color={mark === "error" ? "#d0402c" : "#e0a020"} emissive={mark === "error" ? "#d0402c" : "#e0a020"} emissiveIntensity={0.35} />
        </mesh>
      )}
      {node.type === "plot" && (
        <mesh ref={crop} position={[wx, 0.12, wz]} scale={[1, 0.001, 1]}>
          <boxGeometry args={[1.5, 1, 1.1]} />
          <meshLambertMaterial color={cropColor} />
        </mesh>
      )}
      {lampColor && (
        <mesh ref={lamp} position={[wx, Math.max(shape.size[1], 0.8) + 0.3, wz]}>
          <sphereGeometry args={[0.13, 12, 10]} />
          <meshLambertMaterial color={lampColor} emissive={lampColor} emissiveIntensity={0.4} />
        </mesh>
      )}
    </group>
  );
}

/** A stable colour per farmhand id. */
const HAND_COLORS: Record<string, string> = { pip: "#3d6fb6", tansy: "#b6453d", wren: "#3d9a5a", foreman: "#6b4f9e", juniper: "#c98a1e", fitch: "#2a8f97" };
const SPARE = ["#a0527a", "#5f7a2a", "#8a5a2b", "#4a5fa8"];
function handColor(agent: string): string {
  if (HAND_COLORS[agent]) return HAND_COLORS[agent];
  let h = 0;
  for (const c of agent) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return SPARE[h % SPARE.length]!;
}

function Farmhand({ hand, offset }: { hand: SceneHand; offset: number }) {
  const group = useRef<THREE.Group>(null);
  const start = useMemo(() => tileToWorld(...standingTile(FIXED.farmhouse)), []);
  useFrame(({ clock }, dt) => {
    const g = group.current;
    if (!g) return;
    const [bx, , bz] = tileToWorld(...hand.at);
    // Hands at the same building stand side by side.
    const tx = bx + offset * 0.45;
    const tz = bz;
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
    } else if (hand.working) {
      g.position.y = Math.abs(Math.sin(t * 5)) * 0.08;
      g.rotation.y = Math.PI; // face the building
    } else {
      g.position.y = THREE.MathUtils.damp(g.position.y, 0, 8, dt);
    }
  });
  return (
    <group ref={group} position={start} name={`farmhand-${hand.agent}`}>
      <mesh position={[0, 0.45, 0]}>
        <capsuleGeometry args={[0.2, 0.45, 6, 12]} />
        <meshLambertMaterial color={handColor(hand.agent)} />
      </mesh>
      <mesh position={[0, 0.88, 0]}>
        <sphereGeometry args={[0.16, 16, 12]} />
        <meshLambertMaterial color="#f0c9a0" />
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
function LabelTracker({ spots, place }: { spots: { key: string; at: [number, number]; h: number }[]; place: (key: string, x: number, y: number) => void }) {
  const v = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera, size }) => {
    for (const s of spots) {
      const [wx, , wz] = tileToWorld(s.at[0], s.at[1]);
      v.set(wx, s.h, wz).project(camera);
      place(s.key, ((v.x + 1) / 2) * size.width, ((1 - v.y) / 2) * size.height);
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

const LOOK_TEXT: Record<NodeLook, string> = { idle: "", running: " · working", done: " · done", failed: " · failed", skipped: " · skipped" };

export function FarmScene({ view, water, onOpen, edit }: { view: FarmView; water: string; onOpen: (panel: "board" | "result") => void; edit?: SceneEdit }) {
  const light = useMemo(() => new THREE.Vector3(10, 20, 5), []);
  const labels = useRef<Record<string, HTMLDivElement | null>>({});
  const [hovered, setHovered] = useState(false);
  const place = (key: string, x: number, y: number) => {
    const el = labels.current[key];
    if (el) el.style.transform = `translate(-50%, -100%) translate(${x}px, ${y}px)`;
  };
  const fixed = Object.keys(FIXED) as FixedPlace[];
  const spots = [
    ...fixed.map((p) => ({ key: p, at: FIXED[p], h: 1.5 })),
    ...view.nodes.map((n) => ({ key: `n:${n.id}`, at: n.at, h: Math.max(SHAPES[n.type].size[1], 0.8) + 0.6 })),
  ];
  // Spread hands that share a tile.
  const seen = new Map<string, number>();
  const offsets = view.hands.map((h) => {
    const k = h.at.join(",");
    const i = seen.get(k) ?? 0;
    seen.set(k, i + 1);
    return i;
  });
  return (
    <div style={{ position: "absolute", inset: 0, cursor: hovered ? "pointer" : "default" }}>
      <Canvas orthographic frameloop="always" style={{ background: "#cfe3c3" }}>
        <IsoCamera />
        <ambientLight intensity={0.7} />
        <directionalLight position={light} intensity={1.6} />
        <Tiles edit={edit} />
        {view.edges.map((e) => (
          <Route key={`${e.index}-${e.points.join(";")}`} points={e.points} kind={e.kind} />
        ))}
        {edit && <Cursor at={edit.cursor} color={edit.connectFrom ? "#2c8be0" : "#f2c230"} />}
        {edit?.ghost && <Ghost type={edit.ghost.type} at={edit.ghost.at} />}
        <Box at={FIXED.farmhouse} size={[1.6, 1.2, 1.6]} color="#e6dccb" />
        <Box at={FIXED.tank} size={[1, 1.3, 1]} color="#6aa3c8" />
        <group onPointerOver={() => setHovered(true)} onPointerOut={() => setHovered(false)}>
          <Box at={FIXED.notice} size={[1.2, 0.9, 0.2]} color="#8a6239" y={0.2} onClick={() => onOpen("board")} name="notice" />
          {view.nodes
            .filter((n) => n.type === "barn" && !edit)
            .map((n) => (
              <Building key={n.id} node={n} onClick={() => onOpen("result")} />
            ))}
        </group>
        {view.nodes
          .filter((n) => n.type !== "barn" || edit)
          .map((n) => (
            <Building key={n.id} node={n} edit={edit} />
          ))}
        {!edit &&
          view.hands.map((h, i) => (
            <Farmhand key={h.agent} hand={h} offset={offsets[i]!} />
          ))}
        <LabelTracker spots={spots} place={place} />
        <Stats />
      </Canvas>
      {fixed.map((p) => (
        <div
          key={p}
          ref={(el) => {
            labels.current[p] = el;
          }}
          className="scene-label"
        >
          {p === "tank" ? `${FIXED_LABELS[p]}: ${water}` : FIXED_LABELS[p]}
        </div>
      ))}
      {view.nodes.map((n) => (
        <div
          key={n.id}
          ref={(el) => {
            labels.current[`n:${n.id}`] = el;
          }}
          className={`scene-label look-${n.look}${edit?.marks[n.id] ? ` mark-${edit.marks[n.id]}` : ""}`}
          data-testid={`label-${n.id}`}
        >
          {n.label}
          {LOOK_TEXT[n.look]}
          {edit?.marks[n.id] === "error" ? " ⚠" : ""}
        </div>
      ))}
    </div>
  );
}
