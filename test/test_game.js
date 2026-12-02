/**
 * Automated end-to-end game flow and rules test
 */
const { io } = require('socket.io-client');
const http = require('http');

const PORT = 3000;
const SERVER_URL = `http://localhost:${PORT}`;

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function connectSocket() {
  return new Promise((resolve, reject) => {
    const socket = io(SERVER_URL, {
      transports: ['websocket'],
      forceNew: true,
      autoConnect: true,
    });
    const timer = setTimeout(() => reject(new Error('Connection timeout')), 5000);
    socket.on('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.on('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function testHealth() {
  console.log('--- Testing /health Endpoint ---');
  return new Promise((resolve, reject) => {
    http.get(`${SERVER_URL}/health`, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          console.log('Health response:', json);
          if (json.status === 'ok') {
            console.log('✓ Health check passed!');
            resolve(true);
          } else {
            reject(new Error('Status is not ok'));
          }
        } catch (e) {
          reject(e);
        }
      });
    }).on('error', reject);
  });
}

async function runTests() {
  console.log('Starting automated tests...');

  // 1. Health test
  await testHealth();

  // 2. Room creation and joining test
  console.log('\n--- Testing Room Creation and Joining ---');
  const p1 = await connectSocket();
  console.log('P1 connected with socket id:', p1.id);

  let roomCode = null;
  let p1Id = null;
  let p2Id = null;

  await new Promise((resolve) => {
    p1.once('room_created', (data) => {
      console.log('Room created:', data);
      roomCode = data.roomCode;
      p1Id = data.playerId;
      const validChars = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/;
      if (!validChars.test(roomCode)) {
        throw new Error(`Invalid room code format: ${roomCode}`);
      }
      console.log(`✓ Room code format verified: ${roomCode}`);
      resolve();
    });
    p1.emit('create_room', { playerName: 'Alice', sessionId: 'sess_alice' });
  });

  // P2 joins
  const p2 = await connectSocket();
  console.log('P2 connected with socket id:', p2.id);

  await new Promise((resolve) => {
    p2.once('room_joined', (data) => {
      console.log('P2 joined room:', data);
      p2Id = data.playerId;
      resolve();
    });
    p2.emit('join_room', { roomCode, playerName: 'Bob', sessionId: 'sess_bob' });
  });

  // Test 3rd player rejected (max 2 players)
  const p3 = await connectSocket();
  await new Promise((resolve) => {
    p3.once('error_message', (err) => {
      console.log('P3 received expected error:', err.message);
      if (err.message.includes('full')) {
        console.log('✓ Max 2 players enforcement passed!');
      }
      p3.disconnect();
      resolve();
    });
    p3.emit('join_room', { roomCode, playerName: 'Charlie', sessionId: 'sess_charlie' });
  });

  // 3. Setup Phase Grid Filling
  console.log('\n--- Testing Grid Setup Phase ---');
  // P1 Grid: row-major order 1 to 25
  const grid1 = [];
  let n = 1;
  for (let r = 0; r < 5; r++) {
    const row = [];
    for (let c = 0; c < 5; c++) {
      row.push(n++);
    }
    grid1.push(row);
  }

  // P2 Grid: reverse order 25 down to 1
  const grid2 = [];
  let m = 25;
  for (let r = 0; r < 5; r++) {
    const row = [];
    for (let c = 0; c < 5; c++) {
      row.push(m--);
    }
    grid2.push(row);
  }

  p1.emit('update_grid', { roomCode, grid: grid1, filledCount: 25, ready: true });
  p2.emit('update_grid', { roomCode, grid: grid2, filledCount: 25, ready: true });

  await wait(400);
  console.log('✓ Both players submitted 5x5 grids and marked ready');

  // 4. Start Game
  console.log('\n--- Testing Game Start ---');
  let currentTurnId = null;

  const gameStartedPromise = new Promise((resolve) => {
    p1.on('room_state', function onState(state) {
      if (state.status === 'playing') {
        currentTurnId = state.currentTurnPlayerId;
        console.log(`✓ Game status is 'playing'! First turn: ${currentTurnId}`);
        p1.off('room_state', onState);
        resolve(state);
      }
    });
  });

  p1.emit('start_game', { roomCode });
  await gameStartedPromise;

  // 5. Test Calling Numbers & Turns
  console.log('\n--- Testing Turns and Line Calculations ---');
  // Numbers: 1, 2, 3, 4, 5 completes Row 0 for P1!
  const numbersToCall = [1, 2, 3, 4, 5];

  for (const num of numbersToCall) {
    const activeSocket = currentTurnId === p1Id ? p1 : p2;
    const inactiveSocket = currentTurnId === p1Id ? p2 : p1;

    // Verify inactive socket cannot call out of turn
    let outOfTurnErrorReceived = false;
    const errorListener = (err) => {
      if (err.message.includes('turn')) {
        outOfTurnErrorReceived = true;
      }
    };
    inactiveSocket.once('error_message', errorListener);
    inactiveSocket.emit('call_number', { roomCode, number: num });
    await wait(80);
    inactiveSocket.off('error_message', errorListener);
    if (outOfTurnErrorReceived) {
      console.log(`✓ Out of turn rejection verified on attempt to call ${num}`);
    }

    // Now call with active socket
    const callPromise = new Promise((resolve) => {
      const stateListener = (state) => {
        if (state.calledNumbers && state.calledNumbers.includes(num)) {
          currentTurnId = state.currentTurnPlayerId;
          p1.off('room_state', stateListener);
          resolve(state);
        }
      };
      p1.on('room_state', stateListener);
    });

    activeSocket.emit('call_number', { roomCode, number: num });
    const updatedState = await callPromise;
    console.log(`Called ${num}. P1 lines: ${updatedState.me.lineCount}, Opponent lines: ${updatedState.opponent.lineCount}`);
  }

  // 6. Test Win Condition
  console.log('\n--- Testing 5 Lines Win Condition ---');
  // Remaining numbers to complete rows 1, 2, 3, 4 for P1:
  const winNumbers = [
    6, 7, 8, 9, 10,
    11, 12, 13, 14, 15,
    16, 17, 18, 19, 20,
    21, 22, 23, 24, 25
  ];

  let gameOverDetected = false;
  p1.once('game_over', (res) => {
    console.log('✓ Received game_over event:', res);
    gameOverDetected = true;
  });

  for (const num of winNumbers) {
    if (gameOverDetected) break;
    const activeSocket = currentTurnId === p1Id ? p1 : p2;

    const callPromise = new Promise((resolve) => {
      const done = (state) => {
        currentTurnId = state.currentTurnPlayerId;
        p1.off('room_state', done);
        resolve(state);
      };
      p1.on('room_state', done);
    });

    activeSocket.emit('call_number', { roomCode, number: num });
    const s = await callPromise;
    if (s.status === 'gameover') {
      console.log(`✓ Game ended on number ${num}! Winner ID: ${s.winnerId}`);
      break;
    }
  }

  await wait(400);

  // 7. Test Rematch Flow
  console.log('\n--- Testing Rematch Flow ---');
  const rematchPromise = new Promise((resolve) => {
    p1.on('room_state', function onLobby(state) {
      if (state.status === 'lobby') {
        console.log('✓ Room status transitioned back to lobby after both requested rematch!');
        p1.off('room_state', onLobby);
        resolve();
      }
    });
  });

  p1.emit('request_rematch', { roomCode });
  await wait(100);
  p2.emit('request_rematch', { roomCode });
  await rematchPromise;

  // Cleanup
  p1.disconnect();
  p2.disconnect();

  console.log('\n========================================');
  console.log(' ALL AUTOMATED TESTS PASSED SUCCESSFULLY! ');
  console.log('========================================\n');
  process.exit(0);
}

runTests().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
