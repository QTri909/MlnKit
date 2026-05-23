import { useEffect, useRef, useState, useCallback } from 'react';
import { createClient } from '@supabase/supabase-js';

// 1. KẾT NỐI SUPABASE
const supabaseUrl = 'https://vamxcpbrquyohlqajjyw.supabase.co';
const supabaseKey = 'sb_publishable__7SQG0k9AV8QzEN-cme53A_xqoyMVC9';
const supabase = createClient(supabaseUrl, supabaseKey);

const myId = 'Player_' + Math.floor(Math.random() * 1000);
const myColor = '#' + Math.floor(Math.random() * 16777215).toString(16).padStart(6, '0');

// === THÔNG SỐ GAME ===
// === THÔNG SỐ GAME ĐÃ ĐƯỢC CÂN CHỈNH LẠI ===
const MAP_SIZE = 600;
const PLAYER_SIZE = 40;

const MOVE_SPEED = 3.5;         // Giảm tốc độ tối đa xuống một chút cho đầm máy
const SEND_INTERVAL = 20;       // Tăng nhịp gửi lên 50 lần/giây (nhanh hơn mức 33 cũ)
const LERP_FACTOR = 13;          // Giảm độ gắt của Lerp xuống. Để nhân vật trượt "lơi" ra, lấp đầy thời gian chờ mạng.

export default function Game() {
  const [playerViews, setPlayerViews] = useState([]);

  const positionsRef = useRef({});
  const playerElementsRef = useRef({});
  // [V1] Khởi tạo sẵn tất cả phím → dùng Object.hasOwn() để check gọn
  const keysRef = useRef({ ArrowUp: false, ArrowDown: false, ArrowLeft: false, ArrowRight: false });

  const roomRef = useRef(null);
  const lastSendRef = useRef(0);
  const lastFrameRef = useRef(0);
  const animationFrameRef = useRef(null);
  // [V2] Ref cho save interval + player count DOM
  const saveIntervalRef = useRef(null);
  const playerCountRef = useRef(null);

  const setPlayerRef = useCallback((id, el) => {
    if (el) playerElementsRef.current[id] = el;
    else delete playerElementsRef.current[id];
  }, []);

  const resetLocalPlayers = useCallback(() => {
    const current = positionsRef.current[myId] || {
      x: MAP_SIZE / 2,
      y: MAP_SIZE / 2,
      targetX: MAP_SIZE / 2,
      targetY: MAP_SIZE / 2,
      color: myColor,
    };

    const me = {
      x: current.x,
      y: current.y,
      targetX: current.x,
      targetY: current.y,
      color: current.color || myColor,
    };

    positionsRef.current = { [myId]: me };
    setPlayerViews([{ id: myId, x: me.x, y: me.y, color: me.color }]);

    if (playerCountRef.current) {
      playerCountRef.current.textContent = 1;
    }
  }, []);

  const handleResetPlayers = useCallback(async () => {
    resetLocalPlayers();

    const me = positionsRef.current[myId];
    const { error: deleteError } = await supabase
      .from('players')
      .delete()
      .neq('id', myId);

    if (deleteError) {
      console.error('Lỗi reset players:', deleteError);
      return;
    }

    const { error: upsertError } = await supabase
      .from('players')
      .upsert({ id: myId, x: me.x, y: me.y, color: me.color });

    if (upsertError) {
      console.error('Lỗi lưu player sau reset:', upsertError);
      return;
    }

    roomRef.current?.send({
      type: 'broadcast',
      event: 'reset',
      payload: { id: myId },
    });
  }, [resetLocalPlayers]);

  useEffect(() => {
    let isMounted = true;
    let cleanupKeyboard = null;

    async function setupGame() {
      // 2. Thêm người chơi hiện tại vào DB
      const myPlayer = { id: myId, x: MAP_SIZE / 2, y: MAP_SIZE / 2, color: myColor };
      await supabase.from('players').upsert(myPlayer);

      // 3. Lấy danh sách người chơi ban đầu — [V2] có error handling
      const { data, error } = await supabase.from('players').select('*');

      if (error) {
        console.error('Lỗi lấy players:', error);
        return;
      }
      if (!isMounted) return;

      const positions = {};
      const ids = [];

      if (data) {
        data.forEach((p) => {
          positions[p.id] = { x: p.x, y: p.y, targetX: p.x, targetY: p.y, color: p.color };
          ids.push(p.id);
        });
      }

      positions[myId] = {
        x: myPlayer.x, y: myPlayer.y,
        targetX: myPlayer.x, targetY: myPlayer.y,
        color: myPlayer.color,
      };
      if (!ids.includes(myId)) ids.push(myId);

      positionsRef.current = positions;
      setPlayerViews(ids.map((id) => ({
        id, x: positions[id].x, y: positions[id].y, color: positions[id].color,
      })));

      // [V2] Cập nhật số người trực tiếp qua DOM
      if (playerCountRef.current) {
        playerCountRef.current.textContent = ids.length;
      }

      // 4. Tạo channel realtime
      const room = supabase.channel('room_1', { config: { broadcast: { self: false } } });
      roomRef.current = room;

      // 5. Nhận tọa độ từ người khác → chỉ cập nhật target, KHÔNG gây re-render
      room.on('broadcast', { event: 'move' }, ({ payload }) => {
        if (!payload || !payload.id) return;
        const existing = positionsRef.current[payload.id];

        if (existing) {
          // Cập nhật target → game loop sẽ interpolate mượt đến đó
          existing.targetX = payload.x;
          existing.targetY = payload.y;
          if (payload.color) existing.color = payload.color;
        } else {
          // Người chơi mới — cần React re-render để tạo DOM element
          positionsRef.current[payload.id] = {
            x: payload.x, y: payload.y,
            targetX: payload.x, targetY: payload.y,
            color: payload.color || '#888888',
          };
          // [V2] Guard chống duplicate
          setPlayerViews((prev) => {
            if (prev.some((p) => p.id === payload.id)) return prev;
            const next = [
              ...prev,
              { id: payload.id, x: payload.x, y: payload.y, color: payload.color || '#888888' },
            ];
            if (playerCountRef.current) {
              playerCountRef.current.textContent = next.length;
            }
            return next;
          });
        }
      });

      room.on('broadcast', { event: 'reset' }, () => {
        resetLocalPlayers();
      });

      room.subscribe((status) => {
        console.log('Realtime status:', status);
      });

      // [V1] Lấy mẫu bàn phím — dùng Object.hasOwn() gọn + dễ mở rộng
      const handleKeyDown = (e) => {
        if (Object.hasOwn(keysRef.current, e.key)) {
          e.preventDefault();
          keysRef.current[e.key] = true;
        }
      };
      const handleKeyUp = (e) => {
        if (Object.hasOwn(keysRef.current, e.key)) {
          e.preventDefault();
          keysRef.current[e.key] = false;
        }
      };
      window.addEventListener('keydown', handleKeyDown);
      window.addEventListener('keyup', handleKeyUp);

      // 6. GAME LOOP CHÍNH
      const gameLoop = (time) => {
        const dt = lastFrameRef.current ? (time - lastFrameRef.current) / 1000 : 0.016;
        lastFrameRef.current = time;

        const positions = positionsRef.current;
        const me = positions[myId];

        // === Xử lý di chuyển bản thân ===
        if (me) {
          let dx = 0;
          let dy = 0;

          // [V1] Tính hướng đi bằng vector
          if (keysRef.current.ArrowUp) dy -= 1;
          if (keysRef.current.ArrowDown) dy += 1;
          if (keysRef.current.ArrowLeft) dx -= 1;
          if (keysRef.current.ArrowRight) dx += 1;

          // [V1] CHUẨN HÓA VECTƠ — Fix đi chéo nhanh hơn ~41%
          if (dx !== 0 && dy !== 0) {
            const length = Math.sqrt(dx * dx + dy * dy);
            dx /= length;
            dy /= length;
          }

          if (dx !== 0 || dy !== 0) {
            let newX = me.x + dx * MOVE_SPEED;
            let newY = me.y + dy * MOVE_SPEED;

            // Chặn viền bản đồ
            newX = Math.max(0, Math.min(MAP_SIZE - PLAYER_SIZE, newX));
            newY = Math.max(0, Math.min(MAP_SIZE - PLAYER_SIZE, newY));

            me.x = newX;
            me.y = newY;
            me.targetX = newX;
            me.targetY = newY;

            // Gửi broadcast theo nhịp — giảm delay nhưng tránh spam network
            if (time - lastSendRef.current >= SEND_INTERVAL) {
              roomRef.current?.send({
                type: 'broadcast', event: 'move',
                payload: { id: myId, x: newX, y: newY, color: me.color },
              });
              lastSendRef.current = time;
            }
          }
        }

        // === Interpolation cho remote players (frame-rate independent) ===
        // Exponential lerp: t = 1 - e^(-LERP_FACTOR * dt)
        const t = 1 - Math.exp(-LERP_FACTOR * dt);
        for (const id in positions) {
          if (id === myId) continue;
          const p = positions[id];
          p.x += (p.targetX - p.x) * t;
          p.y += (p.targetY - p.y) * t;
        }

        // === Cập nhật DOM trực tiếp (bỏ qua React, dùng GPU transform) ===
        for (const id in positions) {
          const el = playerElementsRef.current[id];
          if (el) el.style.transform = `translate(${positions[id].x}px, ${positions[id].y}px)`;
        }

        animationFrameRef.current = requestAnimationFrame(gameLoop);
      };

      animationFrameRef.current = requestAnimationFrame(gameLoop);

      // [V2] Lưu DB mỗi 2 giây để F5 không mất vị trí
      saveIntervalRef.current = setInterval(() => {
        const me = positionsRef.current[myId];
        if (me) {
          supabase
            .from('players')
            .update({ x: me.x, y: me.y, color: me.color })
            .eq('id', myId)
            .then(({ error }) => {
              if (error) console.error('Lỗi lưu vị trí:', error);
            });
        }
      }, 2000);

      // Trả về cleanup cho keyboard listeners
      return () => {
        window.removeEventListener('keydown', handleKeyDown);
        window.removeEventListener('keyup', handleKeyUp);
      };
    }

    setupGame().then((cleanup) => {
      cleanupKeyboard = cleanup;
    });

    // [V2] Cleanup đầy đủ khi rời trang/component unmount
    return () => {
      isMounted = false;

      if (cleanupKeyboard) cleanupKeyboard();

      if (animationFrameRef.current) cancelAnimationFrame(animationFrameRef.current);

      if (saveIntervalRef.current) clearInterval(saveIntervalRef.current);

      if (roomRef.current) supabase.removeChannel(roomRef.current);

      // Lưu lần cuối trước khi thoát
      const me = positionsRef.current[myId];
      if (me) {
        supabase
          .from('players')
          .update({ x: me.x, y: me.y, color: me.color })
          .eq('id', myId)
          .then();
      }
    };
  }, [resetLocalPlayers]);

  return (
    <div style={{ textAlign: 'center', marginTop: '20px' }}>
      <h2>Bạn là: {myId}</h2>
      <p>Di chuyển Tự do 8 Hướng (Giữ phím mũi tên để lướt)</p>
      {/* [V2] Số người cập nhật trực tiếp qua DOM ref */}
      <p>Số người trong phòng: <span ref={playerCountRef}>{playerViews.length}</span></p>
      <button
        type="button"
        onClick={handleResetPlayers}
        style={{
          marginBottom: '12px',
          padding: '8px 14px',
          border: '1px solid #333',
          borderRadius: '6px',
          background: '#ffffff',
          cursor: 'pointer',
        }}
      >
        Reset số người chơi
      </button>

      <div
        style={{
          width: `${MAP_SIZE}px`,
          height: `${MAP_SIZE}px`,
          border: '3px solid black',
          position: 'relative',
          margin: '0 auto',
          overflow: 'hidden',
          backgroundColor: '#e5e5f7',
          // [V1] Lưới chấm bi mờ ảo — cảm nhận tốc độ di chuyển
          backgroundImage: 'radial-gradient(#444cf7 1px, transparent 1px)',
          backgroundSize: '20px 20px',
        }}
      >
        {playerViews.map((p) => (
          <div
            key={p.id}
            ref={(el) => setPlayerRef(p.id, el)}
            title={p.id}
            style={{
              width: `${PLAYER_SIZE}px`,
              height: `${PLAYER_SIZE}px`,
              backgroundColor: p.color,
              position: 'absolute',
              left: 0, top: 0,
              transform: `translate(${p.x}px, ${p.y}px)`,
              borderRadius: '50%',
              border: p.id === myId ? '3px solid #000' : '2px solid #555',
              boxSizing: 'border-box',
              willChange: 'transform',
              // [V1] Đổ bóng cho đẹp
              boxShadow: '0 4px 6px rgba(0,0,0,0.3)',
            }}
          />
        ))}
      </div>
    </div>
  );
}
