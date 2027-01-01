import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { loadRostersForGames, saveTeamLineupToGame } from '../features/games/gameRoster'
import {
    balanceTeams,
    getFemaleWarnings,
    getZoneBadge,
    hydrateTeamSlotsFromRows,
    swapLineupSlots,
    type LineupSlot,
    type RosterCandidate,
} from '../features/shuffle/balancer'
import type { GameRow, ParticipantRow, Team } from '../features/setup/types'

type ScoreRow = {
    id?: string
    game_id: string
    set_num: number
    team_points: number
    opponent_points: number
    is_complete: boolean
}

type GameDetailPageProps = {
    game: GameRow
    dayGames: GameRow[]
    teams: Team[]
    participants: ParticipantRow[]
    canEdit: boolean
    onBack: () => void
    onSelectGame: (game: GameRow) => void
    onSaved?: () => void
    onDeleted?: () => void
}

const COURT_SLOTS = [
    // Front row (net side)
    { zone: 4, abbr: getZoneBadge(4) }, // M2
    { zone: 6, abbr: getZoneBadge(6) }, // P2
    { zone: 2, abbr: getZoneBadge(2) }, // S
    // Back row
    { zone: 5, abbr: getZoneBadge(5) }, // Opp
    { zone: 3, abbr: getZoneBadge(3) }, // P1
    { zone: 1, abbr: getZoneBadge(1) }, // M1
] as const

function formatShortDate(iso: string): string {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return iso.slice(0, 10)
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }).toUpperCase()
}

function formatTime(iso: string): string {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

function toDateTimeLocalValue(iso: string): string {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function formatPlayerName(row: ParticipantRow): string {
    const p = row.players
    if (!p) return 'Unknown Player'
    return p.last_name ? `${p.first_name} ${p.last_name}` : p.first_name
}

export function GameDetailPage({
    game,
    dayGames,
    teams,
    participants,
    canEdit,
    onBack,
    onSelectGame,
    onSaved,
    onDeleted,
}: GameDetailPageProps) {
    const primaryTeamId = game.team_id ?? teams[0]?.id ?? ''

    const teamById = useMemo(
        () => Object.fromEntries(teams.map((t) => [t.id, t])),
        [teams]
    )

    const teamLabel = teamById[primaryTeamId]?.name ?? 'Team'
    const opponentLabel = game.is_internal
        ? (game.opponent_team_id ? (teamById[game.opponent_team_id]?.name ?? 'Opponent') : 'Internal')
        : (game.opponent ?? 'Opponent')

    // Only show this team's games for the selected match night (G1, G2, ...)
    const teamDayGames = useMemo(() => {
        return dayGames
            .filter(
                (g) =>
                    g.team_id === primaryTeamId ||
                    (g.is_internal && g.opponent_team_id === primaryTeamId)
            )
            .sort((a, b) => (a.game_num ?? 0) - (b.game_num ?? 0))
    }, [dayGames, primaryTeamId])

    const [slotsByTeam, setSlotsByTeam] = useState<Record<string, LineupSlot[]>>({})
    const [selectedSlotId, setSelectedSlotId] = useState<string | null>(null)
    const [sets, setSets] = useState<ScoreRow[]>([
        { game_id: game.id, set_num: 1, team_points: 0, opponent_points: 0, is_complete: false },
        { game_id: game.id, set_num: 2, team_points: 0, opponent_points: 0, is_complete: false },
        { game_id: game.id, set_num: 3, team_points: 0, opponent_points: 0, is_complete: false },
    ])
    const [saving, setSaving] = useState(false)
    const [statusMsg, setStatusMsg] = useState<string | null>(null)

    // Edit Game state
    const [editingGame, setEditingGame] = useState(false)
    const [editDateTime, setEditDateTime] = useState(() => toDateTimeLocalValue(game.game_date))
    const [editGameNum, setEditGameNum] = useState(String(game.game_num ?? 1))
    const [editCourtNum, setEditCourtNum] = useState(String(game.court_num ?? ''))
    const [editTeamId, setEditTeamId] = useState(game.team_id ?? primaryTeamId)
    const [editIsInternal, setEditIsInternal] = useState(Boolean(game.is_internal))
    const [editOpponentTeamId, setEditOpponentTeamId] = useState(game.opponent_team_id ?? '')
    const [editOpponent, setEditOpponent] = useState(game.opponent ?? '')
    const [updatingGame, setUpdatingGame] = useState(false)

    // Delete Game state
    const [confirmDelete, setConfirmDelete] = useState(false)
    const [deletingGame, setDeletingGame] = useState(false)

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
                    isCheckedIn: row.is_active,
                    positions: row.players?.positions,
                })),
        [participants]
    )

    // Sync edit form when switching between games
    useEffect(() => {
        setEditingGame(false)
        setConfirmDelete(false)
        setEditDateTime(toDateTimeLocalValue(game.game_date))
        setEditGameNum(String(game.game_num ?? 1))
        setEditCourtNum(String(game.court_num ?? ''))
        setEditTeamId(game.team_id ?? primaryTeamId)
        setEditIsInternal(Boolean(game.is_internal))
        setEditOpponentTeamId(game.opponent_team_id ?? '')
        setEditOpponent(game.opponent ?? '')
    }, [game, primaryTeamId])

    // Hydrate saved game_roster rows and scores for this game; fallback to balanced draft if empty.
    useEffect(() => {
        let cancelled = false
        setSelectedSlotId(null)
        setStatusMsg(null)

        if (!primaryTeamId) return

        void loadRostersForGames([game.id]).then(({ data }) => {
            if (cancelled) return

            const teamIds = teams.map((t) => t.id)
            const draft = balanceTeams(candidates, {
                teamIds: teamIds.length > 0 ? teamIds : [primaryTeamId],
                weekNumber: game.game_num ?? 1,
                minFemalesPerTeam: 2,
                includeLibero: false,
            }).slotsByTeam

            const savedForTeam = data.filter(
                (r) => r.team_id === primaryTeamId || (!r.team_id && game.team_id === primaryTeamId)
            )

            if (savedForTeam.length > 0) {
                const base = draft[primaryTeamId] ?? []
                draft[primaryTeamId] = hydrateTeamSlotsFromRows(base, savedForTeam, candidates)
            }

            setSlotsByTeam(draft)
        })

        void supabase
            .from('scores')
            .select('id, game_id, set_num, team_points, opponent_points, is_complete')
            .eq('game_id', game.id)
            .order('set_num', { ascending: true })
            .then(({ data: scoreData, error: scoreErr }) => {
                if (cancelled || scoreErr) return
                if (scoreData && scoreData.length > 0) {
                    setSets(scoreData as ScoreRow[])
                } else {
                    setSets([
                        { game_id: game.id, set_num: 1, team_points: 0, opponent_points: 0, is_complete: false },
                        { game_id: game.id, set_num: 2, team_points: 0, opponent_points: 0, is_complete: false },
                        { game_id: game.id, set_num: 3, team_points: 0, opponent_points: 0, is_complete: false },
                    ])
                }
            })

        return () => {
            cancelled = true
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [game.id, primaryTeamId, participants.length])

    const { femaleCountsByTeam } = useMemo(() => getFemaleWarnings(slotsByTeam, 2), [slotsByTeam])
    const activeFemaleCount = femaleCountsByTeam[primaryTeamId] ?? 0
    const activeSlots = slotsByTeam[primaryTeamId] ?? []

    function handleShuffle() {
        if (!canEdit || !primaryTeamId) return
        const teamIds = teams.map((t) => t.id)
        const result = balanceTeams(candidates, {
            teamIds: teamIds.length > 0 ? teamIds : [primaryTeamId],
            weekNumber: (game.game_num ?? 1) + Math.floor(Math.random() * 50),
            minFemalesPerTeam: 2,
            includeLibero: false,
        })
        setSlotsByTeam(result.slotsByTeam)
        setSelectedSlotId(null)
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
        setSlotsByTeam((prev) => swapLineupSlots(prev, selectedSlotId, slot.slotId))
        setSelectedSlotId(null)
    }

    function adjustSetScore(setKey: string, side: 'team' | 'opp', delta: number) {
        if (!canEdit) return
        setSets((prev) =>
            prev.map((s, idx) => {
                const key = s.id ?? `set-${s.set_num}-${idx}`
                if (key !== setKey) return s
                return side === 'team'
                    ? { ...s, team_points: Math.max(0, s.team_points + delta) }
                    : { ...s, opponent_points: Math.max(0, s.opponent_points + delta) }
            })
        )
    }

    function toggleSetComplete(setKey: string) {
        if (!canEdit) return
        setSets((prev) =>
            prev.map((s, idx) => {
                const key = s.id ?? `set-${s.set_num}-${idx}`
                return key === setKey ? { ...s, is_complete: !s.is_complete } : s
            })
        )
    }

    function handleAddSet() {
        if (!canEdit) return
        const nextNum = sets.reduce((max, s) => Math.max(max, s.set_num), 0) + 1
        setSets((prev) => [
            ...prev,
            {
                id: `s-${Date.now()}`,
                game_id: game.id,
                set_num: nextNum,
                team_points: 0,
                opponent_points: 0,
                is_complete: false,
            },
        ])
    }

    async function handleSave() {
        if (!canEdit) return
        setSaving(true)
        setStatusMsg(null)

        if (primaryTeamId) {
            const { error } = await saveTeamLineupToGame(
                game.id,
                primaryTeamId,
                slotsByTeam[primaryTeamId] ?? []
            )
            if (error) {
                setSaving(false)
                setStatusMsg(error)
                return
            }
        }

        const scorePayload = sets.map((s) => ({
            ...(s.id && !s.id.startsWith('s-') ? { id: s.id } : {}),
            game_id: game.id,
            set_num: s.set_num,
            team_points: s.team_points,
            opponent_points: s.opponent_points,
            is_complete: s.is_complete,
        }))

        const { error: scoreSaveErr } = await supabase
            .from('scores')
            .upsert(scorePayload, { onConflict: 'game_id,set_num' })

        if (scoreSaveErr) {
            setSaving(false)
            setStatusMsg(scoreSaveErr.message)
            return
        }

        setSaving(false)
        setStatusMsg('Saved')
        onSaved?.()
    }

    async function handleUpdateGame(e: React.FormEvent) {
        e.preventDefault()
        if (!canEdit) return
        setUpdatingGame(true)
        setStatusMsg(null)

        const parsedDate = editDateTime ? new Date(editDateTime) : new Date(game.game_date)
        const nextGameNum = Math.max(1, Number.parseInt(editGameNum, 10) || 1)
        const trimmedCourt = editCourtNum.trim()
        const nextCourtNum = trimmedCourt ? Number.parseInt(trimmedCourt, 10) || null : null

        const payload = {
            game_date: Number.isNaN(parsedDate.getTime()) ? game.game_date : parsedDate.toISOString(),
            game_num: nextGameNum,
            court_num: nextCourtNum,
            team_id: editTeamId || null,
            is_internal: editIsInternal,
            opponent_team_id: editIsInternal ? (editOpponentTeamId || null) : null,
            opponent: editIsInternal ? null : (editOpponent.trim() || 'Opponent'),
        }

        const { error } = await supabase
            .from('games')
            .update(payload)
            .eq('id', game.id)

        setUpdatingGame(false)
        if (error) {
            setStatusMsg(error.message)
            return
        }

        setEditingGame(false)
        setStatusMsg('Game updated')
        onSaved?.()
    }

    async function handleDeleteGame() {
        if (!canEdit) return
        setDeletingGame(true)
        setStatusMsg(null)

        const { error: scoresErr } = await supabase.from('scores').delete().eq('game_id', game.id)
        if (scoresErr) {
            setDeletingGame(false)
            setStatusMsg(scoresErr.message)
            return
        }

        const { error: rosterErr } = await supabase.from('game_roster').delete().eq('game_id', game.id)
        if (rosterErr) {
            setDeletingGame(false)
            setStatusMsg(rosterErr.message)
            return
        }

        const { error: gameErr } = await supabase.from('games').delete().eq('id', game.id)
        setDeletingGame(false)

        if (gameErr) {
            setStatusMsg(gameErr.message)
            return
        }

        if (onDeleted) {
            onDeleted()
        } else {
            onSaved?.()
            onBack()
        }
    }

    return (
        <div className="mx-auto max-w-md space-y-4 rounded-[28px] border border-slate-800 bg-slate-950 p-4 text-white shadow-2xl">
            {/* Top Bar */}
            <header className="flex items-center justify-between gap-2">
                <button
                    type="button"
                    onClick={onBack}
                    aria-label="Back to schedule"
                    className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-800 bg-slate-900 text-lg text-slate-200 hover:bg-slate-800"
                >
                    &lt;
                </button>

                <div className="text-center">
                    <div className="text-sm font-semibold tracking-wide text-white">
                        {formatShortDate(game.game_date)}
                    </div>
                    <div className="text-[11px] font-medium text-sky-300">{teamLabel}</div>
                </div>

                {canEdit ? (
                    <div className="flex items-center gap-1.5">
                        <button
                            type="button"
                            onClick={() => setEditingGame((v) => !v)}
                            className={`rounded-xl border px-3 py-2 text-xs font-semibold ${editingGame
                                ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                                : 'border-slate-700 bg-slate-900 text-slate-200 hover:border-slate-500'
                                }`}
                        >
                            Edit
                        </button>
                        <button
                            type="button"
                            disabled={saving}
                            onClick={() => void handleSave()}
                            className="rounded-xl border border-sky-400/50 bg-sky-500/20 px-3 py-2 text-xs font-semibold text-sky-200 hover:bg-sky-500/30 disabled:opacity-50"
                        >
                            {saving ? 'Saving...' : '✓ Save'}
                        </button>
                    </div>
                ) : (
                    <span className="rounded-xl border border-slate-800 px-3 py-2 text-xs text-slate-400">
                        View
                    </span>
                )}
            </header>

            {statusMsg && (
                <p className="rounded-xl border border-sky-500/30 bg-sky-950/40 px-3 py-1.5 text-center text-xs text-sky-300">
                    {statusMsg}
                </p>
            )}

            {/* Edit Game Form */}
            {canEdit && editingGame && (
                <form
                    onSubmit={(e) => void handleUpdateGame(e)}
                    className="space-y-3 rounded-2xl border border-amber-500/40 bg-slate-900/90 p-3.5 text-xs"
                >
                    <div className="flex items-center justify-between">
                        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                            Edit Game Details
                        </h2>
                        <button
                            type="button"
                            onClick={() => setEditingGame(false)}
                            className="text-slate-400 hover:text-white"
                        >
                            Cancel
                        </button>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        <label className="space-y-1 sm:col-span-2">
                            <span className="text-[11px] text-slate-400">Date &amp; Time</span>
                            <input
                                type="datetime-local"
                                value={editDateTime}
                                onChange={(e) => setEditDateTime(e.target.value)}
                                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
                            />
                        </label>

                        <label className="space-y-1">
                            <span className="text-[11px] text-slate-400">Game #</span>
                            <input
                                type="number"
                                min={1}
                                value={editGameNum}
                                onChange={(e) => setEditGameNum(e.target.value)}
                                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
                            />
                        </label>

                        <label className="space-y-1">
                            <span className="text-[11px] text-slate-400">Court #</span>
                            <input
                                type="number"
                                min={1}
                                value={editCourtNum}
                                onChange={(e) => setEditCourtNum(e.target.value)}
                                placeholder="Optional"
                                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
                            />
                        </label>

                        <label className="space-y-1 sm:col-span-2">
                            <span className="text-[11px] text-slate-400">Team</span>
                            <select
                                value={editTeamId}
                                onChange={(e) => setEditTeamId(e.target.value)}
                                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
                            >
                                {teams.map((t) => (
                                    <option key={t.id} value={t.id}>
                                        {t.name}
                                    </option>
                                ))}
                            </select>
                        </label>

                        <label className="flex items-center gap-2 sm:col-span-2">
                            <input
                                type="checkbox"
                                checked={editIsInternal}
                                onChange={(e) => setEditIsInternal(e.target.checked)}
                                className="rounded border-slate-700 bg-slate-950"
                            />
                            <span className="text-slate-200">Internal matchup (vs another team)</span>
                        </label>

                        {editIsInternal ? (
                            <label className="space-y-1 sm:col-span-2">
                                <span className="text-[11px] text-slate-400">Opponent Team</span>
                                <select
                                    value={editOpponentTeamId}
                                    onChange={(e) => setEditOpponentTeamId(e.target.value)}
                                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
                                >
                                    <option value="">Select team</option>
                                    {teams
                                        .filter((t) => t.id !== editTeamId)
                                        .map((t) => (
                                            <option key={t.id} value={t.id}>
                                                {t.name}
                                            </option>
                                        ))}
                                </select>
                            </label>
                        ) : (
                            <label className="space-y-1 sm:col-span-2">
                                <span className="text-[11px] text-slate-400">Opponent Name</span>
                                <input
                                    type="text"
                                    value={editOpponent}
                                    onChange={(e) => setEditOpponent(e.target.value)}
                                    placeholder="Opponent"
                                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
                                />
                            </label>
                        )}
                    </div>

                    <button
                        type="submit"
                        disabled={updatingGame}
                        className="w-full rounded-lg bg-amber-400 px-3 py-2 text-xs font-bold text-slate-950 hover:bg-amber-300 disabled:opacity-50"
                    >
                        {updatingGame ? 'Updating...' : 'Update Game'}
                    </button>
                </form>
            )}

            {/* Lineup & Positions Court Card */}
            <section className="space-y-2.5 rounded-2xl border border-slate-800 bg-slate-900/70 p-3.5">
                <div className="flex items-center justify-between gap-2">
                    <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        Lineup &amp; Positions
                    </h2>
                    <div className="flex items-center gap-2">
                        <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${activeFemaleCount >= 2
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-amber-500/20 text-amber-300'
                                }`}
                        >
                            2♀ Min: {activeFemaleCount >= 2 ? '✓' : '!'} ({activeFemaleCount}/2)
                        </span>
                        {canEdit && (
                            <button
                                type="button"
                                onClick={handleShuffle}
                                className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-sky-400"
                            >
                                Shuffle
                            </button>
                        )}
                    </div>
                </div>

                <p className="rounded-lg border border-slate-800 bg-slate-950/70 px-2.5 py-1.5 text-center text-[11px] text-slate-400">
                    {selectedSlotId
                        ? 'Tap another player slot to swap'
                        : 'Tap any two players below to swap positions'}
                </p>

                <div className="grid grid-cols-3 gap-2">
                    {COURT_SLOTS.map(({ zone, abbr }) => {
                        const slot = activeSlots.find((s) => s.zone === zone)
                        if (!slot) return null
                        const isSelected = selectedSlotId === slot.slotId

                        return (
                            <button
                                key={slot.slotId}
                                type="button"
                                onClick={() => handleSlotTap(slot)}
                                className={`flex min-h-[68px] flex-col items-center justify-center rounded-xl border p-2 text-center transition ${isSelected
                                    ? 'border-sky-400 bg-sky-500/20 ring-1 ring-sky-400'
                                    : slot.isGhost
                                        ? 'border-dashed border-amber-500/40 bg-slate-950/70'
                                        : 'border-slate-700/80 bg-slate-950 hover:border-slate-500'
                                    }`}
                            >
                                <span className="text-[10px] font-semibold text-slate-400">
                                    {zone} ({abbr})
                                </span>
                                <span
                                    className={`mt-0.5 line-clamp-1 text-xs font-semibold ${slot.isGhost ? 'italic text-amber-300' : 'text-white'
                                        }`}
                                >
                                    {slot.name}
                                </span>
                                {slot.isGhost && (
                                    <span className="text-[9px] text-slate-500">Unnamed Fill-In</span>
                                )}
                            </button>
                        )
                    })}
                </div>
            </section>

            {/* Filtered Team Game Tabs (G1, G2, +) & Score Pad */}
            <section className="space-y-2.5">
                <div className="flex items-center gap-1.5 overflow-x-auto">
                    {teamDayGames.map((g) => {
                        const isCurrent = g.id === game.id
                        return (
                            <button
                                key={g.id}
                                type="button"
                                onClick={() => onSelectGame(g)}
                                className={`rounded-lg border px-3 py-1 text-xs font-semibold ${isCurrent
                                    ? 'border-sky-400 bg-sky-500/20 text-white'
                                    : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-white'
                                    }`}
                            >
                                G{g.game_num ?? 1}
                            </button>
                        )
                    })}
                    <button
                        type="button"
                        onClick={onBack}
                        className="rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1 text-xs text-slate-400 hover:text-white"
                        title="Back to schedule"
                    >
                        +
                    </button>
                </div>

                <div className="space-y-2.5 rounded-2xl border border-slate-800 bg-slate-900/70 p-3.5">
                    {/* Row 1: Time & Court meta */}
                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                        <span>
                            {formatTime(game.game_date)}
                            {game.court_num ? ` · Court ${game.court_num}` : ''}
                        </span>
                        <span className="text-[10px] uppercase tracking-wider text-slate-500">
                            Set Scores
                        </span>
                    </div>

                    {/* Row 2: Aligned column headers matching each set row */}
                    <div className="grid grid-cols-[2.25rem_minmax(0,1fr)_auto_minmax(0,1fr)_3.25rem] items-center gap-1.5 px-2.5 text-[10px] font-semibold uppercase tracking-wider">
                        <span className="text-slate-500">Set</span>
                        <span className="truncate text-center text-sky-300" title={teamLabel}>
                            {teamLabel}
                        </span>
                        <span className="w-5 text-center text-slate-600" aria-hidden="true">
                            ·
                        </span>
                        <span className="truncate text-center text-slate-300" title={opponentLabel}>
                            {opponentLabel}
                        </span>
                        <span className="text-right text-slate-400">Complete</span>
                    </div>

                    {sets.map((s, idx) => {
                        const setKey = s.id ?? `set-${s.set_num}-${idx}`
                        return (
                            <div
                                key={setKey}
                                className="grid grid-cols-[2.25rem_minmax(0,1fr)_auto_minmax(0,1fr)_3.25rem] items-center gap-1.5 rounded-xl border border-slate-800/80 bg-slate-950/80 px-2.5 py-2"
                            >
                                <span className="text-xs font-semibold text-slate-400">
                                    S{s.set_num}
                                </span>

                                <div className="flex items-center justify-center gap-1">
                                    <button
                                        type="button"
                                        onClick={() => adjustSetScore(setKey, 'team', -1)}
                                        className="h-7 w-7 shrink-0 rounded-lg border border-slate-700 bg-slate-900 text-xs hover:bg-slate-800"
                                    >
                                        -
                                    </button>
                                    <span className="w-6 text-center text-sm font-bold tabular-nums">
                                        {s.team_points}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => adjustSetScore(setKey, 'team', 1)}
                                        className="h-7 w-7 shrink-0 rounded-lg border border-slate-700 bg-slate-900 text-xs hover:bg-slate-800"
                                    >
                                        +
                                    </button>
                                </div>

                                <span className="w-5 text-center text-[11px] text-slate-500">vs</span>

                                <div className="flex items-center justify-center gap-1">
                                    <button
                                        type="button"
                                        onClick={() => adjustSetScore(setKey, 'opp', -1)}
                                        className="h-7 w-7 shrink-0 rounded-lg border border-slate-700 bg-slate-900 text-xs hover:bg-slate-800"
                                    >
                                        -
                                    </button>
                                    <span className="w-6 text-center text-sm font-bold tabular-nums">
                                        {s.opponent_points}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => adjustSetScore(setKey, 'opp', 1)}
                                        className="h-7 w-7 shrink-0 rounded-lg border border-slate-700 bg-slate-900 text-xs hover:bg-slate-800"
                                    >
                                        +
                                    </button>
                                </div>

                                <div className="flex justify-end">
                                    <button
                                        type="button"
                                        role="switch"
                                        aria-label={`Mark set ${s.set_num} complete`}
                                        aria-checked={s.is_complete}
                                        onClick={() => toggleSetComplete(setKey)}
                                        className={`inline-flex h-5 w-9 items-center rounded-full p-0.5 transition ${s.is_complete ? 'bg-emerald-500' : 'bg-slate-700'
                                            }`}
                                    >
                                        <span
                                            className={`h-4 w-4 rounded-full bg-slate-950 transition ${s.is_complete ? 'translate-x-4' : 'translate-x-0'
                                                }`}
                                        />
                                    </button>
                                </div>
                            </div>
                        )
                    })}

                    <button
                        type="button"
                        onClick={handleAddSet}
                        className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-sky-400"
                    >
                        + Add Set
                    </button>
                </div>
            </section>

            {/* Danger Zone: Delete Game */}
            {canEdit && (
                <section className="rounded-2xl border border-red-900/50 bg-red-950/20 p-3.5">
                    {!confirmDelete ? (
                        <div className="flex items-center justify-between gap-3">
                            <div>
                                <p className="text-xs font-semibold text-red-200">Delete Game</p>
                                <p className="text-[11px] text-red-300/70">
                                    Removes this game, its roster, and its scores.
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setConfirmDelete(true)}
                                className="rounded-lg border border-red-500/50 bg-red-500/15 px-3 py-1.5 text-xs font-semibold text-red-200 hover:bg-red-500/25"
                            >
                                Delete
                            </button>
                        </div>
                    ) : (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-red-200">
                                Permanently delete G{game.game_num ?? 1}?
                            </span>
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => setConfirmDelete(false)}
                                    className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 hover:text-white"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    disabled={deletingGame}
                                    onClick={() => void handleDeleteGame()}
                                    className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-500 disabled:opacity-50"
                                >
                                    {deletingGame ? 'Deleting...' : 'Confirm Delete'}
                                </button>
                            </div>
                        </div>
                    )}
                </section>
            )}
        </div>
    )
}