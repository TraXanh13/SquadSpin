import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { supabase } from '../../lib/supabase'
import type { GameRow, Team } from '../setup/types'

type SchedulePanelProps = {
    seasonGroupId: string
    teams: Team[]
    games: GameRow[]
    canEdit: boolean
    onChanged: () => void
    onSelectGame: (game: GameRow) => void
    selectedDateKey?: string | null
    onSelectDate?: (dateKey: string) => void
}

function formatDateHeading(iso: string): string {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return iso
    return d
        .toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
        .toUpperCase()
}

function formatTime(iso: string): string {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

function toLocalDateKey(isoOrLocal: string): string {
    const d = new Date(isoOrLocal)
    if (Number.isNaN(d.getTime())) return isoOrLocal.slice(0, 10)
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    return `${y}-${m}-${day}`
}

export function SchedulePanel({
    seasonGroupId,
    teams,
    games,
    canEdit,
    onChanged,
    onSelectGame,
    selectedDateKey,
    onSelectDate,
}: SchedulePanelProps) {
    const [showAdd, setShowAdd] = useState(false)
    const [gameDate, setGameDate] = useState('')
    const [courtNum, setCourtNum] = useState('1')
    const [gameNum, setGameNum] = useState('1')
    const [teamId, setTeamId] = useState(teams[0]?.id ?? '')
    const [isInternal, setIsInternal] = useState(false)
    const [opponentTeamId, setOpponentTeamId] = useState(teams[1]?.id ?? '')
    const [opponent, setOpponent] = useState('')
    const [saving, setSaving] = useState(false)
    const [errorMsg, setErrorMsg] = useState<string | null>(null)

    // Keep default team selections valid once teams load asynchronously.
    useEffect(() => {
        if (teams.length === 0) return
        setTeamId((prev) => (prev && teams.some((t) => t.id === prev) ? prev : teams[0].id))
        setOpponentTeamId((prev) => {
            if (prev && teams.some((t) => t.id === prev)) return prev
            return teams[1]?.id ?? teams[0].id
        })
    }, [teams])

    const teamNamesById = useMemo(
        () => Object.fromEntries(teams.map((t) => [t.id, t.name])),
        [teams]
    )

    // Group games by YYYY-MM-DD in chronological order.
    const groupedByDate = useMemo(() => {
        const map = new Map<string, GameRow[]>()
        for (const g of games) {
            const key = g.game_date.slice(0, 10)
            const list = map.get(key) ?? []
            list.push(g)
            map.set(key, list)
        }
        return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b))
    }, [games])

    function handleToggleAdd() {
        setShowAdd((prev) => {
            const next = !prev
            if (next) {
                const dateKey = gameDate ? gameDate.slice(0, 10) : selectedDateKey
                const sameDayCount = dateKey
                    ? games.filter((g) => g.game_date.slice(0, 10) === dateKey).length
                    : games.length
                setGameNum(String(sameDayCount + 1))
            }
            return next
        })
    }

    async function handleAddGame(e: FormEvent) {
        e.preventDefault()
        if (!gameDate) return
        setErrorMsg(null)
        setSaving(true)

        const { error } = await supabase.from('games').insert({
            season_group_id: seasonGroupId,
            game_date: new Date(gameDate).toISOString(),
            court_num: courtNum ? Number(courtNum) : null,
            game_num: gameNum ? Number(gameNum) : null,
            team_id: teamId || null,
            is_internal: isInternal,
            opponent_team_id: isInternal ? opponentTeamId || null : null,
            opponent: isInternal ? null : opponent.trim() || null,
        })

        setSaving(false)
        if (error) {
            setErrorMsg(error.message)
            return
        }

        const addedDateKey = toLocalDateKey(gameDate)
        setOpponent('')
        setShowAdd(false)
        onSelectDate?.(addedDateKey)
        onChanged()
    }

    return (
        <section className="rounded-2xl border border-slate-800 bg-slate-950 p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Schedule ({games.length})
                </h2>
                {canEdit && (
                    <button
                        type="button"
                        onClick={handleToggleAdd}
                        className="rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1 text-xs font-medium text-sky-300 hover:bg-sky-500/25"
                    >
                        {showAdd ? 'Cancel' : '+ Add Game'}
                    </button>
                )}
            </div>

            {showAdd && (
                <form
                    onSubmit={handleAddGame}
                    className="mb-4 space-y-3 rounded-xl border border-slate-800 bg-slate-900 p-3 text-sm"
                >
                    {errorMsg && (
                        <p className="rounded-lg border border-red-500/40 bg-red-950/50 px-2.5 py-1.5 text-xs text-red-200">
                            {errorMsg}
                        </p>
                    )}

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                        <label className="space-y-1 text-[11px] text-slate-400 sm:col-span-2">
                            <span>Date &amp; Time</span>
                            <input
                                type="datetime-local"
                                required
                                value={gameDate}
                                onChange={(e) => setGameDate(e.target.value)}
                                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
                            />
                        </label>

                        <label className="space-y-1 text-[11px] text-slate-400">
                            <span>Game #</span>
                            <input
                                type="number"
                                min={1}
                                value={gameNum}
                                onChange={(e) => setGameNum(e.target.value)}
                                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
                            />
                        </label>

                        <label className="space-y-1 text-[11px] text-slate-400">
                            <span>Court #</span>
                            <input
                                type="number"
                                min={1}
                                value={courtNum}
                                onChange={(e) => setCourtNum(e.target.value)}
                                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
                            />
                        </label>
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <select
                            value={teamId}
                            onChange={(e) => setTeamId(e.target.value)}
                            className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
                        >
                            {teams.map((t) => (
                                <option key={t.id} value={t.id}>
                                    {t.name}
                                </option>
                            ))}
                        </select>

                        {isInternal ? (
                            <select
                                value={opponentTeamId}
                                onChange={(e) => setOpponentTeamId(e.target.value)}
                                className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
                            >
                                {teams.map((t) => (
                                    <option key={t.id} value={t.id}>
                                        vs {t.name}
                                    </option>
                                ))}
                            </select>
                        ) : (
                            <input
                                type="text"
                                value={opponent}
                                onChange={(e) => setOpponent(e.target.value)}
                                placeholder="Opponent name"
                                className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
                            />
                        )}
                    </div>

                    <div className="flex items-center justify-between">
                        <label className="flex items-center gap-2 text-xs text-slate-300">
                            <input
                                type="checkbox"
                                checked={isInternal}
                                onChange={(e) => setIsInternal(e.target.checked)}
                                className="accent-sky-400"
                            />
                            Internal matchup (between our teams)
                        </label>

                        <button
                            type="submit"
                            disabled={saving}
                            className="rounded-lg bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
                        >
                            {saving ? 'Adding...' : 'Save Game'}
                        </button>
                    </div>
                </form>
            )}

            {groupedByDate.length === 0 ? (
                <p className="text-sm text-slate-400">
                    No games scheduled yet. {canEdit ? 'Click + Add Game to start.' : ''}
                </p>
            ) : (
                <div className="space-y-4">
                    {groupedByDate.map(([dateKey, dayGames]) => {
                        const isSelectedDay = selectedDateKey === dateKey

                        return (
                            <div
                                key={dateKey}
                                className={`space-y-2 rounded-xl border p-2.5 transition ${isSelectedDay
                                    ? 'border-sky-500/40 bg-sky-950/15'
                                    : 'border-transparent'
                                    }`}
                            >
                                <div className="flex items-center justify-between gap-2 text-[11px] font-semibold tracking-wider text-slate-400">
                                    <span>{formatDateHeading(dayGames[0].game_date)}</span>
                                    <span className="font-normal text-slate-500">
                                        {dayGames.length} {dayGames.length === 1 ? 'game' : 'games'} · shared day lineup
                                        {onSelectDate && (
                                            <>
                                                {' · '}
                                                {isSelectedDay ? (
                                                    <span className="text-sky-300">Active lineup</span>
                                                ) : (
                                                    <button
                                                        type="button"
                                                        onClick={() => onSelectDate(dateKey)}
                                                        className="text-sky-400 hover:underline"
                                                    >
                                                        Jump to lineup
                                                    </button>
                                                )}
                                            </>
                                        )}
                                    </span>
                                </div>

                                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                    {dayGames
                                        .slice()
                                        .sort((a, b) => (a.game_num ?? 0) - (b.game_num ?? 0))
                                        .map((g) => {
                                            const homeName = g.team_id
                                                ? (teamNamesById[g.team_id] ?? 'Team')
                                                : 'Team'
                                            const awayName = g.is_internal
                                                ? g.opponent_team_id
                                                    ? (teamNamesById[g.opponent_team_id] ?? 'Other Team')
                                                    : 'Internal'
                                                : (g.opponent ?? 'Opponent')

                                            return (
                                                <button
                                                    key={g.id}
                                                    type="button"
                                                    onClick={() => onSelectGame(g)}
                                                    className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-900 px-3 py-2.5 text-left transition hover:border-sky-400/60 hover:bg-slate-800/80"
                                                >
                                                    <div className="min-w-0">
                                                        <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                                                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-sky-300">
                                                                G{g.game_num ?? 1}
                                                            </span>
                                                            <span className="truncate">
                                                                {homeName} vs {awayName}
                                                            </span>
                                                        </div>
                                                        <div className="mt-0.5 text-[11px] text-slate-400">
                                                            {formatTime(g.game_date)}
                                                            {g.court_num ? ` · Court ${g.court_num}` : ''}
                                                            {g.is_internal ? ' · Internal' : ''}
                                                        </div>
                                                    </div>
                                                    <span className="text-xs text-slate-500">&gt;</span>
                                                </button>
                                            )
                                        })}
                                </div>
                            </div>
                        )
                    })}
                </div>
            )}
        </section>
    )
}