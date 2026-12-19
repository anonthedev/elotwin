"use client";

import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Clock,
  Info,
  Search,
  Sparkles,
  Swords,
  X,
} from "lucide-react";
import { motion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  type FormEvent,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  type FeaturedPlatformFilter,
  type FeaturedRatingTierFilter,
  type FeaturedTwinItem,
  filterFeaturedTwins,
} from "@/lib/cache/featured-roster";
import { FEATURED_TWINS } from "@/lib/game/featured-twins";
import {
  getEmptyRecentTwinsSnapshot,
  getRecentTwinsSnapshot,
  removeRecentTwin,
  subscribeRecentTwins,
} from "@/lib/game/recent-twins";
import { buildPlayUrl } from "@/lib/game/rules";
import { useEloTwinStore } from "@/lib/game/store";
import {
  EMPTY_INPUT_ERROR,
  progressStatusMessage,
} from "@/lib/ingestion/messages";
import { buildPrepUrl } from "@/lib/prep/repertoire";
import { cn } from "@/lib/utils";
import { PersonaHarness } from "./PersonaHarness";

interface IngestionFormProps {
  showDebugOutput: boolean;
}

const DEBUG_PREVIEW_LIMIT = 5;
const INITIAL_FEATURED_VISIBLE = 8;

const FALLBACK_FEATURED_ITEMS: FeaturedTwinItem[] = FEATURED_TWINS.map(
  (preset, idx) => ({
    id: preset.id,
    label: preset.label,
    titleBadge: preset.titleBadge,
    pieceGlyph: preset.pieceGlyph,
    targetElo: Number.parseInt(preset.eloHint, 10) || 2000,
    eloHint: preset.eloHint,
    platform: preset.platform,
    platformLabel: preset.platformLabel,
    chesscomUsername: preset.chesscomUsername,
    lichessUsername: preset.lichessUsername,
    tagline: preset.tagline,
    featuredRank: idx + 1,
  }),
);

const PLATFORM_FILTERS: ReadonlyArray<{
  id: FeaturedPlatformFilter;
  label: string;
}> = [
  { id: "all", label: "All" },
  { id: "chesscom", label: "Chess.com" },
  { id: "lichess", label: "Lichess" },
];

const RATING_FILTERS: ReadonlyArray<{
  id: FeaturedRatingTierFilter;
  label: string;
}> = [
  { id: "all", label: "All" },
  { id: "2200+", label: "2200+" },
  { id: "1600-2199", label: "1600–2199" },
  { id: "<1600", label: "<1600" },
];

export function IngestionForm({ showDebugOutput }: IngestionFormProps) {
  const router = useRouter();

  const storedLichess = useEloTwinStore((s) => s.lichessUsername);
  const storedChesscom = useEloTwinStore((s) => s.chesscomUsername);
  const lookupId = useEloTwinStore((s) => s.lookupId);
  const isInitialLoading = useEloTwinStore((s) => s.isInitialLoading);
  const isSyncingMore = useEloTwinStore((s) => s.isSyncingMore);
  const games = useEloTwinStore((s) => s.games);
  const warnings = useEloTwinStore((s) => s.warnings);
  const notices = useEloTwinStore((s) => s.notices);
  const errors = useEloTwinStore((s) => s.errors);
  const startIngestion = useEloTwinStore((s) => s.startIngestion);

  const [lichessUsername, setLichessUsername] = useState(storedLichess);
  const [chesscomUsername, setChesscomUsername] = useState(storedChesscom);
  const [validationError, setValidationError] = useState<string | null>(null);
  const recentTwins = useSyncExternalStore(
    subscribeRecentTwins,
    getRecentTwinsSnapshot,
    getEmptyRecentTwinsSnapshot,
  );

  const [featuredTwins, setFeaturedTwins] = useState<FeaturedTwinItem[]>(
    FALLBACK_FEATURED_ITEMS,
  );
  const [featuredSource, setFeaturedSource] = useState<"fallback" | "supabase">(
    "fallback",
  );
  const [featuredQuery, setFeaturedQuery] = useState("");
  const [platformFilter, setPlatformFilter] =
    useState<FeaturedPlatformFilter>("all");
  const [ratingFilter, setRatingFilter] =
    useState<FeaturedRatingTierFilter>("all");
  const [showAllFeatured, setShowAllFeatured] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/twins/featured")
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            source?: "supabase" | "fallback";
            twins?: FeaturedTwinItem[];
          } | null,
        ) => {
          if (cancelled || !data || !Array.isArray(data.twins)) return;
          if (data.twins.length > 0) {
            setFeaturedTwins(data.twins);
            setFeaturedSource(
              data.source === "supabase" ? "supabase" : "fallback",
            );
          }
        },
      )
      .catch(() => {
        // Keep built-in fallback presets.
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const showFeaturedFilters =
    featuredSource === "supabase" || featuredTwins.length > 4;

  const filteredFeatured = useMemo(
    () =>
      filterFeaturedTwins(featuredTwins, {
        query: featuredQuery,
        platform: platformFilter,
        ratingTier: ratingFilter,
      }),
    [featuredTwins, featuredQuery, platformFilter, ratingFilter],
  );

  const visibleFeatured = showAllFeatured
    ? filteredFeatured
    : filteredFeatured.slice(0, INITIAL_FEATURED_VISIBLE);

  function handleResetFeaturedFilters() {
    setFeaturedQuery("");
    setPlatformFilter("all");
    setRatingFilter("all");
    setShowAllFeatured(false);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedLichess = lichessUsername.trim();
    const trimmedChesscom = chesscomUsername.trim();

    if (!trimmedLichess && !trimmedChesscom) {
      setValidationError(EMPTY_INPUT_ERROR);
      return;
    }

    setValidationError(null);
    router.push(buildPlayUrl(trimmedChesscom, trimmedLichess));
  }

  function handleOpeningPrep() {
    const trimmedLichess = lichessUsername.trim();
    const trimmedChesscom = chesscomUsername.trim();

    if (!trimmedLichess && !trimmedChesscom) {
      setValidationError(EMPTY_INPUT_ERROR);
      return;
    }

    setValidationError(null);
    router.push(buildPrepUrl(trimmedChesscom, trimmedLichess));
  }

  function handleDevInlineLoad() {
    const trimmedLichess = lichessUsername.trim();
    const trimmedChesscom = chesscomUsername.trim();

    if (!trimmedLichess && !trimmedChesscom) {
      setValidationError(EMPTY_INPUT_ERROR);
      return;
    }

    setValidationError(null);
    void startIngestion(trimmedLichess, trimmedChesscom);
  }

  function handleRemoveRecent(key: string) {
    removeRecentTwin(key);
  }

  const lichessCount = games.filter((g) => g.platform === "lichess").length;
  const chesscomCount = games.filter((g) => g.platform === "chesscom").length;
  const playHref = buildPlayUrl(storedChesscom, storedLichess);

  return (
    <div className="flex flex-col gap-9">
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.32, ease: "easeOut" }}
      >
        <Card className="editorial-card relative overflow-hidden border-brass/30">
          <div
            className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-transparent via-brass/70 to-transparent"
            aria-hidden="true"
          />
          <CardHeader>
            <CardTitle className="font-serif text-2xl font-normal tracking-tight">
              Challenge any player&apos;s twin
            </CardTitle>
            <CardDescription>
              Enter a Chess.com username, a Lichess username, or combine both
              accounts into a single repertoire.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="flex flex-col gap-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-2">
                  <Label
                    htmlFor="chesscomUsername"
                    className="text-xs uppercase tracking-wider text-muted-foreground"
                  >
                    Chess.com username
                  </Label>
                  <Input
                    id="chesscomUsername"
                    name="chesscomUsername"
                    type="text"
                    placeholder="e.g. Hikaru"
                    value={chesscomUsername}
                    onChange={(e) => {
                      setChesscomUsername(e.target.value);
                      if (validationError) setValidationError(null);
                    }}
                    autoComplete="off"
                    className="h-10 bg-background/60"
                  />
                </div>

                <div className="flex flex-col gap-2">
                  <Label
                    htmlFor="lichessUsername"
                    className="text-xs uppercase tracking-wider text-muted-foreground"
                  >
                    Lichess username
                  </Label>
                  <Input
                    id="lichessUsername"
                    name="lichessUsername"
                    type="text"
                    placeholder="e.g. EricRosen"
                    value={lichessUsername}
                    onChange={(e) => {
                      setLichessUsername(e.target.value);
                      if (validationError) setValidationError(null);
                    }}
                    autoComplete="off"
                    className="h-10 bg-background/60"
                  />
                </div>
              </div>

              {validationError && (
                <Alert variant="destructive">
                  <AlertCircle className="size-4" />
                  <AlertDescription>{validationError}</AlertDescription>
                </Alert>
              )}

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <Button type="submit" variant="brass" size="lg">
                  <Swords className="size-4" />
                  Play twin
                </Button>

                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  onClick={handleOpeningPrep}
                >
                  <BookOpen className="size-4" />
                  Opening prep
                </Button>

                {showDebugOutput && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={isInitialLoading}
                    onClick={handleDevInlineLoad}
                  >
                    {isInitialLoading ? "Loading..." : "Load on page (dev)"}
                  </Button>
                )}

                {showDebugOutput && games.length >= 100 && (
                  <Button asChild variant="secondary">
                    <Link href={playHref}>
                      Open loaded twin
                      <ArrowRight className="size-4" />
                    </Link>
                  </Button>
                )}
              </div>
            </form>
          </CardContent>
        </Card>
      </motion.div>

      {recentTwins.length > 0 && (
        <section className="flex flex-col gap-3.5">
          <div className="flex items-center gap-2">
            <Clock className="size-4 text-brass" />
            <h2 className="font-mono text-xs font-semibold uppercase tracking-widest text-muted-foreground">
              Recent twins
            </h2>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {recentTwins.map((entry, idx) => {
              const href = buildPlayUrl(
                entry.chesscomUsername,
                entry.lichessUsername,
              );
              const platforms: string[] = [];
              if (entry.chesscomUsername) platforms.push("Chess.com");
              if (entry.lichessUsername) platforms.push("Lichess");

              return (
                <motion.div
                  key={entry.key}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.25, delay: idx * 0.04 }}
                  whileHover={{ y: -2 }}
                >
                  <Card className="editorial-card group relative h-full gap-2.5 py-4 transition-colors hover:border-brass/50">
                    <div className="flex items-start justify-between gap-2 px-4">
                      <Link
                        href={href}
                        className="flex min-w-0 flex-1 items-center gap-3 focus-visible:outline-none"
                      >
                        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-brass/40 bg-secondary font-serif text-lg text-brass">
                          {entry.displayName.slice(0, 1).toUpperCase()}
                        </div>
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <span className="truncate font-semibold tracking-tight transition-colors group-hover:text-brass">
                            {entry.displayName}
                          </span>
                          <span className="text-muted-foreground truncate font-mono text-[11px]">
                            {entry.targetEloDisplay}
                          </span>
                        </div>
                      </Link>

                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="text-muted-foreground hover:text-foreground size-7 shrink-0"
                        aria-label={`Remove ${entry.displayName}`}
                        title="Remove"
                        onClick={() => handleRemoveRecent(entry.key)}
                      >
                        <X className="size-3.5" />
                      </Button>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-1">
                      <div className="flex flex-wrap gap-1.5">
                        {platforms.map((p) => (
                          <Badge
                            key={p}
                            variant="secondary"
                            className="font-mono text-[10px]"
                          >
                            {p}
                          </Badge>
                        ))}
                      </div>
                      <span className="text-muted-foreground font-mono text-[11px]">
                        {entry.gameCount} games
                      </span>
                    </div>
                  </Card>
                </motion.div>
              );
            })}
          </div>
        </section>
      )}

      <section className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="size-4 text-brass" />
            <h2 className="font-mono text-xs font-semibold uppercase tracking-widest text-muted-foreground">
              Featured twins
            </h2>
            {featuredSource === "supabase" && (
              <Badge
                variant="outline"
                className="border-felt/50 font-mono text-[10px] text-felt-soft"
              >
                {featuredTwins.length} instant-load
              </Badge>
            )}
          </div>
        </div>

        {showFeaturedFilters && (
          <div className="bg-card/80 flex flex-col gap-3 rounded-xl border border-border/80 p-3.5">
            <div className="relative">
              <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
              <Input
                type="search"
                value={featuredQuery}
                onChange={(e) => {
                  setFeaturedQuery(e.target.value);
                  setShowAllFeatured(false);
                }}
                placeholder="Search featured players..."
                className="bg-background/60 pl-9"
              />
            </div>

            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-muted-foreground mr-1 font-mono text-[10px] uppercase tracking-wider">
                  Platform
                </span>
                {PLATFORM_FILTERS.map((opt) => (
                  <Button
                    key={opt.id}
                    type="button"
                    size="sm"
                    variant={platformFilter === opt.id ? "default" : "outline"}
                    onClick={() => {
                      setPlatformFilter(opt.id);
                      setShowAllFeatured(false);
                    }}
                    className="h-7 px-2.5 text-xs"
                  >
                    {opt.label}
                  </Button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-muted-foreground mr-1 font-mono text-[10px] uppercase tracking-wider">
                  Rating tier
                </span>
                {RATING_FILTERS.map((opt) => (
                  <Button
                    key={opt.id}
                    type="button"
                    size="sm"
                    variant={ratingFilter === opt.id ? "default" : "outline"}
                    onClick={() => {
                      setRatingFilter(opt.id);
                      setShowAllFeatured(false);
                    }}
                    className="h-7 px-2.5 text-xs"
                  >
                    {opt.label}
                  </Button>
                ))}
              </div>
            </div>
          </div>
        )}

        {visibleFeatured.length === 0 ? (
          <Card className="items-center gap-3 py-8 text-center">
            <p className="text-muted-foreground text-sm">
              No featured twins match your filters.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleResetFeaturedFilters}
            >
              Reset filters
            </Button>
          </Card>
        ) : (
          <div className="grid gap-3.5 sm:grid-cols-2">
            {visibleFeatured.map((preset, idx) => (
              <motion.div
                key={preset.id}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  duration: 0.25,
                  delay: Math.min(idx, 7) * 0.04,
                }}
                whileHover={{ y: -2 }}
              >
                <Link
                  href={buildPlayUrl(
                    preset.chesscomUsername,
                    preset.lichessUsername,
                  )}
                  className="group block h-full focus-visible:outline-none"
                >
                  <Card className="editorial-card group-hover:border-brass/55 group-focus-visible:ring-ring/50 h-full gap-3 py-4 transition-colors group-focus-visible:ring-[3px]">
                    <CardHeader className="px-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-brass/50 bg-cream font-serif text-xl text-[#141513] shadow-[2px_2px_0_rgba(0,0,0,0.3)] transition-transform group-hover:scale-105">
                            {preset.pieceGlyph}
                          </div>
                          <div className="flex flex-col gap-0.5">
                            <div className="flex items-center gap-1.5">
                              <span
                                className={cn(
                                  "rounded px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-wide",
                                  preset.titleBadge === "CLUB"
                                    ? "bg-felt text-[#f5efe3]"
                                    : "bg-crimson text-[#f5efe3]",
                                )}
                              >
                                {preset.titleBadge}
                              </span>
                              <CardTitle className="text-base transition-colors group-hover:text-brass">
                                {preset.label}
                              </CardTitle>
                            </div>
                            <span className="text-muted-foreground font-mono text-[11px]">
                              {preset.eloHint} Maia · {preset.platformLabel}
                              {preset.gameCount
                                ? ` · ${preset.gameCount.toLocaleString()} games`
                                : ""}
                            </span>
                          </div>
                        </div>
                      </div>
                      <CardDescription className="pt-1.5 text-xs leading-relaxed">
                        {preset.tagline}
                      </CardDescription>
                    </CardHeader>

                    <CardContent className="mt-auto flex items-center justify-between px-4 pt-1">
                      <div
                        className="grid h-2 w-16 grid-cols-8 overflow-hidden rounded-full border border-border/60 opacity-75"
                        aria-hidden="true"
                      >
                        {Array.from({ length: 8 }).map((_, sqIdx) => (
                          <span
                            key={sqIdx}
                            className={
                              sqIdx % 2 === 0 ? "bg-[#eeeed2]" : "bg-[#4f7959]"
                            }
                          />
                        ))}
                      </div>

                      <span className="text-brass inline-flex items-center gap-1 text-xs font-semibold">
                        Sit at the board
                        <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" />
                      </span>
                    </CardContent>
                  </Card>
                </Link>
              </motion.div>
            ))}
          </div>
        )}

        {filteredFeatured.length > INITIAL_FEATURED_VISIBLE && (
          <div className="flex justify-center pt-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setShowAllFeatured((prev) => !prev)}
            >
              {showAllFeatured ? (
                <>
                  <ChevronUp className="size-4" />
                  Show fewer
                </>
              ) : (
                <>
                  <ChevronDown className="size-4" />
                  Show all ({filteredFeatured.length})
                </>
              )}
            </Button>
          </div>
        )}
      </section>

      {showDebugOutput && (
        <div className="flex flex-col gap-4">
          {notices.length > 0 && (
            <Alert variant="info">
              <Info className="size-4" />
              <AlertDescription>
                {notices.map((message, index) => (
                  <p key={`${index}-${message}`}>{message}</p>
                ))}
              </AlertDescription>
            </Alert>
          )}

          {warnings.length > 0 && (
            <Alert variant="warning">
              <AlertTriangle className="size-4" />
              <AlertDescription>
                {warnings.map((warning) => (
                  <p key={`${warning.platform}-${warning.code}`}>
                    {warning.message}
                  </p>
                ))}
              </AlertDescription>
            </Alert>
          )}

          {errors.length > 0 && (
            <Alert variant="destructive">
              <AlertCircle className="size-4" />
              <AlertDescription>
                {errors.map((message, index) => (
                  <p key={`${index}-${message}`}>{message}</p>
                ))}
              </AlertDescription>
            </Alert>
          )}

          {games.length > 0 && (
            <p className="text-sm font-medium">
              {progressStatusMessage(games.length, isSyncingMore)}
            </p>
          )}

          {games.length >= 100 && (
            <PersonaHarness games={games} lookupId={lookupId} />
          )}

          {games.length >= 100 && (
            <Card
              data-testid="normalized-output-preview"
              className="gap-2 bg-muted/40 py-4"
            >
              <CardHeader className="px-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="font-semibold uppercase tracking-wide">
                    Normalized output preview (dev only)
                  </span>
                  <span>
                    Total: {games.length} (Chess.com: {chesscomCount}, Lichess:{" "}
                    {lichessCount}) — showing first{" "}
                    {Math.min(DEBUG_PREVIEW_LIMIT, games.length)}
                  </span>
                </div>
              </CardHeader>
              <CardContent className="px-4">
                <pre className="max-h-96 overflow-auto rounded-md bg-zinc-950 p-3 font-mono text-xs text-zinc-100">
                  {JSON.stringify(games.slice(0, DEBUG_PREVIEW_LIMIT), null, 2)}
                </pre>
              </CardContent>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
