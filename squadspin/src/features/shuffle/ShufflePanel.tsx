import { useCallback, useEffect, useMemo, useState } from 'react'
import {
    assignReplacementToSlot,
    balanceTeams,
    formatLineupForChat,
    getCourtPositions,
    getFemaleWarnings,
    getZoneBadge,
    hydrateTeamSlotsFromRows,
    setSlotAttendance,
    swapLineupSlots,
    type LineupSlot,
    type RosterCandidate,
} from './balancer'
import type { GameRosterRow, GameRow, ParticipantRow, Team } from '../setup/types'
import { loadRostersForGames, saveDayLineupsToGames } from '../games/gameRoster'

type ShufflePanelProps = {
    groupName: string
    teams: Team[]
    participants: ParticipantRow[]
    games: GameRow[]
    selectedDateKey: string | null
    onSelectDate: (dateKey: string) => void
    canEdit: boolean
}

function formatPlayerName(row: ParticipantRow): string {
    const p = row.players
    if (!p) return 'Unknown Player'
    return p.last_name ? `${p.first_name} ${p.last_name}` : p.first_name
}

function formatShortDateHeading(dateKey: string): string {
    const [y, m, d] = dateKey.split('-').map(Number)
    if (!y || !m || !d) return dateKey
    const dt = new Date(y, m - 1, d)
    return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function toLocalDateKey(iso: string): string {
    const dt = new Date(iso)
    if (Number.isNaN(dt.getTime())) return iso.slice(0, 10)
    const y = dt.getFullYear()
    const m = String(dt.getMonth() + 1).padStart(2, '0')
    const d = String(dt.getDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
}

const ROTATION_6_ZONES = [
    // Front row (net side)
    4, 6, 2,
    // Back row
    5, 3, 1,
] as const

function applyGhostedParticipants(
    slotsByTeam: Record<string, LineupSlot[]>,
    ghostedIds: ReadonlySet<string>
): Record<string, LineupSlot[]> {
    if (ghostedIds.size === 0) return slotsByTeam

    const next: Record<string, LineupSlot[]> = {}
    for (const [teamId, list] of Object.entries(slotsByTeam)) {
        next[teamId] = list.map((slot) => {
            if (!slot.participantId || !ghostedIds.has(slot.participantId)) {
                return slot
            }
            const courtPos = getCourtPositions(false).find((p) => p.zone === slot.zone)
            return {
                ...slot,
                isGhost: true,
                isAvailable: false,
                participantId: null,
                playerId: null,
                name: 'Unnamed Sub',
                position: courtPos?.label ?? slot.position,
                isFemale: false,
                isSub: true,
            }
        })
    }
    return next
}

export function ShufflePanel({
    groupName,
    teams,
    participants,
    games,
    selectedDateKey,
    onSelectDate,
    canEdit,
}: ShufflePanelProps) {
    const [checkedInIds, setCheckedInIds] = useState<Record<string, boolean>>({})
    const [ghostedIdsByDate, setGhostedIdsByDate] = useState<Record<string, string[]>>({})
    const [lineupsByDate, setLineupsByDate] = useState<
        Record<string, Record<string, LineupSlot[]>>
    >({})
    const [rosterByGameId, setRosterByGameId] = useState<Record<string, GameRosterRow[]>>({})
    const [selectedSlotId, setSelectedSlotId] = useState<string | null>(null)
    const [replacingSlotId, setReplacingSlotId] = useState<string | null>(null)
    const [copied, setCopied] = useState(false)
    const [savingDay, setSavingDay] = useState(false)
    const [saveStatus, setSaveStatus] = useState<string | null>(null)

    const dayBuckets = useMemo(() => {
        const map = new Map<string, GameRow[]>()
        for (const g of games) {
            const key = toLocalDateKey(g.game_date)
            const list = map.get(key) ?? []
            list.push(g)
            map.set(key, list)
        }
        return Array.from(map.entries())
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([dateKey, dayGames]) => ({ dateKey, dayGames }))
    }, [games])

    const activeIndex = useMemo(() => {
        if (dayBuckets.length === 0) return 0
        if (!selectedDateKey) return 0
        const idx = dayBuckets.findIndex((b) => b.dateKey === selectedDateKey)
        return idx >= 0 ? idx : 0
    }, [dayBuckets, selectedDateKey])

    const currentBucket = dayBuckets[activeIndex] ?? null
    const activeDateKey = currentBucket?.dateKey ?? null
    const canGoPrev = dayBuckets.length > 0 && activeIndex > 0
    const canGoNext = dayBuckets.length > 0 && activeIndex < dayBuckets.length - 1

    useEffect(() => {
        setCheckedInIds((prev) => {
            const next: Record<string, boolean> = {}
            for (const row of participants) {
                next[row.id] = prev[row.id] ?? row.is_active
            }
            return next
        })
    }, [participants])

    const candidates: RosterCandidate[] = useMemo(
        () =>
            participants
                .filter((row) => row.players)
                .map((row) => ({
                    participantId: row.id,
                    playerId: row.player_id,
                    name: formatPlayerName(row),
                    isFemale: Boolean(row.players?.is_female),
                    isSub: row.is_sub,
                    isCheckedIn: checkedInIds[row.id] ?? row.is_active,
                    positions: row.players?.positions,
                })),
        [participants, checkedInIds]
    )

    const regulars = candidates.filter((c) => !c.isSub)
    const subs = candidates.filter((c) => c.isSub)

    const teamIds = useMemo(() => teams.map((t) => t.id), [teams])
    const teamLabelsById = useMemo(
        () => Object.fromEntries(teams.map((t) => [t.id, t.name])),
        [teams]
    )

    const slotsByTeam = useMemo(
        () => (activeDateKey ? (lineupsByDate[activeDateKey] ?? {}) : {}),
        [lineupsByDate, activeDateKey]
    )

    const updateActiveSlots = useCallback(
        (updater: (prev: Record<string, LineupSlot[]>) => Record<string, LineupSlot[]>) => {
            if (!activeDateKey) return
            setLineupsByDate((prev) => ({
                ...prev,
                [activeDateKey]: updater(prev[activeDateKey] ?? {}),
            }))
        },
        [activeDateKey]
    )

    const buildBalancedSlots = useCallback(
        (weekSeed: number, ghostedIds: ReadonlySet<string> = new Set()) => {
            if (teamIds.length === 0) return {}
            const drafted = balanceTeams(candidates, {
                teamIds,
                weekNumber: weekSeed,
                minFemalesPerTeam: 2,
                includeLibero: false,
                regularsOnly: true,
            }).slotsByTeam
            return applyGhostedParticipants(drafted, ghostedIds)
        },
        [candidates, teamIds]
    )

    function handleShuffleActiveDay() {
        if (!activeDateKey || teamIds.length === 0) return
        const ghostedSet = new Set(ghostedIdsByDate[activeDateKey] ?? [])
        const nextSlots = buildBalancedSlots(activeIndex + 1, ghostedSet)
        setLineupsByDate((prev) => ({ ...prev, [activeDateKey]: nextSlots }))
        setSelectedSlotId(null)
        setReplacingSlotId(null)
        setSaveStatus(null)
    }

    // Load saved game_roster rows for the selected day; fall back to a one-time draft if empty.
    useEffect(() => {
        let cancelled = false
        setSelectedSlotId(null)
        setReplacingSlotId(null)
        setSaveStatus(null)

        if (!currentBucket || teamIds.length === 0 || candidates.length === 0) {
            setRosterByGameId({})
            return
        }

        const dateKey = currentBucket.dateKey
        const gameIds = currentBucket.dayGames.map((g) => g.id)
        const gameById = new Map(currentBucket.dayGames.map((g) => [g.id, g]))

        void loadRostersForGames(gameIds).then(({ data, error }) => {
            if (cancelled) return
            if (error) {
                setSaveStatus(error)
                return
            }

            const grouped: Record<string, GameRosterRow[]> = {}
            for (const row of data) {
                ; (grouped[row.game_id] ??= []).push(row)
            }
            setRosterByGameId(grouped)

            setLineupsByDate((prev) => {
                const ghostedSet = new Set(ghostedIdsByDate[dateKey] ?? [])

                if (prev[dateKey] && data.length === 0) return prev

                const baseSlots = prev[dateKey] ?? buildBalancedSlots(activeIndex + 1, ghostedSet)
                if (data.length === 0) {
                    return { ...prev, [dateKey]: baseSlots }
                }

                // Group saved rows by explicit team_id, deduplicating by player_id.
                const savedByTeam = new Map<string, Map<string, GameRosterRow>>()
                for (const row of data) {
                    const fallbackTeamId = gameById.get(row.game_id)?.team_id ?? null
                    const resolvedTeamId = row.team_id ?? fallbackTeamId
                    if (!resolvedTeamId) continue

                    let teamMap = savedByTeam.get(resolvedTeamId)
                    if (!teamMap) {
                        teamMap = new Map()
                        savedByTeam.set(resolvedTeamId, teamMap)
                    }
                    teamMap.set(row.player_id, row)
                }

                const hydrated: Record<string, LineupSlot[]> = {}

                for (const team of teams) {
                    const existing = baseSlots[team.id] ?? []
                    const teamSavedMap = savedByTeam.get(team.id)
                    if (!teamSavedMap || teamSavedMap.size === 0) {
                        hydrated[team.id] = existing
                        continue
                    }

                    const savedRows = Array.from(teamSavedMap.values())
                    hydrated[team.id] = hydrateTeamSlotsFromRows(existing, savedRows, candidates)
                }

                return {
                    ...prev,
                    [dateKey]: applyGhostedParticipants(hydrated, ghostedSet),
                }
            })
        })

        return () => {
            cancelled = true
        }
    }, [currentBucket, activeIndex, teamIds, candidates, teams, buildBalancedSlots, ghostedIdsByDate])

    const { femaleCountsByTeam, warnings } = useMemo(
        () => getFemaleWarnings(slotsByTeam, 2),
        [slotsByTeam]
    )

    const assignedParticipantIds = useMemo(() => {
        const ids = new Set<string>()
        for (const list of Object.values(slotsByTeam)) {
            for (const slot of list) {
                if (!slot.isGhost && slot.participantId) ids.add(slot.participantId)
            }
        }
        return ids
    }, [slotsByTeam])

    const availableReplacements = useMemo(
        () =>
            candidates.filter(
                (c) => c.isCheckedIn && !assignedParticipantIds.has(c.participantId)
            ),
        [candidates, assignedParticipantIds]
    )

    function toggleParticipant(participantId: string) {
        if (!canEdit) return
        const nextChecked = !(checkedInIds[participantId] ?? true)
        setCheckedInIds((prev) => ({ ...prev, [participantId]: nextChecked }))
        setSaveStatus(null)

        if (activeDateKey) {
            setGhostedIdsByDate((prev) => {
                const current = new Set(prev[activeDateKey] ?? [])
                if (nextChecked) {
                    current.delete(participantId)
                } else {
                    current.add(participantId)
                }
                return { ...prev, [activeDateKey]: Array.from(current) }
            })
        }

        if (!nextChecked) {
            updateActiveSlots((prev) =>
                applyGhostedParticipants(prev, new Set([participantId]))
            )
        }
    }

    function handleSlotTap(slot: LineupSlot) {
        if (!canEdit) return
        if (!selectedSlotId) {
            setSelectedSlotId(slot.slotId)
            return
        }
        if (selectedSlotId === slot.slotId) {
            setSelectedSlotId(null)
            return
        }
        updateActiveSlots((prev) => swapLineupSlots(prev, selectedSlotId, slot.slotId))
        setSelectedSlotId(null)
        setSaveStatus(null)
    }

    function handleToggleSlotOut(slot: LineupSlot) {
        if (!canEdit) return
        if (slot.isGhost && slot.participantId === null) {
            setReplacingSlotId((cur) => (cur === slot.slotId ? null : slot.slotId))
            return
        }
        if (slot.participantId) {
            const pid = slot.participantId
            setCheckedInIds((prev) => ({ ...prev, [pid]: false }))
            if (activeDateKey) {
                setGhostedIdsByDate((prev) => {
                    const current = new Set(prev[activeDateKey] ?? [])
                    current.add(pid)
                    return { ...prev, [activeDateKey]: Array.from(current) }
                })
            }
        }
        updateActiveSlots((prev) => setSlotAttendance(prev, slot.slotId, false))
        if (selectedSlotId === slot.slotId) setSelectedSlotId(null)
        setSaveStatus(null)
    }

    function handlePickReplacement(slotId: string, candidate: RosterCandidate) {
        setCheckedInIds((prev) => ({ ...prev, [candidate.participantId]: true }))
        if (activeDateKey) {
            setGhostedIdsByDate((prev) => {
                const current = new Set(prev[activeDateKey] ?? [])
                current.delete(candidate.participantId)
                return { ...prev, [activeDateKey]: Array.from(current) }
            })
        }
        updateActiveSlots((prev) => assignReplacementToSlot(prev, slotId, candidate))
        setReplacingSlotId(null)
        setSaveStatus(null)
    }

    async function handleSaveDayLineup() {
        if (!currentBucket || !canEdit) return
        setSavingDay(true)
        setSaveStatus(null)

        const { error } = await saveDayLineupsToGames(
            currentBucket.dayGames,
            slotsByTeam,
            rosterByGameId
        )

        setSavingDay(false)
        if (error) {
            setSaveStatus(error)
            return
        }

        const refreshed = await loadRostersForGames(currentBucket.dayGames.map((g) => g.id))
        if (!refreshed.error) {
            const grouped: Record<string, GameRosterRow[]> = {}
            for (const row of refreshed.data) {
                ; (grouped[row.game_id] ??= []).push(row)
            }
            setRosterByGameId(grouped)
        }

        setSaveStatus(`Saved ${formatShortDateHeading(currentBucket.dateKey)} lineup`)
    }

    async function handleCopyLineup() {
        const label = currentBucket
            ? `${groupName} • ${formatShortDateHeading(currentBucket.dateKey)}`
            : groupName
        const text = formatLineupForChat(label, teamLabelsById, slotsByTeam)
        await navigator.clipboard.writeText(text)
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1800)
    }

    if (teams.length < 2) {
        return (
            <section className="rounded-2xl border border-slate-800 bg-slate-950 p-4 text-sm text-slate-400">
                Add at least 2 teams in <strong className="text-white">+ Setup</strong> to
                run the weekly shuffle.
            </section>
        )
    }

    return (
        <section className="space-y-4">
            <div className="flex flex-col gap-3 rounded-2xl border border-slate-800 bg-slate-950 p-4 sm:grid sm:grid-cols-[1fr_auto_1fr] sm:items-center sm:gap-4">
                <div className="hidden sm:block">
                    {saveStatus && <p className="text-xs text-sky-300">{saveStatus}</p>}
                </div>

                <div className="flex items-center justify-center gap-3 text-center">
                    <button
                        type="button"
                        aria-label="Previous game day"
                        disabled={!canGoPrev}
                        onClick={() => onSelectDate(dayBuckets[activeIndex - 1].dateKey)}
                        className="shrink-0 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm hover:bg-slate-800 disabled:opacity-40"
                    >
                        &lt;
                    </button>

                    <div className="whitespace-nowrap">
                        <h2 className="text-sm font-semibold text-white">
                            {currentBucket
                                ? `${formatShortDateHeading(currentBucket.dateKey)} Lineups`
                                : 'No Scheduled Dates'}
                        </h2>
                        <p className="text-xs leading-snug text-slate-400">
                            {selectedSlotId
                                ? 'Tap another slot to swap'
                                : currentBucket
                                    ? `${currentBucket.dayGames.length} ${currentBucket.dayGames.length === 1 ? 'game' : 'games'
                                    } share this lineup`
                                    : canEdit
                                        ? 'Add a game in Schedule first'
                                        : 'Read-only view'}
                        </p>
                    </div>

                    <button
                        type="button"
                        aria-label="Next game day"
                        disabled={!canGoNext}
                        onClick={() => onSelectDate(dayBuckets[activeIndex + 1].dateKey)}
                        className="shrink-0 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm hover:bg-slate-800 disabled:opacity-40"
                    >
                        &gt;
                    </button>
                </div>

                <div className="flex shrink-0 flex-wrap items-center justify-center gap-2 sm:justify-end">
                    <button
                        type="button"
                        onClick={() => void handleCopyLineup()}
                        className="whitespace-nowrap rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800"
                    >
                        {copied ? 'Copied!' : 'Copy Lineup'}
                    </button>
                    {canEdit && currentBucket && (
                        <>
                            <button
                                type="button"
                                onClick={handleShuffleActiveDay}
                                className="whitespace-nowrap rounded-lg bg-amber-400 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-amber-300"
                            >
                                Shuffle Teams
                            </button>
                            <button
                                type="button"
                                disabled={savingDay}
                                onClick={() => void handleSaveDayLineup()}
                                className="whitespace-nowrap rounded-lg bg-sky-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
                            >
                                {savingDay ? 'Saving...' : 'Save Day'}
                            </button>
                        </>
                    )}
                </div>
            </div>

            {saveStatus && (
                <p className="text-center text-xs text-sky-300 sm:hidden">{saveStatus}</p>
            )}

            {warnings.length > 0 && (
                <div className="space-y-1.5">
                    {warnings.map((w) => (
                        <p
                            key={w.teamId}
                            className="rounded-xl border border-amber-500/40 bg-amber-950/40 px-4 py-2.5 text-xs font-medium text-amber-200"
                        >
                            {teamLabelsById[w.teamId] ?? 'Team'}: {w.message}
                        </p>
                    ))}
                </div>
            )}

            <div className="space-y-4">
                {teams.map((team) => {
                    const slots = slotsByTeam[team.id] ?? []
                    const femaleCount = femaleCountsByTeam[team.id] ?? 0
                    const meetsFemaleRule = femaleCount >= 2

                    return (
                        <div
                            key={team.id}
                            className="rounded-2xl border border-slate-800 bg-slate-950 p-4"
                        >
                            <div className="mb-3 flex items-center justify-between">
                                <h3 className="text-base font-bold text-white">{team.name}</h3>
                                <span
                                    className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${meetsFemaleRule
                                            ? 'bg-emerald-500/15 text-emerald-300'
                                            : 'bg-amber-500/20 text-amber-300'
                                        }`}
                                >
                                    2♀ Min: {femaleCount}/2
                                </span>
                            </div>

                            <div className="rounded-xl border border-slate-700/80 bg-slate-900/40 p-3">
                                <div className="mb-3 flex items-center gap-2">
                                    <div className="h-0.5 flex-1 bg-slate-500/70" />
                                    <span className="text-[10px] font-semibold uppercase tracking-widest text-slate-400">
                                        Net
                                    </span>
                                    <div className="h-0.5 flex-1 bg-slate-500/70" />
                                </div>

                                {([0, 3] as const).map((rowStart) => (
                                    <div key={rowStart}>
                                        {rowStart === 3 && (
                                            <div className="my-3 border-t border-dashed border-slate-600/70" />
                                        )}

                                        <div className="grid grid-cols-3 gap-2">
                                            {ROTATION_6_ZONES.slice(rowStart, rowStart + 3).map((zone) => {
                                                const abbr = getZoneBadge(zone)
                                                const slot = slots.find((s) => s.zone === zone)
                                                if (!slot) return null

                                                const isSelected = selectedSlotId === slot.slotId
                                                const isReplacing = replacingSlotId === slot.slotId
                                                const isSetter = zone === 2

                                                return (
                                                    <div
                                                        key={slot.slotId}
                                                        className={`flex flex-col justify-between rounded-xl border p-2.5 transition ${isSelected
                                                                ? 'border-sky-400 bg-sky-500/15 ring-1 ring-sky-400'
                                                                : slot.isGhost
                                                                    ? 'border-dashed border-amber-500/40 bg-slate-900/60'
                                                                    : isSetter
                                                                        ? 'border-sky-500/50 bg-sky-950/30'
                                                                        : 'border-slate-800 bg-slate-900'
                                                            }`}
                                                    >
                                                        <button
                                                            type="button"
                                                            onClick={() => handleSlotTap(slot)}
                                                            className="min-w-0 text-left"
                                                        >
                                                            <div className="flex items-center justify-between gap-1">
                                                                <span
                                                                    className={`inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1.5 text-[10px] font-bold ${isSetter
                                                                            ? 'bg-sky-500 text-slate-950'
                                                                            : 'bg-slate-800 text-slate-300'
                                                                        }`}
                                                                >
                                                                    {abbr}
                                                                </span>
                                                                <span className="truncate text-[10px] font-medium uppercase tracking-wide text-slate-400">
                                                                    {slot.position}
                                                                </span>
                                                            </div>

                                                            <div className="mt-2 flex flex-wrap items-center gap-1 text-xs font-medium text-white sm:text-sm">
                                                                <span
                                                                    className={`truncate ${slot.isGhost
                                                                            ? 'italic text-amber-300'
                                                                            : ''
                                                                        }`}
                                                                >
                                                                    {slot.name}
                                                                </span>
                                                                {!slot.isGhost && slot.isFemale && (
                                                                    <span className="rounded bg-pink-500/15 px-1.5 py-0.5 text-[10px] text-pink-300">
                                                                        F
                                                                    </span>
                                                                )}
                                                                {!slot.isGhost && slot.isSub && (
                                                                    <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                                                                        Sub
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </button>

                                                        {canEdit && (
                                                            <button
                                                                type="button"
                                                                onClick={() => handleToggleSlotOut(slot)}
                                                                className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-300 hover:border-slate-500 hover:text-white"
                                                            >
                                                                {slot.isGhost ? 'Pick Sub' : 'Out'}
                                                            </button>
                                                        )}

                                                        {isReplacing && (
                                                            <div className="mt-2 space-y-1.5 border-t border-slate-800 pt-2">
                                                                <div className="flex items-center justify-between text-[10px] text-slate-400">
                                                                    <span>Replace</span>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => setReplacingSlotId(null)}
                                                                        className="text-sky-400 hover:underline"
                                                                    >
                                                                        Close
                                                                    </button>
                                                                </div>
                                                                {availableReplacements.length === 0 ? (
                                                                    <p className="text-[11px] text-slate-500">
                                                                        None available
                                                                    </p>
                                                                ) : (
                                                                    <div className="flex flex-col gap-1">
                                                                        {availableReplacements.map((cand) => (
                                                                            <button
                                                                                key={cand.participantId}
                                                                                type="button"
                                                                                onClick={() =>
                                                                                    handlePickReplacement(
                                                                                        slot.slotId,
                                                                                        cand
                                                                                    )
                                                                                }
                                                                                className="truncate rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-left text-[11px] text-white hover:border-sky-400"
                                                                            >
                                                                                {cand.name}
                                                                            </button>
                                                                        ))}
                                                                    </div>
                                                                )}
                                                            </div>
                                                        )}
                                                    </div>
                                                )
                                            })}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )
                })}
            </div>

            {canEdit && (regulars.length > 0 || subs.length > 0) && (
                <div className="grid gap-4 sm:grid-cols-2">
                    <div className="rounded-2xl border border-slate-800 bg-slate-950 p-4">
                        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                            Regulars ({regulars.length})
                        </h3>
                        <ul className="divide-y divide-slate-800/80 text-xs">
                            {regulars.map((c) => {
                                const active = checkedInIds[c.participantId] ?? true
                                return (
                                    <li
                                        key={c.participantId}
                                        className="flex items-center justify-between py-2"
                                    >
                                        <span className={active ? 'text-white' : 'text-slate-500 line-through'}>
                                            {c.name}
                                        </span>
                                        <button
                                            type="button"
                                            onClick={() => toggleParticipant(c.participantId)}
                                            className={`rounded-md border px-2 py-0.5 text-[11px] ${active
                                                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                                                    : 'border-slate-700 bg-slate-900 text-slate-400'
                                                }`}
                                        >
                                            {active ? 'In' : 'Out'}
                                        </button>
                                    </li>
                                )
                            })}
                        </ul>
                    </div>

                    <div className="rounded-2xl border border-slate-800 bg-slate-950 p-4">
                        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                            Subs ({subs.length})
                        </h3>
                        <ul className="divide-y divide-slate-800/80 text-xs">
                            {subs.map((c) => {
                                const active = checkedInIds[c.participantId] ?? true
                                return (
                                    <li
                                        key={c.participantId}
                                        className="flex items-center justify-between py-2"
                                    >
                                        <span className={active ? 'text-white' : 'text-slate-500 line-through'}>
                                            {c.name}
                                        </span>
                                        <button
                                            type="button"
                                            onClick={() => toggleParticipant(c.participantId)}
                                            className={`rounded-md border px-2 py-0.5 text-[11px] ${active
                                                    ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                                                    : 'border-slate-700 bg-slate-900 text-slate-400'
                                                }`}
                                        >
                                            {active ? 'In' : 'Out'}
                                        </button>
                                    </li>
                                )
                            })}
                        </ul>
                    </div>
                </div>
            )}
        </section>
    )
}