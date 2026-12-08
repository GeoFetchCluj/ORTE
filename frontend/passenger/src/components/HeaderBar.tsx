import { Radio, Search, Sparkles, TrainFront, WifiOff, X } from "lucide-react";
import { isDeepCorridor } from "../data/fixtures";
import type { ApiConnectionMode, PublicTrainSummary } from "../types/contracts";

interface HeaderBarProps {
  trains: PublicTrainSummary[];
  selectedTrain: string;
  activeCorridorId: string;
  totalCatalogTrains: number;
  searchQuery: string;
  onSelectTrain: (trainNumber: string) => void;
  onOpenSearch: (initialQuery?: string) => void;
  onSearchQueryChange: (nextQuery: string) => void;
  apiMode: ApiConnectionMode;
  isDemoReplayActive: boolean;
}

export function HeaderBar({
  trains,
  selectedTrain,
  activeCorridorId,
  totalCatalogTrains,
  searchQuery,
  onSelectTrain,
  onOpenSearch,
  onSearchQueryChange,
  apiMode,
  isDemoReplayActive,
}: HeaderBarProps) {
  const isCorridor = isDeepCorridor(activeCorridorId);
  const catalogLabel = totalCatalogTrains.toLocaleString("en-US");

  return (
    <header className="app-header">
      <div className="header-row">
        <div className="brand-lockup">
          <span className="brand-mark" aria-hidden="true">
            <TrainFront size={18} strokeWidth={2.2} />
          </span>
          <div className="brand-copy">
            <h1 className="brand-name">ORTE Rail</h1>
            <span className="brand-corridor">
              {isCorridor ? `Corridor ${activeCorridorId} · Public PWA` : "All Romania · Official CFR"}
            </span>
          </div>
        </div>

        <div className="header-right">
          {isDemoReplayActive ? (
            <span
              className="conn-pill conn-pill--demo"
              title="Synthetic Demo Replay active (HYPOTHETICAL)"
            >
              <span className="conn-dot conn-dot--demo" aria-hidden="true" />
              <span>Demo</span>
            </span>
          ) : (
            <span
              className={`conn-pill ${
                apiMode === "LIVE_PUBLIC_API" ? "conn-pill--live" : "conn-pill--offline"
              }`}
              title={
                apiMode === "LIVE_PUBLIC_API"
                  ? "Connected to Zone 2 Public API (:8002)"
                  : "Offline mode — serving official CFR timetables & corridor geometry"
              }
            >
              {apiMode === "LIVE_PUBLIC_API" ? (
                <>
                  <Radio size={12} aria-hidden="true" />
                  <span>Live :8002</span>
                </>
              ) : (
                <>
                  <WifiOff size={12} aria-hidden="true" />
                  <span>Offline</span>
                </>
              )}
            </span>
          )}
        </div>
      </div>

      {/* Universal Pill Search Bar (D-81 — 1,230 Romanian CFR trains) */}
      <div
        className="pill-search-wrap"
        onClick={(e) => {
          if ((e.target as HTMLElement).closest("button")) return;
          onOpenSearch(searchQuery);
        }}
      >
        <Search size={17} className="pill-search-icon" aria-hidden="true" />
        <input
          type="search"
          className="pill-search-input"
          value={searchQuery}
          placeholder={`Search ${catalogLabel} Romanian trains or cities...`}
          aria-label={`Search ${catalogLabel} Romanian trains or cities`}
          onFocus={() => onOpenSearch(searchQuery)}
          onChange={(e) => {
            onSearchQueryChange(e.target.value);
            onOpenSearch(e.target.value);
          }}
        />
        {searchQuery ? (
          <button
            type="button"
            className="pill-search-clear-btn"
            aria-label="Clear train search"
            onClick={() => onSearchQueryChange("")}
          >
            <X size={16} aria-hidden="true" />
          </button>
        ) : (
          <span className="pill-search-badge" aria-hidden="true">
            <Sparkles size={12} />
            <span className="tabular-nums">{catalogLabel}</span>
          </span>
        )}
      </div>

      {/* Compact Horizontal Quick-Pick Flagship Corridor Strip + All-RO Badge */}
      <div
        className="quick-corridor-strip"
        role="tablist"
        aria-label="Quick-pick flagship CFR corridor trains"
      >
        {trains.map((train) => {
          const isSelected = train.train_number === selectedTrain;
          return (
            <button
              key={train.train_number}
              type="button"
              role="tab"
              aria-selected={isSelected}
              className={`quick-chip ${isSelected ? "quick-chip--active" : ""}`}
              onClick={() => onSelectTrain(train.train_number)}
            >
              <span className="quick-chip-num">{train.train_number}</span>
              <span className="quick-chip-dot" aria-hidden="true">
                ·
              </span>
              <span className="quick-chip-corridor">{train.corridor_id}</span>
            </button>
          );
        })}

        <button
          type="button"
          className={`quick-chip quick-chip--allro ${!isCorridor ? "quick-chip--active" : ""}`}
          onClick={() => onOpenSearch("")}
          aria-label={`Search all ${catalogLabel} Romanian CFR trains`}
        >
          <span className="tabular-nums">{catalogLabel} trains</span>
          <span className="quick-chip-dot" aria-hidden="true">
            ·
          </span>
          <span>All RO</span>
        </button>
      </div>
    </header>
  );
}
