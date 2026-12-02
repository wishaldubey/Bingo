const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  pingInterval: 10000,
  pingTimeout: 5000,
});

const PORT = process.env.PORT || 3000;

// Serve static frontend files
app.use(express.static(path.join(__dirname, 'public')));

// Health check endpoint for Render / monitoring
app.get('/health', (req, res) => {
  res.status(200).json({
    status: 'ok',
    uptime: process.uptime(),
    activeRooms: rooms.size,
    timestamp: new Date().toISOString(),
  });
});

// All rooms stored in memory
// Map<roomCode, RoomObject>
const rooms = new Map();

// Session map: Map<sessionId, { roomCode, socketId }>
const sessionMap = new Map();

// 5-character uppercase alphanumeric avoiding confusing characters (no 0, O, 1, I)
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function generateRoomCode() {
  let code = '';
  for (let i = 0; i < 5; i++) {
    code += CODE_ALPHABET.charAt(Math.floor(Math.random() * CODE_ALPHABET.length));
  }
  // Ensure uniqueness
  if (rooms.has(code)) {
    return generateRoomCode();
  }
  return code;
}

/**
 * Calculates completed lines and winning status on a 5x5 grid
 * Returns: { completedLines: string[], lineCount: number }
 */
function evaluateGrid(grid, calledNumbersSet) {
  if (!grid || !Array.isArray(grid) || grid.length !== 5) {
    return { completedLines: [], lineCount: 0 };
  }

  const completedLines = [];

  // Check 5 rows
  for (let r = 0; r < 5; r++) {
    let rowComplete = true;
    for (let c = 0; c < 5; c++) {
      if (!calledNumbersSet.has(grid[r][c])) {
        rowComplete = false;
        break;
      }
    }
    if (rowComplete) {
      completedLines.push(`row-${r}`);
    }
  }

  // Check 5 columns
  for (let c = 0; c < 5; c++) {
    let colComplete = true;
    for (let r = 0; r < 5; r++) {
      if (!calledNumbersSet.has(grid[r][c])) {
        colComplete = false;
        break;
      }
    }
    if (colComplete) {
      completedLines.push(`col-${c}`);
    }
  }

  // Check main diagonal: (0,0), (1,1), (2,2), (3,3), (4,4)
  let diagMainComplete = true;
  for (let i = 0; i < 5; i++) {
    if (!calledNumbersSet.has(grid[i][i])) {
      diagMainComplete = false;
      break;
    }
  }
  if (diagMainComplete) {
    completedLines.push('diag-main');
  }

  // Check anti-diagonal: (0,4), (1,3), (2,2), (3,1), (4,0)
  let diagAntiComplete = true;
  for (let i = 0; i < 5; i++) {
    if (!calledNumbersSet.has(grid[i][4 - i])) {
      diagAntiComplete = false;
      break;
    }
  }
  if (diagAntiComplete) {
    completedLines.push('diag-anti');
  }

  return {
    completedLines,
    lineCount: completedLines.length,
  };
}

/**
 * Helper to get clean player representation for a client
 * Note: NEVER send the opponent's grid during lobby or play!
 */
function getSanitizedRoomState(room, targetPlayerId) {
  const me = room.players.find((p) => p.id === targetPlayerId);
  const opponent = room.players.find((p) => p.id !== targetPlayerId);

  const bothReady = room.players.length === 2 && room.players.every((p) => Boolean(p.ready));

  return {
    roomCode: room.code,
    status: room.status,
    ownerId: room.ownerId,
    calledNumbers: room.calledNumbers,
    currentTurnPlayerId: room.players[room.currentTurnIndex]?.id || null,
    winnerId: room.winnerId,
    winReason: room.winReason,
    rematchRequests: Array.from(room.rematchRequests),
    playerCount: room.players.length,
    bothReady,
    players: room.players.map((p) => ({
      id: p.id,
      name: p.name,
      isOwner: p.id === room.ownerId,
      ready: Boolean(p.ready),
      filledCount: p.filledCount || 0,
      lineCount: p.lineCount || 0,
      connected: p.connected,
    })),
    me: me
      ? {
          id: me.id,
          name: me.name,
          isOwner: me.id === room.ownerId,
          ready: Boolean(me.ready),
          grid: me.grid,
          filledCount: me.filledCount || 0,
          completedLines: me.completedLines || [],
          lineCount: me.lineCount || 0,
          connected: me.connected,
        }
      : null,
    opponent: opponent
      ? {
          id: opponent.id,
          name: opponent.name,
          isOwner: opponent.id === room.ownerId,
          ready: Boolean(opponent.ready),
          // Do not send grid unless status is 'gameover'
          grid: room.status === 'gameover' ? opponent.grid : null,
          filledCount: opponent.filledCount || 0,
          lineCount: opponent.lineCount || 0,
          connected: opponent.connected,
        }
      : null,
  };
}

function broadcastRoomUpdate(room) {
  room.lastActivity = Date.now();
  for (const player of room.players) {
    if (player.connected && player.socketId) {
      io.to(player.socketId).emit('room_state', getSanitizedRoomState(room, player.id));
    }
  }
}

function removeRoom(roomCode) {
  const room = rooms.get(roomCode);
  if (room) {
    for (const player of room.players) {
      if (player.disconnectTimer) {
        clearTimeout(player.disconnectTimer);
      }
      sessionMap.delete(player.sessionId);
    }
    rooms.delete(roomCode);
    console.log(`[Room ${roomCode}] Closed and removed from memory.`);
  }
}

// Inactivity cleanup: sweep rooms older than 30 minutes of inactivity
setInterval(() => {
  const now = Date.now();
  const INACTIVITY_LIMIT = 30 * 60 * 1000; // 30 minutes
  for (const [code, room] of rooms.entries()) {
    if (now - room.lastActivity > INACTIVITY_LIMIT) {
      console.log(`[Cleanup] Removing stale room ${code}`);
      removeRoom(code);
    }
  }
}, 5 * 60 * 1000);

// Socket.IO event handling
io.on('connection', (socket) => {
  console.log(`[Socket Connected] ID: ${socket.id}`);

  // Create room
  socket.on('create_room', ({ playerName, sessionId }) => {
    if (!playerName || typeof playerName !== 'string') {
      playerName = 'Player 1';
    }
    playerName = playerName.trim().substring(0, 16) || 'Player 1';

    if (!sessionId) {
      sessionId = `sess_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    }

    const roomCode = generateRoomCode();
    const playerId = `p_${Math.random().toString(36).substr(2, 9)}`;

    const player = {
      id: playerId,
      sessionId,
      socketId: socket.id,
      name: playerName,
      ready: false,
      grid: null,
      filledCount: 0,
      completedLines: [],
      lineCount: 0,
      connected: true,
      disconnectTimer: null,
    };

    const room = {
      code: roomCode,
      createdAt: Date.now(),
      lastActivity: Date.now(),
      status: 'lobby',
      ownerId: playerId,
      players: [player],
      calledNumbers: [],
      currentTurnIndex: 0,
      winnerId: null,
      winReason: null,
      rematchRequests: new Set(),
    };

    rooms.set(roomCode, room);
    sessionMap.set(sessionId, { roomCode, playerId });

    socket.join(roomCode);
    socket.emit('room_created', {
      roomCode,
      playerId,
      sessionId,
    });

    broadcastRoomUpdate(room);
    console.log(`[Room ${roomCode}] Created by ${playerName} (${playerId})`);
  });

  // Join room
  socket.on('join_room', ({ roomCode, playerName, sessionId }) => {
    if (!roomCode || typeof roomCode !== 'string') {
      return socket.emit('error_message', { message: 'Invalid room code entered.' });
    }

    const code = roomCode.trim().toUpperCase();
    const room = rooms.get(code);

    if (!room) {
      return socket.emit('error_message', { message: 'Room not found. Check the code and try again.' });
    }

    if (!sessionId) {
      sessionId = `sess_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    }

    // Check if player is already in this room (reconnection via join)
    const existingPlayer = room.players.find((p) => p.sessionId === sessionId);
    if (existingPlayer) {
      existingPlayer.socketId = socket.id;
      existingPlayer.connected = true;
      if (existingPlayer.disconnectTimer) {
        clearTimeout(existingPlayer.disconnectTimer);
        existingPlayer.disconnectTimer = null;
      }
      socket.join(code);
      socket.emit('room_joined', { roomCode: code, playerId: existingPlayer.id, sessionId });
      broadcastRoomUpdate(room);
      return;
    }

    if (room.status !== 'lobby') {
      return socket.emit('error_message', { message: 'Game already in progress in this room.' });
    }

    if (room.players.length >= 2) {
      return socket.emit('error_message', { message: 'Room is already full (max 2 players).' });
    }

    if (!playerName || typeof playerName !== 'string') {
      playerName = 'Player 2';
    }
    playerName = playerName.trim().substring(0, 16) || 'Player 2';

    const playerId = `p_${Math.random().toString(36).substr(2, 9)}`;

    const player = {
      id: playerId,
      sessionId,
      socketId: socket.id,
      name: playerName,
      ready: false,
      grid: null,
      filledCount: 0,
      completedLines: [],
      lineCount: 0,
      connected: true,
      disconnectTimer: null,
    };

    room.players.push(player);
    sessionMap.set(sessionId, { roomCode: code, playerId });

    socket.join(code);
    socket.emit('room_joined', {
      roomCode: code,
      playerId,
      sessionId,
    });

    console.log(`[Room ${code}] Joined by ${playerName} (${playerId})`);
    broadcastRoomUpdate(room);
  });

  // Reconnect with session ID
  socket.on('reconnect_session', ({ roomCode, sessionId }) => {
    if (!roomCode || !sessionId) {
      return socket.emit('reconnect_failed', { message: 'Missing session information.' });
    }

    const code = roomCode.trim().toUpperCase();
    const room = rooms.get(code);

    if (!room) {
      return socket.emit('reconnect_failed', { message: 'Room no longer exists or expired.' });
    }

    const player = room.players.find((p) => p.sessionId === sessionId);
    if (!player) {
      return socket.emit('reconnect_failed', { message: 'Session not found in room.' });
    }

    // Cancel disconnect timer
    if (player.disconnectTimer) {
      clearTimeout(player.disconnectTimer);
      player.disconnectTimer = null;
    }

    player.connected = true;
    player.socketId = socket.id;

    socket.join(code);
    socket.emit('reconnect_success', {
      roomCode: code,
      playerId: player.id,
      sessionId: player.sessionId,
    });

    console.log(`[Room ${code}] Player ${player.name} (${player.id}) reconnected`);
    broadcastRoomUpdate(room);

    // Notify opponent of reconnection
    socket.to(code).emit('toast_message', {
      type: 'info',
      title: 'OPPONENT RECONNECTED',
      message: `${player.name} is back in the game!`,
    });
  });

  // Helper to find player in room flexibly
  function findPlayerInRoom(room, { socketId, playerId, sessionId }) {
    if (!room || !room.players) return null;
    return (
      room.players.find(
        (p) =>
          (socketId && p.socketId === socketId) ||
          (playerId && p.id === playerId) ||
          (sessionId && p.sessionId === sessionId)
      ) || null
    );
  }

  // Setup Phase: Update Grid progress
  socket.on('update_grid', ({ roomCode, playerId, sessionId, grid, filledCount, ready }) => {
    const code = (roomCode || '').trim().toUpperCase();
    const room = rooms.get(code);
    if (!room || room.status !== 'lobby') return;

    const player = findPlayerInRoom(room, { socketId: socket.id, playerId, sessionId });
    if (!player) return;

    // Ensure socket is up to date
    player.socketId = socket.id;
    player.connected = true;
    socket.join(code);

    // Count how many valid numbers (1-25) are in the grid
    let placedCount = 0;
    const nums = new Set();
    let isFullGrid = false;

    if (Array.isArray(grid) && grid.length === 5) {
      let allRowsValid = true;
      for (let r = 0; r < 5; r++) {
        if (!Array.isArray(grid[r]) || grid[r].length !== 5) {
          allRowsValid = false;
          break;
        }
        for (let c = 0; c < 5; c++) {
          const val = Number(grid[r][c]);
          if (!isNaN(val) && val >= 1 && val <= 25 && !nums.has(val)) {
            nums.add(val);
            placedCount++;
          }
        }
      }
      isFullGrid = allRowsValid && nums.size === 25;
    }

    if (isFullGrid) {
      // 25 unique numbers confirmed
      player.grid = grid;
      player.filledCount = 25;
      player.ready = true;
    } else {
      player.filledCount = typeof filledCount === 'number' ? Math.max(0, Math.min(25, filledCount)) : nums.size;
      player.ready = Boolean(ready && player.filledCount === 25 && isFullGrid);
      player.grid = grid || null;
    }

    broadcastRoomUpdate(room);
  });

  // Reset Grid
  socket.on('reset_grid', ({ roomCode, playerId, sessionId }) => {
    const code = (roomCode || '').trim().toUpperCase();
    const room = rooms.get(code);
    if (!room || room.status !== 'lobby') return;

    const player = findPlayerInRoom(room, { socketId: socket.id, playerId, sessionId });
    if (!player) return;

    player.socketId = socket.id;
    player.connected = true;
    player.grid = null;
    player.filledCount = 0;
    player.ready = false;

    broadcastRoomUpdate(room);
  });

  // Start Game (owner only, both players must be ready)
  socket.on('start_game', ({ roomCode, playerId, sessionId }) => {
    const code = (roomCode || '').trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) return;

    const player = findPlayerInRoom(room, { socketId: socket.id, playerId, sessionId });
    if (!player || player.id !== room.ownerId) {
      return socket.emit('error_message', { message: 'Only the room creator can start the game.' });
    }

    player.socketId = socket.id;
    player.connected = true;
    socket.join(code);

    if (room.players.length < 2) {
      return socket.emit('error_message', { message: 'Waiting for a second player to join.' });
    }

    const p1Ready = Boolean(room.players[0] && room.players[0].ready);
    const p2Ready = Boolean(room.players[1] && room.players[1].ready);

    if (!p1Ready || !p2Ready) {
      return socket.emit('error_message', { message: 'Both players must complete their 5x5 grid before starting.' });
    }

    // Start the game!
    room.status = 'playing';
    room.calledNumbers = [];
    room.winnerId = null;
    room.winReason = null;
    room.rematchRequests.clear();

    // Randomly pick who plays first
    room.currentTurnIndex = Math.random() < 0.5 ? 0 : 1;
    const firstPlayer = room.players[room.currentTurnIndex];

    console.log(`[Room ${room.code}] Game Started! First turn: ${firstPlayer.name} (${firstPlayer.id})`);

    // Reset lines
    for (const p of room.players) {
      p.completedLines = [];
      p.lineCount = 0;
    }

    broadcastRoomUpdate(room);

    io.to(room.code).emit('toast_message', {
      type: 'success',
      title: 'GAME STARTED!',
      message: `${firstPlayer.name} goes first!`,
    });
  });

  // Gameplay: Call Number
  socket.on('call_number', ({ roomCode, number, playerId, sessionId }) => {
    const code = (roomCode || '').trim().toUpperCase();
    const room = rooms.get(code);
    if (!room || room.status !== 'playing') {
      return socket.emit('error_message', { message: 'Game is not in progress.' });
    }

    const caller = room.players[room.currentTurnIndex];
    if (!caller) return;

    const isMatch =
      caller.socketId === socket.id ||
      (playerId && caller.id === playerId) ||
      (sessionId && caller.sessionId === sessionId);

    if (!isMatch) {
      return socket.emit('error_message', { message: "It's not your turn!" });
    }

    caller.socketId = socket.id;
    caller.connected = true;

    const num = parseInt(number, 10);
    if (isNaN(num) || num < 1 || num > 25) {
      return socket.emit('error_message', { message: 'Invalid number. Choose between 1 and 25.' });
    }

    if (room.calledNumbers.includes(num)) {
      return socket.emit('error_message', { message: `Number ${num} has already been called!` });
    }

    // Mark number as called
    room.calledNumbers.push(num);
    const calledSet = new Set(room.calledNumbers);

    // Calculate lines for all players
    for (const p of room.players) {
      const evalResult = evaluateGrid(p.grid, calledSet);
      p.completedLines = evalResult.completedLines;
      p.lineCount = evalResult.lineCount;
    }

    const opponent = room.players.find((p) => p.id !== caller.id);

    console.log(
      `[Room ${room.code}] ${caller.name} called ${num}. Lines: ${caller.name}=${caller.lineCount}, ${opponent.name}=${opponent.lineCount}`
    );

    // Check Win Condition (5 lines completed)
    // Rule: "The first player to reach 5 completed lines wins. If both reach 5 on the same call, the player who made the call wins."
    let gameOver = false;
    let winner = null;
    let winReason = '';

    const callerWon = caller.lineCount >= 5;
    const opponentWon = opponent.lineCount >= 5;

    if (callerWon && opponentWon) {
      // Tie-breaker: caller made the winning move!
      gameOver = true;
      winner = caller;
      winReason = `${caller.name} called the winning number ${num} and completed 5 lines!`;
    } else if (callerWon) {
      gameOver = true;
      winner = caller;
      winReason = `${caller.name} completed 5 lines and shouted BINGO!`;
    } else if (opponentWon) {
      gameOver = true;
      winner = opponent;
      winReason = `${opponent.name} completed 5 lines on ${caller.name}'s call!`;
    }

    if (gameOver && winner) {
      room.status = 'gameover';
      room.winnerId = winner.id;
      room.winReason = winReason;

      console.log(`[Room ${room.code}] Game Over! Winner: ${winner.name} (${winReason})`);

      // Notify clients of the called number with haptics flag for opponent
      io.to(room.code).emit('number_called', {
        calledNumber: num,
        callerId: caller.id,
        callerName: caller.name,
      });

      broadcastRoomUpdate(room);

      io.to(room.code).emit('game_over', {
        winnerId: winner.id,
        winnerName: winner.name,
        winReason,
        calledNumbers: room.calledNumbers,
      });
      return;
    }

    // Switch turn
    room.currentTurnIndex = room.currentTurnIndex === 0 ? 1 : 0;
    const nextTurnPlayer = room.players[room.currentTurnIndex];

    // Broadcast number called event (triggers vibration / screen-shake on opponent)
    io.to(room.code).emit('number_called', {
      calledNumber: num,
      callerId: caller.id,
      callerName: caller.name,
      nextTurnPlayerId: nextTurnPlayer.id,
    });

    broadcastRoomUpdate(room);
  });

  // Rematch Request
  socket.on('request_rematch', ({ roomCode, playerId, sessionId }) => {
    const code = (roomCode || '').trim().toUpperCase();
    const room = rooms.get(code);
    if (!room || room.status !== 'gameover') return;

    const player = findPlayerInRoom(room, { socketId: socket.id, playerId, sessionId });
    if (!player) return;

    player.socketId = socket.id;
    player.connected = true;
    socket.join(code);

    room.rematchRequests.add(player.id);
    const opponent = room.players.find((p) => p.id !== player.id);

    console.log(`[Room ${room.code}] Rematch requested by ${player.name}`);

    // If both accepted rematch, reset room to lobby/setup
    if (room.players.length === 2 && room.rematchRequests.size >= 2) {
      room.status = 'lobby';
      room.calledNumbers = [];
      room.winnerId = null;
      room.winReason = null;
      room.rematchRequests.clear();

      for (const p of room.players) {
        p.ready = false;
        p.grid = null;
        p.filledCount = 0;
        p.completedLines = [];
        p.lineCount = 0;
      }

      console.log(`[Room ${room.code}] Both accepted rematch! Resetting to setup.`);

      io.to(room.code).emit('toast_message', {
        type: 'success',
        title: 'REMATCH ACCEPTED!',
        message: 'Fill your grids for the next round!',
      });

      broadcastRoomUpdate(room);
    } else {
      // Notify opponent that rematch was requested
      if (opponent && opponent.socketId) {
        io.to(opponent.socketId).emit('toast_message', {
          type: 'info',
          title: 'REMATCH REQUESTED',
          message: `${player.name} wants to play again!`,
        });
      }
      broadcastRoomUpdate(room);
    }
  });

  // Leave room
  socket.on('leave_room', ({ roomCode }) => {
    const room = rooms.get(roomCode);
    if (!room) return;

    const playerIndex = room.players.findIndex((p) => p.socketId === socket.id);
    if (playerIndex === -1) return;

    const leavingPlayer = room.players[playerIndex];
    sessionMap.delete(leavingPlayer.sessionId);
    room.players.splice(playerIndex, 1);

    socket.leave(roomCode);

    if (room.players.length === 0) {
      removeRoom(roomCode);
    } else {
      // Reassign owner if owner left
      if (room.ownerId === leavingPlayer.id) {
        room.ownerId = room.players[0].id;
      }
      // If game was playing or gameover, transition or notify
      if (room.status === 'playing') {
        room.status = 'lobby';
        io.to(room.code).emit('toast_message', {
          type: 'error',
          title: 'PLAYER LEFT',
          message: `${leavingPlayer.name} left the room. Game ended.`,
        });
      }
      broadcastRoomUpdate(room);
    }
  });

  // Handle Disconnect
  socket.on('disconnect', () => {
    console.log(`[Socket Disconnected] ID: ${socket.id}`);

    for (const [code, room] of rooms.entries()) {
      const player = room.players.find((p) => p.socketId === socket.id);
      if (player) {
        player.connected = false;
        player.socketId = null;

        console.log(`[Room ${code}] Player ${player.name} disconnected. Starting 60s grace period.`);

        // Notify other player
        socket.to(code).emit('toast_message', {
          type: 'warning',
          title: 'PLAYER DISCONNECTED',
          message: `${player.name} disconnected. Holding room for 60s...`,
        });

        broadcastRoomUpdate(room);

        // Start 60 second disconnect grace timer
        player.disconnectTimer = setTimeout(() => {
          console.log(`[Room ${code}] 60s expired for player ${player.name}.`);

          const currentRoom = rooms.get(code);
          if (!currentRoom) return;

          const pIdx = currentRoom.players.findIndex((p) => p.id === player.id);
          if (pIdx !== -1 && !currentRoom.players[pIdx].connected) {
            sessionMap.delete(player.sessionId);
            currentRoom.players.splice(pIdx, 1);

            if (currentRoom.players.length === 0) {
              removeRoom(code);
            } else {
              if (currentRoom.ownerId === player.id) {
                currentRoom.ownerId = currentRoom.players[0].id;
              }
              if (currentRoom.status === 'playing') {
                currentRoom.status = 'gameover';
                currentRoom.winnerId = currentRoom.players[0].id;
                currentRoom.winReason = `${player.name} disconnected and did not return.`;

                io.to(code).emit('game_over', {
                  winnerId: currentRoom.players[0].id,
                  winnerName: currentRoom.players[0].name,
                  winReason: currentRoom.winReason,
                  calledNumbers: currentRoom.calledNumbers,
                });
              }

              io.to(code).emit('toast_message', {
                type: 'error',
                title: 'OPPONENT FORFEITED',
                message: `${player.name} did not reconnect within 60s.`,
              });

              broadcastRoomUpdate(currentRoom);
            }
          }
        }, 60 * 1000);

        break;
      }
    }
  });
});

server.listen(PORT, () => {
  console.log(`===============================================`);
  console.log(`  BINGO 2-Player Server is Running!`);
  console.log(`  Listening on Port: ${PORT}`);
  console.log(`  URL: http://localhost:${PORT}`);
  console.log(`  Health Check: http://localhost:${PORT}/health`);
  console.log(`===============================================`);
});
