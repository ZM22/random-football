
'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import FootballPitch from '@/components/FootballPitch';
import { createClient } from '@/lib/supabase/client';
import {
  calculateFormationChemistry,
  type ChemistryPlayer,
} from '@/lib/chemistry';

type PitchPlayer = ChemistryPlayer & {
  name: string;
  overall: number | null;
  photo_url: string | null;
  card_type: 'gold' | 'icon' | 'special';
  position: string;
  teams: {
    teamId: string;
    teamKind: string;
    relationship: string;
    leagueId: string | null;
  }[];
  pace: number | null;
  shooting: number | null;
  passing: number | null;
  dribbling: number | null;
  defending: number | null;
  physical: number | null;
  gk_diving: number | null;
  gk_handling: number | null;
  gk_kicking: number | null;
  gk_reflexes: number | null;
  gk_speed: number | null;
  gk_positioning: number | null;
};
type SquadData = {
  id: string;
  squad_name: string;
  formation_code: string;
  positions: string[] | null;
  players: (PitchPlayer & {
    slot_index: number;
  })[];
};

type RoomData = {
  id: string;
  invite_code: string;
  host_user_id: string;
  guest_user_id: string | null;
  duration_minutes: number;
  status: string;
  host_ready: boolean;
  guest_ready: boolean;
};

type RoomResponse = {
  room: RoomData;
  host: SquadData | null;
  guest: SquadData | null;
};

function MatchVSContent() {
  const searchParams = useSearchParams();
  const roomId = searchParams.get('room');

  const [supabase] = useState(() => createClient());
  const [userId, setUserId] = useState<string | null>(null);
  const [roomData, setRoomData] = useState<RoomResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const loadRoom = useCallback(async () => {
    if (!roomId) {
      setError('В ссылке отсутствует ID комнаты');
      setLoading(false);
      return;
    }

    const { data, error: rpcError } = await supabase.rpc(
      'get_match_room_squads',
      { p_room_id: roomId }
    );

    if (rpcError) {
      setError(rpcError.message);
      setLoading(false);
      return;
    }

    if (!data) {
      setError('Не удалось загрузить комнату');
      setLoading(false);
      return;
    }

    setRoomData(data as RoomResponse);
    setError('');
    setLoading(false);
  }, [roomId, supabase]);

  useEffect(() => {
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let active = true;

    async function initialize() {
      const { data } = await supabase.auth.getUser();

      if (!active) return;

      if (!data.user) {
        setError('Не найдена пользовательская сессия. Вернитесь в конструктор состава.');
        setLoading(false);
        return;
      }

      setUserId(data.user.id);
      await loadRoom();

      if (!active || !roomId) return;

      channel = supabase
        .channel(`match-vs-${roomId}`)
        .on(
          'postgres_changes',
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'match_rooms',
            filter: `id=eq.${roomId}`,
          },
          () => {
            loadRoom();
          }
        )
        .subscribe();
    }

    initialize();

    return () => {
      active = false;
      if (channel) {
        supabase.removeChannel(channel);
      }
    };
  }, [roomId, supabase, loadRoom]);

  async function toggleReady() {
    if (!roomData || busy) return;

    setBusy(true);
    setError('');

    const isHost = roomData.room.host_user_id === userId;
    const currentReady = isHost
      ? roomData.room.host_ready
      : roomData.room.guest_ready;

    const { error: rpcError } = await supabase.rpc(
      'set_match_room_ready',
      {
        p_room_id: roomData.room.id,
        p_ready: !currentReady,
      }
    );

    if (rpcError) {
      setError(rpcError.message);
    } else {
      await loadRoom();
    }

    setBusy(false);
  }

  if (loading) {
    return <main className="match-vs-page">Загружаем VS...</main>;
  }

  if (error && !roomData) {
    return (
      <main className="match-vs-page">
        <h1>VS</h1>
        <p className="match-vs-error">{error}</p>
      </main>
    );
  }

  if (!roomData || !userId) return null;

  const { room, host, guest } = roomData;
  const isHost = room.host_user_id === userId;
  const myReady = isHost ? room.host_ready : room.guest_ready;
  const opponentReady = isHost ? room.guest_ready : room.host_ready;
  const bothReady = room.host_ready && room.guest_ready;

    
  function renderSquad(squad: SquadData | null, label: string) {
    if (!squad) {
      return (
        <section className="match-vs-team">
          <h2>{label}</h2>
          <p>Ожидаем соперника...</p>
        </section>
      );
    }

    const positions = Array.isArray(squad.positions)
      ? squad.positions
      : [];

    const selected: Record<number, PitchPlayer> = {};

    for (const player of squad.players ?? []) {
      selected[player.slot_index] = {
        ...player,
        position: positions[player.slot_index] ?? '—',
      };
    }

    const ratings = (squad.players ?? [])
      .map((player) => player.overall)
      .filter(
        (rating): rating is number =>
          typeof rating === 'number' && Number.isFinite(rating)
      );

    const teamOverall = ratings.length
      ? Math.round(
          ratings.reduce((sum, rating) => sum + rating, 0) /
            ratings.length
        )
      : 0;

    const chemistry = calculateFormationChemistry(
      squad.formation_code,
      selected,
      positions
    );

    const chemistryPercent = chemistry.maxScore > 0
      ? Math.round(
          (chemistry.score / chemistry.maxScore) * 100
        )
      : 0;

    return (
      <section className="match-vs-team">
        <div className="match-vs-team-heading">
          <div>
            <h2>{squad.squad_name}</h2>
            <p>{squad.formation_code}</p>

            <div className="match-vs-team-metrics">
              <span>
                OVR <strong>{teamOverall}</strong>
              </span>
              <span>
                CHEM <strong>{chemistryPercent}</strong>
              </span>
            </div>
          </div>

          <span className="match-vs-count">
            {squad.players?.length ?? 0}/11
          </span>
        </div>

        {positions.length === 11 ? (
          <FootballPitch
            formation={squad.formation_code}
            positions={positions}
            selected={selected}
            chemistryPairs={chemistry.pairs}
            onSelect={() => {}}
            onMove={() => {}}
            viewMode={true}
          />
        ) : (
          <p className="match-vs-error">
            Не удалось определить расстановку команды.
          </p>
        )}
      </section>
    );
  }

  return (
    <main className="match-vs-page">
      <header className="match-vs-header">
        <p className="match-vs-eyebrow">RANDOM FOOTBALL</p>
        <h1>VERSUS</h1>
        <p>
          Комната {room.invite_code} · Матч {room.duration_minutes} минут
        </p>
      </header>

      <div className="match-vs-status">
        <div className="match-vs-player-status">
          <span>ТЫ</span>
          <strong>{myReady ? 'ГОТОВ' : 'НЕ ГОТОВ'}</strong>
        </div>

        <div className="match-vs-player-status">
          <span>СОПЕРНИК</span>
          <strong>{opponentReady ? 'ГОТОВ' : 'ОЖИДАНИЕ'}</strong>
        </div>
      </div>

      <div className="match-vs-teams">
        {renderSquad(host, isHost ? 'ТВОЯ КОМАНДА' : 'КОМАНДА СОПЕРНИКА')}
        {renderSquad(guest, isHost ? 'КОМАНДА СОПЕРНИКА' : 'ТВОЯ КОМАНДА')}
      </div>

      {room.status === 'ready' && (
        <div className="match-vs-actions">
          <button
            type="button"
            onClick={toggleReady}
            disabled={busy}
            className={`match-vs-ready-button ${myReady ? 'is-ready' : ''}`}
          >
            {busy
              ? 'СОХРАНЯЕМ...'
              : myReady
                ? 'ОТМЕНИТЬ ГОТОВНОСТЬ'
                : 'Я ГОТОВ'}
          </button>

          {bothReady ? (
            <p className="match-vs-success">
              ОБА ИГРОКА ГОТОВЫ! МОЖНО ПЕРЕХОДИТЬ К МАТЧУ.
            </p>
          ) : (
            <p className="match-vs-hint">
              Матч начнётся после готовности обоих игроков.
            </p>
          )}
        </div>
      )}

      {room.status === 'waiting' && (
        <p className="match-vs-hint">
          Ожидаем, пока второй игрок присоединится к комнате.
        </p>
      )}

      {error && (
        <p className="match-vs-error">{error}</p>
      )}
    </main>
  );
}

export default function MatchVSPage() {
  return (
    <Suspense
      fallback={
        <main className="match-vs-page">
          Загружаем VS...
        </main>
      }
    >
      <MatchVSContent />
    </Suspense>
  );
}
