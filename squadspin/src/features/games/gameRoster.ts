import { supabase } from '../../lib/supabase'
import type { GameRosterRow, GameRow } from '../setup/types'
import type { LineupSlot } from '../shuffle/balancer'

/**
 * Saves a team's non-ghost slots into game_roster for a single game_id.
 * Uses upsert on (game_id, player_id) so multi-team internal games don't clobber each other.
 */
export async function saveTeamLineupToGame(
    gameId: string,
    slots: LineupSlot[],
    options?: { pruneRemovedPlayerIds?: string[] }
): Promise<{ error: string | null }> {
    const realSlots = slots.filter((s) => !s.isGhost && s.playerId)

    if (options?.pruneRemovedPlayerIds && options.pruneRemovedPlayerIds.length > 0) {
        const { error: delErr } = await supabase
            .from('game_roster')
            .delete()
            .eq('game_id', gameId)
            .in('player_id', options.pruneRemovedPlayerIds)

        if (delErr) return { error: delErr.message }
    }

    if (realSlots.length === 0) return { error: null }

    const rows = realSlots.map((s) => ({
        game_id: gameId,
        player_id: s.playerId!,
        position: s.position,
        is_sub: s.isSub,
    }))

    const { error: upsErr } = await supabase
        .from('game_roster')
        .upsert(rows, { onConflict: 'game_id,player_id' })

    return { error: upsErr ? upsErr.message : null }
}

/**
 * Assigns the current slotsByTeamId lineups to every game scheduled on a match day,
 * ignoring game_num so the shuffled teams stay together for that whole night.
 */
export async function saveDayLineupsToGames(
    dayGames: GameRow[],
    slotsByTeamId: Record<string, LineupSlot[]>,
    previousRosterByGameId?: Record<string, GameRosterRow[]>
): Promise<{ error: string | null }> {
    for (const game of dayGames) {
        const gameRosterRows = previousRosterByGameId?.[game.id] ?? []
        const teamPlayerIds = new Set(
            (slotsByTeamId[game.team_id ?? ''] ?? [])
                .filter((s) => !s.isGhost && s.playerId)
                .map((s) => s.playerId!)
        )

        // For internal games, also keep players belonging to opponent_team_id's lineup
        if (game.is_internal && game.opponent_team_id) {
            for (const s of slotsByTeamId[game.opponent_team_id] ?? []) {
                if (!s.isGhost && s.playerId) teamPlayerIds.add(s.playerId)
            }
        }

        const removedPlayerIds = gameRosterRows
            .map((r) => r.player_id)
            .filter((pid) => !teamPlayerIds.has(pid))

        if (game.team_id) {
            const primarySlots = slotsByTeamId[game.team_id] ?? []
            const { error } = await saveTeamLineupToGame(game.id, primarySlots, {
                pruneRemovedPlayerIds: game.is_internal ? [] : removedPlayerIds,
            })
            if (error) return { error }
        }

        if (game.is_internal && game.opponent_team_id && game.opponent_team_id !== game.team_id) {
            const oppSlots = slotsByTeamId[game.opponent_team_id] ?? []
            const { error: oppErr } = await saveTeamLineupToGame(game.id, oppSlots)
            if (oppErr) return { error: oppErr }
        }
    }

    return { error: null }
}

/**
 * Loads saved game_roster rows for a list of game IDs.
 */
export async function loadRostersForGames(
    gameIds: string[]
): Promise<{ data: GameRosterRow[]; error: string | null }> {
    if (gameIds.length === 0) return { data: [], error: null }

    const { data, error } = await supabase
        .from('game_roster')
        .select('id, game_id, player_id, position, is_sub')
        .in('game_id', gameIds)

    if (error) return { data: [], error: error.message }
    return { data: (data ?? []) as GameRosterRow[], error: null }
}