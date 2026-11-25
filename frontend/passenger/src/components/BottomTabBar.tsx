import { Clock, FlaskConical, Map as MapIcon } from "lucide-react";
import type { ActiveTab } from "../types/contracts";

interface BottomTabBarProps {
  activeTab: ActiveTab;
  onChangeTab: (tab: ActiveTab) => void;
  isDemoActive: boolean;
}

export function BottomTabBar({ activeTab, onChangeTab, isDemoActive }: BottomTabBarProps) {
  return (
    <nav className="bottom-tab-bar" aria-label="Primary navigation">
      <button
        type="button"
        className={`tab-btn ${activeTab === "map" ? "tab-btn--active" : ""}`}
        aria-current={activeTab === "map" ? "page" : undefined}
        onClick={() => onChangeTab("map")}
      >
        <MapIcon size={20} strokeWidth={activeTab === "map" ? 2.3 : 1.9} aria-hidden="true" />
        <span>Live Map</span>
      </button>

      <button
        type="button"
        className={`tab-btn ${activeTab === "timetable" ? "tab-btn--active" : ""}`}
        aria-current={activeTab === "timetable" ? "page" : undefined}
        onClick={() => onChangeTab("timetable")}
      >
        <Clock size={20} strokeWidth={activeTab === "timetable" ? 2.3 : 1.9} aria-hidden="true" />
        <span>Timetable</span>
      </button>

      <button
        type="button"
        className={`tab-btn ${activeTab === "demo" ? "tab-btn--active" : ""}`}
        aria-current={activeTab === "demo" ? "page" : undefined}
        onClick={() => onChangeTab("demo")}
      >
        <span className="tab-icon-wrap">
          <FlaskConical
            size={20}
            strokeWidth={activeTab === "demo" ? 2.3 : 1.9}
            aria-hidden="true"
          />
          {isDemoActive && <span className="tab-demo-dot" aria-label="Demo replay active" />}
        </span>
        <span>Demo &amp; QR</span>
      </button>
    </nav>
  );
}
