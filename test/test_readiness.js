const { io } = require('socket.io-client');

const PORT = 3000;
const SERVER_URL = `http://localhost:${PORT}`;

function connectSocket() {
  return new Promise((resolve, reject) => {
    const socket = io(SERVER_URL, {
      transports: ['websocket'],
      forceNew: true,
      autoConnect: true,
    });
    socket.on('connect', () => resolve(socket));
    socket.on('connect_error', reject);
  });
}

function wait(ms) {
  return new Promise((res) => setTimeout(res, ms));
}

async function testReadinessFlow() {
  console.log('\n--- Testing Realtime Grid Fill and Readiness Sync ---');
  const p1 = await connectSocket();
  const p2 = await connectSocket();

  let roomCode = null;
  let p1Id = null;
  let p2Id = null;

  // 1. Create Room
  await new Promise((resolve) => {
    p1.once('room_created', (data) => {
      roomCode = data.roomCode;
      p1Id = data.playerId;
      resolve();
    });
    p1.emit('create_room', { playerName: 'HostAlice', sessionId: 'sess_alice_test' });
  });

  // 2. Join Room
  await new Promise((resolve) => {
    p2.once('room_joined', (data) => {
      p2Id = data.playerId;
      resolve();
    });
    p2.emit('join_room', { roomCode, playerName: 'GuestBob', sessionId: 'sess_bob_test' });
  });

  // 3. P1 fills grid first
  const grid1 = Array.from({ length: 5 }, (_, r) =>
    Array.from({ length: 5 }, (_, c) => r * 5 + c + 1)
  );

  let p1ReceivedStateAfterP1Fill = null;
  let p2ReceivedStateAfterP1Fill = null;

  const p1FillP1 = new Promise((resolve) => {
    p1.once('room_state', (s) => {
      p1ReceivedStateAfterP1Fill = s;
      resolve();
    });
  });
  const p1FillP2 = new Promise((resolve) => {
    p2.once('room_state', (s) => {
      p2ReceivedStateAfterP1Fill = s;
      resolve();
    });
  });

  p1.emit('update_grid', {
    roomCode,
    playerId: p1Id,
    sessionId: 'sess_alice_test',
    grid: grid1,
    filledCount: 25,
    ready: true,
  });

  await Promise.all([p1FillP1, p1FillP2]);

  console.log('After P1 fills:');
  console.log(`  P1 sees me.ready=${p1ReceivedStateAfterP1Fill.me?.ready}, opp.ready=${p1ReceivedStateAfterP1Fill.opponent?.ready}, bothReady=${p1ReceivedStateAfterP1Fill.bothReady}`);
  console.log(`  P2 sees me.ready=${p2ReceivedStateAfterP1Fill.me?.ready}, opp.ready=${p2ReceivedStateAfterP1Fill.opponent?.ready}, bothReady=${p2ReceivedStateAfterP1Fill.bothReady}`);

  if (!p1ReceivedStateAfterP1Fill.me?.ready) {
    throw new Error('Expected P1 to be ready');
  }
  if (p1ReceivedStateAfterP1Fill.bothReady) {
    throw new Error('bothReady should be false before P2 fills');
  }
  console.log('✓ P1 readiness correctly updated and broadcast to both players');

  // 4. Now P2 fills grid
  const grid2 = Array.from({ length: 5 }, (_, r) =>
    Array.from({ length: 5 }, (_, c) => 25 - (r * 5 + c))
  );

  let p1ReceivedStateAfterP2Fill = null;
  let p2ReceivedStateAfterP2Fill = null;

  const p2FillP1 = new Promise((resolve) => {
    p1.once('room_state', (s) => {
      p1ReceivedStateAfterP2Fill = s;
      resolve();
    });
  });
  const p2FillP2 = new Promise((resolve) => {
    p2.once('room_state', (s) => {
      p2ReceivedStateAfterP2Fill = s;
      resolve();
    });
  });

  p2.emit('update_grid', {
    roomCode,
    playerId: p2Id,
    sessionId: 'sess_bob_test',
    grid: grid2,
    filledCount: 25,
    ready: true,
  });

  await Promise.all([p2FillP1, p2FillP2]);

  console.log('\nAfter P2 fills:');
  console.log(`  P1 sees me.ready=${p1ReceivedStateAfterP2Fill.me?.ready}, opp.ready=${p1ReceivedStateAfterP2Fill.opponent?.ready}, bothReady=${p1ReceivedStateAfterP2Fill.bothReady}`);
  console.log(`  P2 sees me.ready=${p2ReceivedStateAfterP2Fill.me?.ready}, opp.ready=${p2ReceivedStateAfterP2Fill.opponent?.ready}, bothReady=${p2ReceivedStateAfterP2Fill.bothReady}`);

  if (!p1ReceivedStateAfterP2Fill.me?.ready) {
    throw new Error('P1 me.ready is not true on P1');
  }
  if (!p1ReceivedStateAfterP2Fill.opponent?.ready) {
    throw new Error('P1 opponent.ready is not true on P1');
  }
  if (!p1ReceivedStateAfterP2Fill.bothReady) {
    throw new Error('P1 bothReady is not true on P1! Button would stay disabled!');
  }
  if (!p2ReceivedStateAfterP2Fill.bothReady) {
    throw new Error('P2 bothReady is not true on P2!');
  }

  console.log('✓ bothReady is TRUE on room owner P1! Start button becomes enabled!');

  // 5. Test Start Game
  let gameStarted = false;
  p1.once('room_state', (s) => {
    if (s.status === 'playing') {
      gameStarted = true;
    }
  });

  p1.emit('start_game', {
    roomCode,
    playerId: p1Id,
    sessionId: 'sess_alice_test',
  });

  await wait(300);

  if (!gameStarted) {
    throw new Error('Game failed to start after start_game event');
  }
  console.log('✓ Game successfully started by owner!');

  p1.disconnect();
  p2.disconnect();
  console.log('✓ All readiness tests passed!\n');
  process.exit(0);
}

testReadinessFlow().catch((err) => {
  console.error('Readiness test failed:', err);
  process.exit(1);
});
