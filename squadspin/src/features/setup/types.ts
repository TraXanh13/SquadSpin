export type SeasonGroup = {
    id: string
    name: string
    description: string | null
    start_date: string
    end_date: string
    is_active: boolean
}

export type Team = {
    id: string
    season_group_id: string
    name: string
    description: string | null
}

export type Player = {
    id: string
    first_name: string
    last_name: string | null
    is_female: boolean
    positions: string[] | null
}

export type ParticipantRow = {
    id: string
    season_group_id: string
    player_id: string
    is_sub: boolean
    is_active: boolean
    players: Player | null
}

export type GameRow = {
    id: string
    season_group_id: string
    game_date: string // timestamptz ISO string
    court_num: number | null
    game_num: number | null
    team_id: string | null
    opponent: string | null
    is_internal: boolean
    opponent_team_id: string | null
}

export type GameRosterRow = {
    id: string
    game_id: string
    player_id: string
    position: string | null
    is_sub: boolean
    team_id: string | null
}

export type SetRow = {
    id: string
    game_id: string
    set_num: number
    team_score: number
    opponent_score: number
    is_complete: boolean
}