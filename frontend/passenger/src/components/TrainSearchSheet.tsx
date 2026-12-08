import { useEffect, useRef, useState } from "react";
import { ArrowRight, Clock, Globe2, History, Radio, Search, TrainFront, X } from "lucide-react";
import { PUBLIC_TRAINS_SEARCH_FIXTURE, searchOfflineTrainCatalog } from "../data/fixtures";
import { searchPublicTrains } from "../services/publicApi";
import { TRAIN_CATEGORY_META, cleanStationName, getTrainCategoryCode } from "../services/telemetryLogic";
import type {
  ApiConnectionMode,
  PublicTrainSearchItem,
  PublicTrainSearchResponse,
  TrainCategoryFilter,
} from "../types/contracts";

interface TrainSearchSheetProps {
  open: boolean;
  query: string;
  selectedTrain: string;
  recentTrains: PublicTrainSearchItem[];
  onQueryChange: (nextQuery: string) => void;
  onSelectTrainItem: (item: PublicTrainSearchItem) => void;
  onClose: () => void;
}

const RANK_FILTERS: { id: TrainCategoryFilter; label: string }[] = [
  { id: "ALL", label: "All" },
  { id: "IC", label: "IC" },
  { id: "IRN", label: "IRN" },
  { id: "IR", label: "IR" },
  { id: "R", label: "R" },
];

export function TrainSearchSheet({
  open,
  query,
  selectedTrain,
  recentTrains,
  onQueryChange,
  onSelectTrainItem,
  onClose,
}: TrainSearchSheetProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const requestSeqRef = useRef<number>(0);

  const [category, setCategory] = useState<TrainCategoryFilter>("ALL");
  const [loading, setLoading] = useState(false);
  const [searchMode, setSearchMode] = useState<ApiConnectionMode>("OFFLINE_FIXTURE_FALLBACK");
  const [result, setResult] = useState<PublicTrainSearchResponse>(PUBLIC_TRAINS_SEARCH_FIXTURE);

  // Auto-focus search field on open and handle Escape key cleanly
  useEffect(() => {
    if (!open) return;
    const focusTimer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 30);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onClose]);

  // Debounced live search against Zone 2 `:8002` with clean offline fallback
  useEffect(() => {
    if (!open) return;

    const reqId = requestSeqRef.current + 1;
    requestSeqRef.current = reqId;
    setLoading(true);

    // Provide instant offline preview while debouncing network call
    setResult(searchOfflineTrainCatalog(query, category, 25));

    const timer = window.setTimeout(() => {
      void searchPublicTrains(query, category, 25).then((res) => {
        if (requestSeqRef.current !== reqId) return;
        setResult(res.data);
        setSearchMode(res.mode);
        setLoading(false);
      });
    }, 200);

    return () => window.clearTimeout(timer);
  }, [category, open, query]);

  if (!open) return null;

  const totalCatalog = result.total_catalog_trains.toLocaleString("en-US");
  const showRecents = recentTrains.length > 0 && query.trim() === "" && category === "ALL";

  return (
    <div
      className="search-sheet-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Search Romanian CFR trains"
    >
      <div className="search-sheet-panel">
        {/* Sticky Search Header */}
        <div className="search-sheet-header">
          <div className="search-sheet-input-row">
            <div className="search-sheet-field">
              <Search size={17} className="pill-search-icon" aria-hidden="true" />
              <input
                ref={inputRef}
                type="search"
                className="search-sheet-input"
                value={query}
                placeholder={`Train number, city or station (${totalCatalog} trains)...`}
                aria-label="Search by train number, city, or station"
                onChange={(e) => onQueryChange(e.target.value)}
              />
              {query && (
                <button
                  type="button"
                  className="pill-search-clear-btn"
                  aria-label="Clear search query"
                  onClick={() => {
                    onQueryChange("");
                    inputRef.current?.focus();
                  }}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              )}
            </div>

            <button
              type="button"
              className="search-sheet-close-btn"
              onClick={onClose}
              aria-label="Close train search"
            >
              Done
            </button>
          </div>

          {/* Rank Filter Pills: All · IC · IRN · IR · R */}
          <div className="rank-filter-row" role="tablist" aria-label="Filter by CFR train rank">
            {RANK_FILTERS.map((rank) => {
              const active = category === rank.id;
              return (
                <button
                  key={rank.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`rank-filter-pill rank-filter-pill--${rank.id.toLowerCase()} ${
                    active ? "rank-filter-pill--active" : ""
                  }`}
                  onClick={() => setCategory(rank.id)}
                >
                  {rank.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Scrollable Results Body */}
        <div className="search-sheet-body">
          {/* RAM-Only Recent Selections (zero browser persistence) */}
          {showRecents && (
            <div className="search-recents-block">
              <div className="search-section-label">
                <History size={13} aria-hidden="true" />
                <span>Recent (Session RAM only)</span>
              </div>
              <div className="search-recents-row">
                {recentTrains.map((item) => {
                  const cat = getTrainCategoryCode(item.train_number);
                  return (
                    <button
                      key={`recent-${item.train_number}`}
                      type="button"
                      className="recent-train-chip"
                      onClick={() => onSelectTrainItem(item)}
                    >
                      <span className={`rank-badge rank-badge--${TRAIN_CATEGORY_META[cat].tone}`}>
                        {cat}
                      </span>
                      <span className="recent-train-num">{item.train_number}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Status / Catalog Count Row */}
          <div className="search-status-row">
            <span className="search-count-copy tabular-nums">
              {loading
                ? "Searching official CFR catalog..."
                : query.trim() || category !== "ALL"
                  ? `${result.matched_count} match${result.matched_count === 1 ? "" : "es"} in ${totalCatalog} CFR trains`
                  : `${totalCatalog} official CFR trains · All Romania`}
            </span>
            <span
              className={`search-mode-tag ${
                searchMode === "LIVE_PUBLIC_API"
                  ? "search-mode-tag--live"
                  : "search-mode-tag--offline"
              }`}
            >
              {searchMode === "LIVE_PUBLIC_API" ? "Live :8002" : "Offline preview"}
            </span>
          </div>

          {/* Swiss-Rail Result Rows */}
          {result.items.length === 0 ? (
            <div className="search-empty-state">
              <TrainFront size={26} aria-hidden="true" />
              <p className="search-empty-title">No Romanian trains matched</p>
              <p className="search-empty-copy">
                Try a train number (<code>473</code>, <code>531</code>, <code>1691</code>) or a city
                name (<code>Cluj</code>, <code>Timișoara</code>, <code>Constanța</code>,{" "}
                <code>Iași</code>).
              </p>
              <button
                type="button"
                className="btn-outline-sm"
                onClick={() => {
                  onQueryChange("");
                  setCategory("ALL");
                  inputRef.current?.focus();
                }}
              >
                Reset Search
              </button>
            </div>
          ) : (
            <ul className="search-results-list" aria-label="Matching Romanian trains">
              {result.items.map((item) => {
                const catCode = getTrainCategoryCode(item.train_number);
                const catMeta = TRAIN_CATEGORY_META[catCode];
                const isSelected = item.train_number === selectedTrain;
                const cleanOrig = cleanStationName(item.origin);
                const cleanDest = cleanStationName(item.destination);
                const depTime = item.departure_local ?? "—";
                const arrTime = item.arrival_local ?? "—";

                return (
                  <li key={item.train_number}>
                    <button
                      type="button"
                      className={`search-result-row ${
                        isSelected ? "search-result-row--selected" : ""
                      }`}
                      onClick={() => onSelectTrainItem(item)}
                    >
                      <div className="search-result-top">
                        <div className="search-result-identity">
                          <span className={`rank-badge rank-badge--${catMeta.tone}`}>
                            {catMeta.code}
                          </span>
                          <strong className="search-result-number">{item.train_number}</strong>
                        </div>

                        {item.corridor_id ? (
                          <span className="scope-badge scope-badge--corridor">
                            <Radio size={11} aria-hidden="true" />
                            <span>{item.corridor_id} · Live GPS</span>
                          </span>
                        ) : (
                          <span className="scope-badge scope-badge--national">
                            <Globe2 size={11} aria-hidden="true" />
                            <span>All Romania · Schedule</span>
                          </span>
                        )}
                      </div>

                      <div className="search-result-route">
                        <span>{cleanOrig}</span>
                        <ArrowRight size={13} className="search-route-arrow" aria-hidden="true" />
                        <span>{cleanDest}</span>
                      </div>

                      <div className="search-result-meta tabular-nums">
                        <span className="search-result-times">
                          <Clock size={12} aria-hidden="true" />
                          <span>
                            {depTime} → {arrTime}
                          </span>
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{item.stop_count} stops</span>
                        <span aria-hidden="true">·</span>
                        <span className="search-result-operator">{item.operator}</span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          <p className="search-privacy-footnote">
            Official CFR Călători 2025–2026 dataset (<code>OGL-ROU-1.0</code>). Searches stay in
            session RAM only — zero local storage, zero tracking.
          </p>
        </div>
      </div>
    </div>
  );
}
