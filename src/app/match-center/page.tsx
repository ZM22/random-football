
'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';

type Squad = {
  id: string;
  squad_name: string;
  formation_code: string;
  is_complete: boolean;
};

type SquadPlayer = {
  slot_index: number;
  player_id: string;
};

type MatchRoom = {
  id: string;
  invite_code: string;
  host_user_id: string;
  guest_user_id: string | null;
  host_squad_id: string;
  guest_squad_id: string | null;
  duration_minutes: number;
  status: 'waiting' | 'ready' | 'started' | 'finished' | 'cancelled';
};

function MatchCenterContent() {
  const supabase = createClient();
  const searchParams = useSearchParams();
  const router = useRouter();

  const squadId = searchParams.get('squad');
  const roomIdFromUrl = searchParams.get('room');

  const [squad, setSquad] = useState<Squad | null>(null);
  const [players, setPlayers] = useState<SquadPlayer[]>([]);
  const [duration, setDuration] = useState(6);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [room, setRoom] = useState<MatchRoom | null>(null);
  const [inviteCode, setInviteCode] = useState('');
  const [roomBusy, setRoomBusy] = useState(false);
  const [roomError, setRoomError] = useState('');
  const [roomNotice, setRoomNotice] = useState('');
  const [userId, setUserId] = useState<string | null>(null);

  async function loadRoomById(id: string) {
    const { data, error: roomLoadError } = await supabase
      .from('match_rooms')
      .select('*')
      .eq('id', id)
      .single();

    if (roomLoadError || !data) {
      setRoomError('Не удалось загрузить комнату. Проверь, что ты её участник.');
      return;
    }

    setRoom(data as MatchRoom);
  }

  useEffect(() => {
    async function loadSquad() {
      if (!squadId) {
        setError('Состав не указан');
        setLoading(false);
        return;
      }

      const {
        data: { session },
        error: sessionError,
      } = await supabase.auth.getSession();

      if (sessionError || !session?.user) {
        setError('Не удалось подтвердить гостевую сессию');
        setLoading(false);
        return;
      }
      setUserId(session.user.id);

      const { data: squadData, error: squadError } = await supabase
        .from('user_squads')
        .select('id, squad_name, formation_code, is_complete')
        .eq('id', squadId)
        .eq('user_id', session.user.id)
        .single();

      if (squadError || !squadData) {
        setError('Не удалось загрузить состав');
        setLoading(false);
        return;
      }

      const { data: playerData, error: playerError } = await supabase
        .from('user_squad_players')
        .select('slot_index, player_id')
        .eq('squad_id', squadId)
        .order('slot_index');

      if (playerError) {
        setError(playerError.message);
        setLoading(false);
        return;
      }

      setSquad(squadData);
      setPlayers(playerData ?? []);
      setLoading(false);
    }

    loadSquad();
  }, [squadId, supabase]);

  // Восстанавливаем комнату после обновления страницы
  useEffect(() => {
    if (!roomIdFromUrl) return;

    loadRoomById(roomIdFromUrl);
  }, [roomIdFromUrl, supabase]);

  // Следим за изменениями комнаты через Supabase Realtime
  useEffect(() => {
    if (!room?.id) return;

    const channel = supabase
      .channel(`match-room-${room.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'match_rooms',
          filter: `id=eq.${room.id}`,
        },
        (payload) => {
          if (payload.eventType === 'DELETE') {
            setRoom(null);
            setRoomError('Комната была удалена');
            return;
          }

          setRoom(payload.new as MatchRoom);
        }
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [room?.id, supabase]);

  function updateRoomUrl(roomId: string) {
    const params = new URLSearchParams(searchParams.toString());
    params.set('room', roomId);

    router.replace(`/match-center?${params.toString()}`);
  }

  async function createRoom() {
    if (!squad || players.length !== 11 || !squad.is_complete) {
      setRoomError('Для создания комнаты нужен полный состав из 11 игроков');
      return;
    }

    setRoomBusy(true);
    setRoomError('');
    setRoomNotice('');

    try {
      const { data, error: createError } = await supabase.rpc(
        'create_match_room',
        {
          p_squad_id: squad.id,
          p_duration_minutes: duration,
        }
      );

      if (createError) throw createError;

      const result = Array.isArray(data) ? data[0] : data;

      if (!result?.room_id || !result?.invite_code) {
        throw new Error('Не удалось получить данные созданной комнаты');
      }

      await loadRoomById(result.room_id);
      updateRoomUrl(result.room_id);
      setRoomNotice('Комната создана. Отправь другу код приглашения.');
    } catch (err) {
      setRoomError(
        err instanceof Error ? err.message : 'Ошибка создания комнаты'
      );
    } finally {
      setRoomBusy(false);
    }
  }

  async function joinRoom() {
    if (!squad || players.length !== 11 || !squad.is_complete) {
      setRoomError('Для входа в комнату нужен полный состав из 11 игроков');
      return;
    }

    const normalizedCode = inviteCode.trim().toUpperCase();

    if (!/^[A-F0-9]{6}$/.test(normalizedCode)) {
      setRoomError('Введи корректный шестизначный код');
      return;
    }

    setRoomBusy(true);
    setRoomError('');
    setRoomNotice('');

    try {
      const { data, error: joinError } = await supabase.rpc(
        'join_match_room',
        {
          p_code: normalizedCode,
          p_squad_id: squad.id,
        }
      );

      if (joinError) throw joinError;

      const result = Array.isArray(data) ? data[0] : data;

      if (!result?.room_id) {
        throw new Error('Не удалось подключиться к комнате');
      }

      await loadRoomById(result.room_id);
      updateRoomUrl(result.room_id);
      setRoomNotice('Ты успешно присоединился к комнате!');
    } catch (err) {
      setRoomError(
        err instanceof Error ? err.message : 'Ошибка подключения к комнате'
      );
    } finally {
      setRoomBusy(false);
    }
  }

  async function copyInviteCode() {
    if (!room?.invite_code) return;

    try {
      await navigator.clipboard.writeText(room.invite_code);
      setRoomNotice('Код приглашения скопирован!');
    } catch {
      setRoomError('Не удалось скопировать код. Скопируй его вручную.');
    }
  }

  if (loading) {
    return (
      <main className="shell">
        <p>Загружаем Match Center...</p>
      </main>
    );
  }

  if (error || !squad) {
    return (
      <main className="shell">
        <p className="eyebrow">RANDOM FOOTBALL</p>
        <h1>Не удалось открыть Match Center</h1>
        <p>{error}</p>

        <button className="finish-button" onClick={() => router.push('/')}>
          НА ГЛАВНУЮ
        </button>
      </main>
    );
  }

  const isSquadReady = squad.is_complete && players.length === 11;

  return (
    <main className="shell match-center">
      <header className="top">
        <div className="brand">
          <span className="ball">⚽</span>
          <span>RANDOM <b>FOOTBALL</b></span>
        </div>

        <span className="tag">MATCH CENTER</span>
      </header>

      <section className="match-center-hero">
        <p className="eyebrow">СЛЕДУЮЩИЙ ШАГ</p>

        <h1>
          Время
          <br />
          <em>выходить на поле.</em>
        </h1>

        <p className="sub">
          Твой состав готов. Теперь найди соперника и проверь,
          на что способна твоя команда.
        </p>
      </section>

      <section className="match-center-squad">
        <p className="eyebrow">ТВОЯ КОМАНДА</p>

        <h2>{squad.squad_name || 'ТВОЯ КОМАНДА'}</h2>

        <div className="match-center-info">
          <div>
            <span>СХЕМА</span>
            <strong>{squad.formation_code}</strong>
          </div>

          <div>
            <span>ИГРОКИ</span>
            <strong>{players.length} / 11</strong>
          </div>

          <div>
            <span>СТАТУС</span>
            <strong>
              {isSquadReady ? 'ГОТОВА' : 'НЕ ПОЛНЫЙ СОСТАВ'}
            </strong>
          </div>
        </div>
      </section>

      {!room && (
        <>
          <section className="match-center-options">
            <p className="eyebrow">ПАРАМЕТРЫ МАТЧА</p>
            <h2>Продолжительность</h2>

            <div className="match-duration-options">
              {[4, 6, 10, 15].map((minutes) => (
                <button
                  key={minutes}
                  type="button"
                  className={duration === minutes ? 'active' : ''}
                  onClick={() => setDuration(minutes)}
                >
                  <strong>{minutes}</strong>
                  <span>МИНУТ</span>
                </button>
              ))}
            </div>

            <p className="match-center-hint">
              Один матч будет включать два тайма и 90 игровых минут.
            </p>
          </section>

          <section className="match-center-modes">
            <div className="match-mode-card">
              <span className="match-mode-icon">⚔️</span>

              <p className="eyebrow">ИГРА С ДРУГОМ</p>
              <h2>Создать комнату</h2>

              <p>
                Создай комнату и отправь другу шестизначный код.
              </p>

              <button
                type="button"
                disabled={!isSquadReady || roomBusy}
                onClick={createRoom}
              >
                {roomBusy ? 'СОЗДАЁМ...' : 'СОЗДАТЬ КОМНАТУ'}
              </button>
            </div>

            <div className="match-mode-card">
              <span className="match-mode-icon">🤝</span>

              <p className="eyebrow">ЕСТЬ КОД ПРИГЛАШЕНИЯ?</p>
              <h2>Войти в комнату</h2>

              <p>
                Введи код, который отправил тебе другой игрок.
              </p>

              <input
                className="match-room-code-input"
                value={inviteCode}
                onChange={(event) =>
                  setInviteCode(event.target.value.toUpperCase().replace(/[^A-F0-9]/g, '').slice(0, 6))
                }
                placeholder="НАПРИМЕР A1B2C3"
                maxLength={6}
                autoComplete="off"
              />

              <button
                type="button"
                disabled={!isSquadReady || roomBusy || inviteCode.length !== 6}
                onClick={joinRoom}
              >
                {roomBusy ? 'ПОДКЛЮЧАЕМСЯ...' : 'ПРИСОЕДИНИТЬСЯ'}
              </button>
            </div>
          </section>
        </>
      )}

      {room && (
        <section className="match-room-panel">
          <p className="eyebrow">КОМНАТА СОЗДАНА</p>
          <h2>Пригласи соперника</h2>

          <div className="match-room-actions">
  {room.status === 'ready' && (
    <button
      type="button"
      className="match-vs-button"
      onClick={() => router.push(`/match-vs?room=${room.id}`)}
    >
      ПЕРЕЙТИ К VS
    </button>
  )}

  <button
    type="button"
    className="finish-button"
    onClick={() => router.push('/')}
  >
    ВЕРНУТЬСЯ НА ГЛАВНУЮ
  </button>
</div>
          <div className="match-room-code">
            <span>{room.invite_code}</span>
            <button type="button" onClick={copyInviteCode}>
              КОПИРОВАТЬ
            </button>
          </div>

          <div className="match-room-status">
            <span
              className={
                room.status === 'ready'
                  ? 'match-room-indicator ready'
                  : 'match-room-indicator'
              }
            />
            <strong>
              {room.status === 'waiting'
                ? 'ОЖИДАЕМ ВТОРОГО ИГРОКА'
                : room.status === 'ready'
                  ? 'ОБА ИГРОКА ПОДКЛЮЧЕНЫ'
                  : room.status === 'started'
                    ? 'МАТЧ НАЧАЛСЯ'
                    : room.status === 'finished'
                      ? 'МАТЧ ЗАВЕРШЁН'
                      : 'КОМНАТА ЗАКРЫТА'}
            </strong>
          </div>

          <div className="match-room-participants">
  <div>
    <span>ИГРОК 1</span>
    <strong>
      {room.host_user_id === userId ? 'ТЫ' : 'СОПЕРНИК'}
    </strong>
    <small>СОСТАВ ПОДКЛЮЧЁН</small>
  </div>

  <div>
    <span>ИГРОК 2</span>
    <strong>
      {!room.guest_user_id
        ? 'ОЖИДАНИЕ...'
        : room.guest_user_id === userId
          ? 'ТЫ'
          : 'СОПЕРНИК'}
    </strong>
    <small>
      {room.guest_user_id
        ? 'СОСТАВ ПОДКЛЮЧЁН'
        : 'ЕЩЁ НЕ ПОДКЛЮЧИЛСЯ'}
    </small>
  </div>
</div>

          <p className="match-center-hint">
            Продолжительность матча: {room.duration_minutes} минут.
            Когда второй игрок войдёт по коду, статус комнаты обновится автоматически.
          </p>
        </section>
      )}

      {roomError && (
        <p className="match-room-message error">{roomError}</p>
      )}

      {roomNotice && (
        <p className="match-room-message success">{roomNotice}</p>
      )}

      {!room && (
  <button
    type="button"
    className="finish-button match-center-back"
    onClick={() => router.push('/')}
  >
    ВЕРНУТЬСЯ НА ГЛАВНУЮ
  </button>
)}

      <footer>
        <span>RANDOM FOOTBALL © 2026</span>
        <span>Исторические футбольные легенды</span>
      </footer>
    </main>
  );
}

export default function MatchCenterPage() {
  return (
    <Suspense fallback={<main className="shell">Загрузка...</main>}>
      <MatchCenterContent />
    </Suspense>
  );
}
