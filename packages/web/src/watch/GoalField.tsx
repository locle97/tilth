/**
 * The goal field (design §5.3): placeholder art until M6. Everything drawn
 * here comes from `fieldView`, so the picture is a pure function of the job;
 * CSS transitions only smooth the change and never hold a result back.
 */
import type { CSSProperties } from "react";
import { Avatar } from "../plan/Avatar.tsx";
import type { FeedEntry, FieldView } from "./field-state.ts";

const PLANTS = 12;
const ROW_H = 104;

export type Speed = "1x" | "4x" | "skip";
const WALK: Record<Speed, string> = { "1x": "1.4s", "4x": "0.35s", skip: "0s" };

function Plant({ stage, i, grown }: { stage: string; i: number; grown: boolean }) {
  return <span className={`plant ${grown ? stage : "seeds"}`} style={{ left: `${3 + (i * 94) / PLANTS}%` }} />;
}

export function GoalField({ view, speed, onSpeed, onHarvest }: { view: FieldView; speed: Speed; onSpeed: (s: Speed) => void; onHarvest?: () => void }) {
  const out = view.state !== "idle";
  const harvest = view.state === "harvest";
  const style = { "--walk": WALK[speed], "--rows": view.rows.length } as CSSProperties;
  return (
    <div className={`scene state-${view.state}`} style={style} data-testid="field" data-state={view.state} data-progress={view.progress.toFixed(2)}>
      <div className="farmhouse" aria-label="Farmhouse: the crew and your notes">
        <div className="roof" />
        <div className="house">
          <div className="door" />
        </div>
        <div className="small muted">Farmhouse: the crew and your notes</div>
      </div>
      <div className="field-col">
        <div className="sign" data-testid="field-sign">
          <div className="cap-label">The field · your goal</div>
          <strong className="sign-goal">{view.goal || "Type a goal on the Plan screen"}</strong>
          <div className="sign-bar">
            <div className="bar">
              <div className="bar-fill" style={{ width: `${Math.round(view.progress * 100)}%` }} />
            </div>
            <span data-testid="field-status">{view.sign}</span>
          </div>
        </div>
        <div className="field" style={{ height: Math.max(1, view.rows.length) * ROW_H + 24 }}>
          {view.rows.map((r, i) => {
            const grown = Math.round(r.growth * PLANTS);
            const rowTop = 12 + i * ROW_H;
            // Where the farmer stands: at the farmhouse before the job, walking along the row as it grows, home after the harvest.
            const home = !out || (harvest && !r.isLead) || view.state === "failed";
            const left = home ? "-34%" : harvest && r.isLead ? "101%" : `${4 + Math.min(r.growth, 0.98) * 86}%`;
            const top = home ? `${ROW_H * 1.2 + i * 8}px` : `${rowTop + 22}px`;
            const checkedRow = r.checking ? view.rows.findIndex((x) => x.agent === r.checking) : -1;
            return (
              <div key={r.agent}>
                <div
                  className={`frow stage-${r.stage}${r.working ? " working" : ""}`}
                  style={{ top: rowTop, height: ROW_H - 16 }}
                  data-testid={`row-${r.agent}`}
                  data-stage={r.stage}
                  data-growth={r.growth.toFixed(2)}
                  data-done={r.done}
                  data-units={r.units}
                >
                  {Array.from({ length: PLANTS }, (_, k) => (
                    <Plant key={k} i={k} stage={r.stage} grown={k < grown} />
                  ))}
                  {r.crateFrom.length > 0 && (
                    <span className="crate" title={`${r.crateFrom.join(" and ")}'s work`} data-testid={`crate-${r.agent}`}>
                      <span className="crate-box" /> {r.crateFrom.join(", ")}'s work
                    </span>
                  )}
                </div>
                <div className="row-label" style={{ top: rowTop + 14 }}>
                  <strong>
                    {r.name} · {r.role}
                  </strong>
                  <div className={`row-status st-${r.stage}`} data-testid={`row-status-${r.agent}`}>
                    {r.status}
                  </div>
                </div>
                <div
                  className={`walker${r.working ? " busy" : ""}${home ? " home" : ""}`}
                  style={{ left, top, transitionDelay: out && view.state === "walking" ? `${i * 0.35}s` : "0s" }}
                  data-testid={`farmer-${r.agent}`}
                  data-where={home ? "farmhouse" : harvest && r.isLead ? "gate" : "row"}
                >
                  <Avatar agent={r.agent} name={r.name} size={34} />
                  {harvest && r.isLead && <span className="basket">🧺</span>}
                  {view.state === "walking" && <span className="walk-note">walking out</span>}
                </div>
                {checkedRow >= 0 && (
                  <svg className="check-arrow" style={{ top: Math.min(rowTop, 12 + checkedRow * ROW_H) + 40, height: Math.abs(checkedRow - i) * ROW_H }} preserveAspectRatio="none" viewBox="0 0 10 10" aria-hidden>
                    <line x1="5" y1={checkedRow < i ? 10 : 0} x2="5" y2={checkedRow < i ? 0 : 10} />
                  </svg>
                )}
              </div>
            );
          })}
        </div>
        <div className="field-foot">
          {harvest && onHarvest && (
            <button className="primary big" onClick={onHarvest} data-testid="open-harvest">
              Open the harvest
            </button>
          )}
          <span className="speed" role="group" aria-label="Animation speed">
            {(["1x", "4x", "skip"] as Speed[]).map((s) => (
              <button key={s} className={speed === s ? "sel" : ""} aria-pressed={speed === s} onClick={() => onSpeed(s)}>
                {s === "skip" ? "skip" : s.replace("x", "×")}
              </button>
            ))}
          </span>
        </div>
      </div>
    </div>
  );
}

export function CrewFeed({ entries }: { entries: FeedEntry[] }) {
  return (
    <div className="feed" data-testid="crew-feed">
      <h3 className="cap-label">What the crew is saying</h3>
      {entries.length === 0 && <p className="muted">Nothing yet. Start a job and the crew's hand-offs, notes and checks show up here.</p>}
      <ul>
        {entries.map((e) => (
          <li key={e.key} className={`feed-card${e.tone ? ` tone-${e.tone}` : ""}`} data-testid="feed-entry">
            <div className="feed-who muted small">
              {e.from}
              {e.to ? ` → ${e.to}` : ""}
              {e.tag ? ` · ${e.tag}` : ""}
            </div>
            <div>{e.text}</div>
          </li>
        ))}
      </ul>
    </div>
  );
}
