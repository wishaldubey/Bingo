/**
 * BINGO 2-Player Realtime Duel - Frontend Client
 * Pure Vanilla JS + Socket.IO + Web Audio API
 */

// ==========================================================================
// 1. STATE & INITIALIZATION
// ==========================================================================
const STORAGE_KEY_SESSION = 'bingo_duel_session_id';
const STORAGE_KEY_NAME = 'bingo_duel_player_name';
const STORAGE_KEY_ROOM = 'bingo_duel_last_room';
const STORAGE_KEY_SOUND = 'bingo_duel_sound_enabled';

// Client State
const state = {
  socket: null,
  sessionId: getOrCreateSessionId(),
  playerName: localStorage.getItem(STORAGE_KEY_NAME) || 'Player',
  currentRoomCode: null,
  isOwner: false,
  soundEnabled: localStorage.getItem(STORAGE_KEY_SOUND) !== 'false',
  
  // Setup grid state
  setupGrid: Array.from({ length: 5 }, () => Array(5).fill(null)),
  setupNextNum: 1,
  isReady: false,

  // Active game state from server
  roomState: null,
  calledNumbersSet: new Set(),
  
  // Tab view for post-game reveal
  activeRevealTab: 'me', // 'me' | 'opp'
};

function getOrCreateSessionId() {
  // Use sessionStorage so multiple tabs in the same browser have independent sessions
  let id = sessionStorage.getItem(STORAGE_KEY_SESSION);
  if (!id) {
    id = 'sess_' + Date.now() + '_' + Math.random().toString(36).substring(2, 10);
    sessionStorage.setItem(STORAGE_KEY_SESSION, id);
  }
  return id;
}

// ==========================================================================
// 2. AUDIO SYNTHESIZER (WEB AUDIO API - ZERO ASSET DEPENDENCY)
// ==========================================================================
class SoundFX {
  constructor() {
    this.ctx = null;
  }

  init() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume();
    }
  }

  playTone(freq, type = 'sine', duration = 0.1, delay = 0, gain = 0.15) {
    if (!state.soundEnabled) return;
    try {
      this.init();
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      const t = this.ctx.currentTime + delay;

      osc.type = type;
      osc.frequency.setValueAtTime(freq, t);

      g.gain.setValueAtTime(gain, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + duration);

      osc.connect(g);
      g.connect(this.ctx.destination);

      osc.start(t);
      osc.stop(t + duration);
    } catch (e) {
      // Audio autoplay policy fallback
    }
  }

  click() {
    this.playTone(600, 'triangle', 0.05, 0, 0.1);
  }

  placeNumber(n) {
    // Pitch rises slightly with each placed number
    const baseFreq = 300 + (n * 16);
    this.playTone(baseFreq, 'square', 0.08, 0, 0.08);
  }

  callNumber() {
    this.playTone(520, 'square', 0.08, 0, 0.15);
    this.playTone(780, 'square', 0.12, 0.07, 0.15);
  }

  lineComplete() {
    // Fanfare chords
    const notes = [440, 554.37, 659.25, 880];
    notes.forEach((freq, idx) => {
      this.playTone(freq, 'triangle', 0.25, idx * 0.08, 0.2);
    });
  }

  victory() {
    const melody = [
      { f: 523.25, d: 0.12, t: 0 },
      { f: 659.25, d: 0.12, t: 0.12 },
      { f: 783.99, d: 0.12, t: 0.24 },
      { f: 1046.50, d: 0.35, t: 0.36 },
      { f: 783.99, d: 0.12, t: 0.52 },
      { f: 1046.50, d: 0.5, t: 0.65 },
    ];
    melody.forEach((note) => {
      this.playTone(note.f, 'square', note.d, note.t, 0.15);
    });
  }

  defeat() {
    const notes = [400, 370, 340, 300];
    notes.forEach((freq, idx) => {
      this.playTone(freq, 'sawtooth', 0.25, idx * 0.14, 0.15);
    });
  }
}

const sounds = new SoundFX();

// ==========================================================================
// 3. HAPTICS & SCREEN SHAKE
// ==========================================================================
function triggerHapticFeedback() {
  if ('vibrate' in navigator) {
    try {
      navigator.vibrate([200]);
    } catch (e) {
      // Ignore vibration error
    }
  }
  // Fallback / complement: CSS Screen Shake
  triggerScreenShake();
}

function triggerScreenShake() {
  document.body.classList.remove('shake-effect');
  // Trigger DOM reflow to restart animation
  void document.body.offsetWidth;
  document.body.classList.add('shake-effect');
  setTimeout(() => {
    document.body.classList.remove('shake-effect');
  }, 450);
}

// ==========================================================================
// 4. CONFETTI EFFECT (NEOBRUTALIST RECTANGLES)
// ==========================================================================
class Confetti {
  constructor(canvasId) {
    this.canvas = document.getElementById(canvasId);
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;
    this.particles = [];
    this.animationId = null;
    this.colors = ['#FFDE59', '#FF6B9D', '#4D96FF', '#6BCB77', '#FF9F43', '#121212'];
    
    if (this.canvas) {
      this.resize();
      window.addEventListener('resize', () => this.resize());
    }
  }

  resize() {
    if (!this.canvas) return;
    this.canvas.width = window.innerWidth;
    this.canvas.height = window.innerHeight;
  }

  fire(count = 90) {
    if (!this.canvas || !this.ctx) return;
    this.resize();
    this.particles = [];
    for (let i = 0; i < count; i++) {
      this.particles.push({
        x: this.canvas.width / 2 + (Math.random() - 0.5) * 200,
        y: this.canvas.height / 2 + (Math.random() - 0.5) * 50,
        vx: (Math.random() - 0.5) * 14,
        vy: -Math.random() * 14 - 6,
        size: Math.random() * 12 + 8,
        color: this.colors[Math.floor(Math.random() * this.colors.length)],
        rotation: Math.random() * 360,
        rotSpeed: (Math.random() - 0.5) * 10,
        gravity: 0.45,
      });
    }

    if (!this.animationId) {
      this.loop();
    }
  }

  loop() {
    if (!this.ctx || !this.canvas) return;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.x += p.vx;
      p.y += p.vy;
      p.vy += p.gravity;
      p.rotation += p.rotSpeed;

      this.ctx.save();
      this.ctx.translate(p.x, p.y);
      this.ctx.rotate((p.rotation * Math.PI) / 180);
      this.ctx.fillStyle = p.color;
      this.ctx.strokeStyle = '#121212';
      this.ctx.lineWidth = 2;
      this.ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.6);
      this.ctx.strokeRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.6);
      this.ctx.restore();

      if (p.y > this.canvas.height + 50) {
        this.particles.splice(i, 1);
      }
    }

    if (this.particles.length > 0) {
      this.animationId = requestAnimationFrame(() => this.loop());
    } else {
      this.animationId = null;
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
  }
}

let confetti = null;

// ==========================================================================
// 5. TOAST NOTIFICATIONS
// ==========================================================================
function showToast(title, message, type = 'info', duration = 3500) {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.innerHTML = `
    <div class="toast-title">${escapeHTML(title)}</div>
    <div class="toast-msg">${escapeHTML(message)}</div>
  `;

  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(120%)';
    toast.style.transition = 'all 0.25s ease';
    setTimeout(() => {
      toast.remove();
    }, 260);
  }, duration);
}

function escapeHTML(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ==========================================================================
// 6. VIEW NAVIGATION (SINGLE-PAGE APPLICATION)
// ==========================================================================
const screens = {
  home: document.getElementById('screen-home'),
  lobby: document.getElementById('screen-lobby'),
  game: document.getElementById('screen-game'),
  result: document.getElementById('screen-result'),
};

function switchView(viewName) {
  Object.keys(screens).forEach((name) => {
    if (screens[name]) {
      screens[name].classList.remove('active');
    }
  });

  if (screens[viewName]) {
    screens[viewName].classList.add('active');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

// ==========================================================================
// 7. SETUP PHASE LOGIC
// ==========================================================================
function initSetupGrid() {
  const container = document.getElementById('setup-grid');
  if (!container) return;
  container.innerHTML = '';

  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 5; c++) {
      const cell = document.createElement('div');
      cell.className = 'grid-cell empty';
      cell.dataset.row = r;
      cell.dataset.col = c;
      cell.setAttribute('role', 'button');
      cell.setAttribute('tabindex', '0');

      const val = state.setupGrid[r][c];
      if (val !== null) {
        cell.className = 'grid-cell filled';
        cell.textContent = val;
      }

      cell.addEventListener('click', () => handleSetupCellClick(r, c));
      container.appendChild(cell);
    }
  }

  updateSetupStatusUI();
}

function countPlacedCells() {
  let count = 0;
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 5; c++) {
      if (state.setupGrid[r][c] !== null && state.setupGrid[r][c] !== undefined) {
        count++;
      }
    }
  }
  return count;
}

function handleSetupCellClick(row, col) {
  // If already placed 25 or cell is already filled, ignore
  if (state.setupGrid[row][col] !== null) return;
  if (state.setupNextNum > 25) return;

  sounds.init();
  sounds.placeNumber(state.setupNextNum);

  state.setupGrid[row][col] = state.setupNextNum;
  state.setupNextNum++;

  const filledCount = countPlacedCells();
  const isComplete = filledCount === 25;
  state.isReady = isComplete;

  // Render updated grid cell
  const container = document.getElementById('setup-grid');
  const index = row * 5 + col;
  const cell = container.children[index];
  if (cell) {
    cell.className = 'grid-cell filled';
    cell.textContent = state.setupGrid[row][col];
  }

  updateSetupStatusUI();

  // Send update to server with playerId and sessionId
  if (state.socket && state.currentRoomCode) {
    state.socket.emit('update_grid', {
      roomCode: state.currentRoomCode,
      playerId: state.roomState?.me?.id,
      sessionId: state.sessionId,
      grid: state.setupGrid,
      filledCount,
      ready: state.isReady,
    });
  }

  if (isComplete) {
    sounds.lineComplete();
    showToast('GRID READY!', 'All 25 numbers placed. Ready for battle!', 'success');
  }
}

function resetSetupGrid() {
  sounds.click();
  state.setupGrid = Array.from({ length: 5 }, () => Array(5).fill(null));
  state.setupNextNum = 1;
  state.isReady = false;
  initSetupGrid();

  if (state.socket && state.currentRoomCode) {
    state.socket.emit('reset_grid', {
      roomCode: state.currentRoomCode,
      playerId: state.roomState?.me?.id,
      sessionId: state.sessionId,
    });
  }
}

function quickFillGrid() {
  sounds.click();
  const nums = Array.from({ length: 25 }, (_, i) => i + 1);
  // Fisher-Yates shuffle
  for (let i = nums.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [nums[i], nums[j]] = [nums[j], nums[i]];
  }

  let idx = 0;
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 5; c++) {
      state.setupGrid[r][c] = nums[idx++];
    }
  }

  state.setupNextNum = 26;
  state.isReady = true;
  initSetupGrid();
  sounds.lineComplete();

  if (state.socket && state.currentRoomCode) {
    state.socket.emit('update_grid', {
      roomCode: state.currentRoomCode,
      playerId: state.roomState?.me?.id,
      sessionId: state.sessionId,
      grid: state.setupGrid,
      filledCount: 25,
      ready: true,
    });
  }

  showToast('RANDOMIZED!', 'Board auto-filled with numbers 1 to 25!', 'success');
}

function updateSetupStatusUI() {
  const nextNumBadge = document.getElementById('setup-next-num');
  const instruction = document.getElementById('setup-instruction');
  const filledCount = countPlacedCells();

  if (nextNumBadge) {
    nextNumBadge.textContent = state.setupNextNum <= 25 ? state.setupNextNum : 'DONE';
  }

  if (instruction) {
    if (state.isReady) {
      instruction.textContent = 'Awesome! Your 5×5 grid is full and ready.';
    } else {
      instruction.textContent = `Tap empty cells to place ${state.setupNextNum} of 25`;
    }
  }

  // Update "You" status badge in lobby
  const meStatus = document.getElementById('lobby-player-me-status');
  if (meStatus) {
    if (state.isReady) {
      meStatus.className = 'player-badge badge-green';
      meStatus.textContent = 'READY ✓';
    } else {
      meStatus.className = 'player-badge badge-orange';
      meStatus.textContent = `${filledCount}/25 FILLED`;
    }
  }
}

// ==========================================================================
// 8. GAME SCREEN LOGIC (TURN, BOARD & PROGRESS)
// ==========================================================================
function renderGameBoard() {
  const container = document.getElementById('game-grid');
  if (!container || !state.roomState || !state.roomState.me || !state.roomState.me.grid) return;

  const myGrid = state.roomState.me.grid;
  const calledSet = state.calledNumbersSet;
  const isMyTurn = state.roomState.currentTurnPlayerId === state.roomState.me.id;
  const completedLines = state.roomState.me.completedLines || [];

  // Identify cells that are part of a completed line to highlight
  const lineCells = new Set();
  completedLines.forEach((lineId) => {
    if (lineId.startsWith('row-')) {
      const r = parseInt(lineId.split('-')[1], 10);
      for (let c = 0; c < 5; c++) lineCells.add(`${r}-${c}`);
    } else if (lineId.startsWith('col-')) {
      const c = parseInt(lineId.split('-')[1], 10);
      for (let r = 0; r < 5; r++) lineCells.add(`${r}-${c}`);
    } else if (lineId === 'diag-main') {
      for (let i = 0; i < 5; i++) lineCells.add(`${i}-${i}`);
    } else if (lineId === 'diag-anti') {
      for (let i = 0; i < 5; i++) lineCells.add(`${i}-${4 - i}`);
    }
  });

  container.innerHTML = '';

  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 5; c++) {
      const num = myGrid[r][c];
      const isCrossed = calledSet.has(num);
      const isLineMember = lineCells.has(`${r}-${c}`);

      const cell = document.createElement('div');
      cell.className = 'grid-cell';
      cell.textContent = num;
      cell.dataset.number = num;

      if (isCrossed) {
        cell.classList.add('crossed');
      } else if (!isMyTurn) {
        cell.classList.add('not-my-turn');
      }

      if (isLineMember) {
        cell.classList.add('line-member');
      }

      // Click to call number on own turn
      if (!isCrossed && isMyTurn) {
        cell.addEventListener('click', () => callNumber(num));
      }

      container.appendChild(cell);
    }
  }

  // Update Turn Banner
  const turnBanner = document.getElementById('game-turn-banner');
  const turnText = document.getElementById('game-turn-text');
  if (turnBanner && turnText) {
    if (isMyTurn) {
      turnBanner.className = 'card turn-banner my-turn tilt-left';
      turnText.textContent = '⭐ YOUR TURN! CALL A NUMBER';
    } else {
      const oppName = state.roomState.opponent ? state.roomState.opponent.name : 'Opponent';
      turnBanner.className = 'card turn-banner opp-turn tilt-right';
      turnText.textContent = `⏳ ${oppName.toUpperCase()}'S TURN... WAITING`;
    }
  }

  // Update BINGO Letters Progress
  updateBingoLettersProgress();
}

function updateBingoLettersProgress() {
  if (!state.roomState) return;

  const myLineCount = state.roomState.me?.lineCount || 0;

  // My BINGO letters (0 = none, 1 = B, 2 = B-I, 3 = B-I-N, 4 = B-I-N-G, 5 = B-I-N-G-O)
  const myTiles = document.querySelectorAll('#my-bingo-letters .bingo-tile');
  myTiles.forEach((tile, index) => {
    if (index < myLineCount) {
      tile.classList.add('struck');
    } else {
      tile.classList.remove('struck');
    }
  });

  const myCountBadge = document.getElementById('game-my-lines-count');
  if (myCountBadge) {
    myCountBadge.textContent = `${Math.min(5, myLineCount)}/5 LINES`;
  }

  // Name in progress header
  const myName = document.getElementById('game-my-name');
  if (myName) myName.textContent = state.roomState.me?.name || 'You';
}

function callNumber(num) {
  if (!state.socket || !state.currentRoomCode) return;
  sounds.callNumber();
  state.socket.emit('call_number', {
    roomCode: state.currentRoomCode,
    number: num,
  });
}

// ==========================================================================
// 9. RESULT SCREEN & BOARD REVEAL
// ==========================================================================
function renderResultScreen() {
  if (!state.roomState) return;

  const heroCard = document.getElementById('result-hero-card');
  const emoji = document.getElementById('result-emoji');
  const title = document.getElementById('result-title');
  const reason = document.getElementById('result-reason');
  const myLinesScore = document.getElementById('result-my-lines');
  const oppLinesScore = document.getElementById('result-opp-lines');

  const isWinner = state.roomState.winnerId === state.roomState.me?.id;

  if (isWinner) {
    sounds.victory();
    confetti.fire(120);
    heroCard.className = 'card result-card bg-green tilt-left';
    emoji.textContent = '🏆';
    title.textContent = 'BINGO! YOU WON!';
  } else {
    sounds.defeat();
    heroCard.className = 'card result-card bg-pink tilt-right';
    emoji.textContent = '💔';
    title.textContent = 'DEFEAT!';
  }

  reason.textContent = state.roomState.winReason || 'Game completed.';
  myLinesScore.textContent = `${state.roomState.me?.lineCount || 0} / 5`;
  oppLinesScore.textContent = `${state.roomState.opponent?.lineCount || 0} / 5`;

  // Rematch request status
  const rematchBtn = document.getElementById('btn-rematch');
  const rematchText = document.getElementById('rematch-status-text');
  const myAccepted = state.roomState.rematchRequests?.includes(state.roomState.me?.id);
  const oppAccepted = state.roomState.rematchRequests?.includes(state.roomState.opponent?.id);

  if (myAccepted && !oppAccepted) {
    rematchBtn.disabled = true;
    rematchBtn.textContent = '⏳ WAITING FOR OPPONENT...';
    rematchText.textContent = 'You accepted the rematch. Waiting for opponent to accept.';
  } else {
    rematchBtn.disabled = false;
    rematchBtn.textContent = '🔄 PLAY AGAIN';
    if (oppAccepted) {
      rematchText.textContent = `${state.roomState.opponent.name} wants a rematch! Tap to accept.`;
    } else {
      rematchText.textContent = 'Both players must accept to play again with a new grid.';
    }
  }

  renderRevealGrid();
}

function renderRevealGrid() {
  const container = document.getElementById('reveal-grid-container');
  if (!container || !state.roomState) return;

  const gridToShow = state.activeRevealTab === 'me'
    ? state.roomState.me?.grid
    : state.roomState.opponent?.grid;

  container.innerHTML = '';

  if (!gridToShow) {
    container.innerHTML = '<div style="grid-column: span 5; text-align: center; padding: 20px;">Board not available.</div>';
    return;
  }

  const calledSet = state.calledNumbersSet;

  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 5; c++) {
      const num = gridToShow[r][c];
      const isCrossed = calledSet.has(num);

      const cell = document.createElement('div');
      cell.className = 'grid-cell';
      cell.textContent = num;

      if (isCrossed) {
        cell.classList.add('crossed');
      }

      container.appendChild(cell);
    }
  }
}

// ==========================================================================
// 10. SOCKET.IO EVENT HANDLERS & ROOM STATE SYNC
// ==========================================================================
function initSocket() {
  const connBanner = document.getElementById('conn-banner');
  const connBannerText = document.getElementById('conn-banner-text');

  // Cold start banner shown initially until connected
  if (connBanner) {
    connBanner.style.display = 'flex';
  }

  const socket = io({
    reconnection: true,
    reconnectionAttempts: 25,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    timeout: 15000,
  });

  state.socket = socket;

  socket.on('connect', () => {
    console.log('[Socket] Connected! ID:', socket.id);
    if (connBanner) {
      connBanner.style.display = 'none';
    }

    // Check if we should auto-reconnect to an existing room
    const savedRoom = localStorage.getItem(STORAGE_KEY_ROOM);
    if (savedRoom && state.sessionId) {
      console.log(`[Socket] Attempting session reconnect to room: ${savedRoom}`);
      socket.emit('reconnect_session', {
        roomCode: savedRoom,
        sessionId: state.sessionId,
      });
    }
  });

  socket.on('disconnect', (reason) => {
    console.warn('[Socket] Disconnected:', reason);
    if (connBanner && connBannerText) {
      connBannerText.textContent = 'Reconnecting to server...';
      connBanner.style.display = 'flex';
    }
  });

  socket.on('connect_error', (err) => {
    console.warn('[Socket] Connection error:', err.message);
    if (connBanner && connBannerText) {
      connBannerText.textContent = 'Waking up server... (free tier spin up)';
      connBanner.style.display = 'flex';
    }
  });

  socket.on('error_message', ({ message }) => {
    sounds.click();
    showToast('ALERT', message, 'error');
    const joinError = document.getElementById('join-error');
    if (joinError) {
      joinError.textContent = message;
      joinError.style.display = 'block';
    }
  });

  socket.on('toast_message', ({ title, message, type }) => {
    showToast(title, message, type || 'info');
  });

  socket.on('room_created', ({ roomCode, playerId, sessionId }) => {
    state.currentRoomCode = roomCode;
    state.isOwner = true;
    localStorage.setItem(STORAGE_KEY_ROOM, roomCode);
    showToast('ROOM CREATED', `Code: ${roomCode}. Waiting for friend to join!`, 'success');
  });

  socket.on('room_joined', ({ roomCode, playerId, sessionId }) => {
    state.currentRoomCode = roomCode;
    state.isOwner = false;
    localStorage.setItem(STORAGE_KEY_ROOM, roomCode);
    showToast('ROOM JOINED', `Successfully joined room ${roomCode}!`, 'success');
  });

  socket.on('reconnect_success', ({ roomCode, playerId, sessionId }) => {
    state.currentRoomCode = roomCode;
    localStorage.setItem(STORAGE_KEY_ROOM, roomCode);
    showToast('RECONNECTED', `Restored session in room ${roomCode}`, 'success');
  });

  socket.on('reconnect_failed', () => {
    localStorage.removeItem(STORAGE_KEY_ROOM);
    state.currentRoomCode = null;
    switchView('home');
  });

  // Full Room State Sync Broadcast from Server
  socket.on('room_state', (roomData) => {
    syncRoomState(roomData);
  });

  // Specific gameplay events
  socket.on('number_called', ({ calledNumber, callerId, callerName, nextTurnPlayerId }) => {
    state.calledNumbersSet.add(calledNumber);

    const tickerNum = document.getElementById('last-called-badge');
    const tickerName = document.getElementById('last-caller-text');
    if (tickerNum) tickerNum.textContent = calledNumber;
    if (tickerName) {
      const isMe = callerId === state.roomState?.me?.id;
      tickerName.textContent = isMe ? 'Called by YOU' : `Called by ${callerName}`;
    }

    // If opponent called number, vibrate device and trigger screen shake!
    const isOpponent = callerId !== state.roomState?.me?.id;
    if (isOpponent) {
      triggerHapticFeedback();
      sounds.callNumber();
      showToast('OPPONENT CALLED', `${callerName} called number ${calledNumber}!`, 'warning', 2500);
    } else {
      sounds.callNumber();
    }
  });

  socket.on('game_over', ({ winnerId, winnerName, winReason, calledNumbers }) => {
    if (calledNumbers) {
      state.calledNumbersSet = new Set(calledNumbers);
    }
    setTimeout(() => {
      switchView('result');
      renderResultScreen();
    }, 600);
  });
}

function syncRoomState(roomData) {
  const prevOppReady = Boolean(state.roomState?.opponent?.ready);
  state.roomState = roomData;
  state.currentRoomCode = roomData.roomCode;
  state.calledNumbersSet = new Set(roomData.calledNumbers || []);
  state.isOwner = roomData.ownerId === roomData.me?.id;

  // Restore local setup grid if server already has it (e.g. on reconnect)
  if (roomData.me?.grid && (!state.isReady || state.setupNextNum === 1)) {
    state.setupGrid = roomData.me.grid;
    state.setupNextNum = 26;
    state.isReady = true;
    initSetupGrid();
  }

  // Notify if opponent just became ready
  const currentOppReady = Boolean(roomData.opponent?.ready);
  if (!prevOppReady && currentOppReady) {
    sounds.lineComplete();
    showToast('OPPONENT READY!', `${roomData.opponent.name} completed their grid!`, 'success');
  }

  // Synchronize view according to server status
  if (roomData.status === 'lobby') {
    switchView('lobby');
    updateLobbyUI(roomData);
  } else if (roomData.status === 'playing') {
    switchView('game');
    updateGameUI(roomData);
  } else if (roomData.status === 'gameover') {
    switchView('result');
    renderResultScreen();
  }
}

function updateLobbyUI(room) {
  // Update Room Code & Badges
  const codeElem = document.getElementById('lobby-room-code');
  if (codeElem) codeElem.textContent = room.roomCode;

  const roleBadge = document.getElementById('role-badge');
  if (roleBadge) {
    roleBadge.textContent = state.isOwner ? 'HOST' : 'GUEST';
    roleBadge.className = state.isOwner ? 'badge badge-purple' : 'badge badge-green';
  }

  // Me Status
  const meNameElem = document.getElementById('lobby-player-me-name');
  if (meNameElem) meNameElem.textContent = room.me?.name || 'You';

  const meStatusElem = document.getElementById('lobby-player-me-status');
  if (meStatusElem) {
    if (room.me?.ready) {
      meStatusElem.className = 'player-badge badge-green';
      meStatusElem.textContent = 'READY ✓';
    } else {
      meStatusElem.className = 'player-badge badge-orange';
      meStatusElem.textContent = `${room.me?.filledCount || 0}/25 FILLED`;
    }
  }

  // Opponent Status
  const oppNameElem = document.getElementById('lobby-player-opp-name');
  const oppStatusElem = document.getElementById('lobby-player-opp-status');
  if (room.opponent) {
    if (oppNameElem) oppNameElem.textContent = room.opponent.name;
    if (oppStatusElem) {
      if (!room.opponent.connected) {
        oppStatusElem.className = 'player-badge badge-gray';
        oppStatusElem.textContent = 'DISCONNECTED';
      } else if (room.opponent.ready) {
        oppStatusElem.className = 'player-badge badge-green';
        oppStatusElem.textContent = 'READY ✓';
      } else {
        oppStatusElem.className = 'player-badge badge-orange';
        oppStatusElem.textContent = `FILLING (${room.opponent.filledCount || 0}/25)`;
      }
    }
  } else {
    if (oppNameElem) oppNameElem.textContent = 'Waiting for friend...';
    if (oppStatusElem) {
      oppStatusElem.className = 'player-badge badge-gray';
      oppStatusElem.textContent = 'WAITING';
    }
  }

  // Start Button (Host only)
  const startBtn = document.getElementById('btn-start-game');
  const startHint = document.getElementById('start-game-hint');
  const bothReady = Boolean(
    room.bothReady ||
    (room.opponent && room.me?.ready && room.opponent?.ready)
  );

  if (startBtn && startHint) {
    if (state.isOwner) {
      startBtn.style.display = 'inline-flex';
      startHint.style.display = 'block';

      if (!room.opponent) {
        startBtn.disabled = true;
        startBtn.classList.remove('btn-ready-pulse');
        startBtn.textContent = '⏳ WAITING FOR OPPONENT TO JOIN';
        startHint.textContent = 'Share the room code or link with a friend to begin.';
      } else if (!bothReady) {
        startBtn.disabled = true;
        startBtn.classList.remove('btn-ready-pulse');
        if (!room.me?.ready && !room.opponent?.ready) {
          startBtn.textContent = '⏳ BOTH PLAYERS MUST COMPLETE GRIDS';
          startHint.textContent = `You: ${room.me?.filledCount || 0}/25 | Opponent: ${room.opponent?.filledCount || 0}/25`;
        } else if (!room.me?.ready && room.opponent?.ready) {
          startBtn.textContent = '⏳ COMPLETE YOUR GRID TO START';
          startHint.textContent = `Opponent is READY! Fill your remaining numbers (${room.me?.filledCount || 0}/25).`;
        } else if (room.me?.ready && !room.opponent?.ready) {
          startBtn.textContent = '⏳ WAITING FOR OPPONENT TO FINISH';
          startHint.textContent = `You are READY! Waiting for ${room.opponent.name} (${room.opponent.filledCount || 0}/25).`;
        }
      } else {
        startBtn.disabled = false;
        startBtn.classList.add('btn-ready-pulse');
        startBtn.textContent = '★ START BINGO BATTLE! ★';
        startHint.textContent = 'All players ready! Tap to start.';
      }
    } else {
      // Guest view
      startBtn.style.display = 'inline-flex';
      startBtn.disabled = true;
      startBtn.classList.remove('btn-ready-pulse');
      if (bothReady) {
        startBtn.textContent = '⏳ WAITING FOR HOST TO START GAME';
        startHint.textContent = 'Both players ready! Waiting for host to press Start.';
      } else if (room.me?.ready && !room.opponent?.ready) {
        startBtn.textContent = '⏳ WAITING FOR HOST TO FINISH GRID';
        startHint.textContent = `You are ready! Waiting for host (${room.opponent?.filledCount || 0}/25).`;
      } else {
        startBtn.textContent = '⏳ COMPLETE YOUR GRID';
        startHint.textContent = `Place all 25 numbers to become ready (${room.me?.filledCount || 0}/25).`;
      }
    }
  }
}

function updateGameUI(room) {
  const roomTag = document.getElementById('game-room-code');
  if (roomTag) roomTag.textContent = room.roomCode;

  renderGameBoard();
}

// ==========================================================================
// 11. DOM EVENT LISTENERS & BINDINGS
// ==========================================================================
document.addEventListener('DOMContentLoaded', () => {
  confetti = new Confetti('confetti-canvas');

  // Load saved player nickname
  const nameInput = document.getElementById('player-name-input');
  if (nameInput) {
    nameInput.value = state.playerName;
    nameInput.addEventListener('input', (e) => {
      state.playerName = e.target.value.trim() || 'Player';
      localStorage.setItem(STORAGE_KEY_NAME, state.playerName);
    });
  }

  // Check URL query param ?room=CODE
  const urlParams = new URLSearchParams(window.location.search);
  const roomParam = urlParams.get('room');
  if (roomParam) {
    const joinInput = document.getElementById('join-code-input');
    if (joinInput) {
      joinInput.value = roomParam.toUpperCase().substring(0, 5);
    }
  }

  // Toggle Sound Button
  const soundBtn = document.getElementById('sound-toggle-btn');
  if (soundBtn) {
    soundBtn.textContent = state.soundEnabled ? '🔊' : '🔇';
    soundBtn.addEventListener('click', () => {
      state.soundEnabled = !state.soundEnabled;
      localStorage.setItem(STORAGE_KEY_SOUND, state.soundEnabled ? 'true' : 'false');
      soundBtn.textContent = state.soundEnabled ? '🔊' : '🔇';
      sounds.click();
    });
  }

  // Home: Create Room Button
  const btnCreate = document.getElementById('btn-create-room');
  if (btnCreate) {
    btnCreate.addEventListener('click', () => {
      sounds.init();
      sounds.click();
      if (!state.socket || !state.socket.connected) {
        showToast('CONNECTING', 'Connecting to server, please wait...', 'warning');
        return;
      }
      resetSetupGrid();
      state.socket.emit('create_room', {
        playerName: state.playerName,
        sessionId: state.sessionId,
      });
    });
  }

  // Home: Join Room Button
  const btnJoin = document.getElementById('btn-join-room');
  const joinInput = document.getElementById('join-code-input');
  if (btnJoin && joinInput) {
    const handleJoin = () => {
      sounds.init();
      sounds.click();
      const code = joinInput.value.trim().toUpperCase();
      if (!code || code.length < 5) {
        showToast('INVALID CODE', 'Please enter a valid 5-character room code.', 'error');
        return;
      }
      if (!state.socket || !state.socket.connected) {
        showToast('CONNECTING', 'Connecting to server, please wait...', 'warning');
        return;
      }
      resetSetupGrid();
      state.socket.emit('join_room', {
        roomCode: code,
        playerName: state.playerName,
        sessionId: state.sessionId,
      });
    };

    btnJoin.addEventListener('click', handleJoin);
    joinInput.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') handleJoin();
    });
  }

  // Copy Code Button
  const btnCopy = document.getElementById('btn-copy-code');
  if (btnCopy) {
    btnCopy.addEventListener('click', () => {
      sounds.click();
      if (!state.currentRoomCode) return;
      navigator.clipboard.writeText(state.currentRoomCode).then(() => {
        const orig = btnCopy.textContent;
        btnCopy.textContent = '✓ COPIED!';
        showToast('COPIED!', `Room code ${state.currentRoomCode} copied to clipboard!`, 'success');
        setTimeout(() => {
          btnCopy.textContent = orig;
        }, 2000);
      });
    });
  }

  // Share Link Button
  const btnShare = document.getElementById('btn-share-link');
  if (btnShare) {
    btnShare.addEventListener('click', () => {
      sounds.click();
      if (!state.currentRoomCode) return;
      const shareUrl = `${window.location.origin}${window.location.pathname}?room=${state.currentRoomCode}`;
      if (navigator.share) {
        navigator.share({
          title: 'Join my Bingo duel!',
          text: `Join my BINGO duel with room code: ${state.currentRoomCode}`,
          url: shareUrl,
        }).catch(() => {});
      } else {
        navigator.clipboard.writeText(shareUrl).then(() => {
          showToast('LINK COPIED!', 'Invite link copied to clipboard!', 'success');
        });
      }
    });
  }

  // Setup: Reset & Quick Fill
  const btnReset = document.getElementById('btn-reset-grid');
  if (btnReset) btnReset.addEventListener('click', resetSetupGrid);

  const btnQuickFill = document.getElementById('btn-quick-fill');
  if (btnQuickFill) btnQuickFill.addEventListener('click', quickFillGrid);

  // Setup: Start Game Button (Owner only)
  const btnStart = document.getElementById('btn-start-game');
  if (btnStart) {
    btnStart.addEventListener('click', () => {
      sounds.init();
      sounds.click();
      if (state.socket && state.currentRoomCode) {
        state.socket.emit('start_game', {
          roomCode: state.currentRoomCode,
          playerId: state.roomState?.me?.id,
          sessionId: state.sessionId,
        });
      }
    });
  }

  // Leave Room Buttons
  const handleLeave = () => {
    sounds.click();
    if (confirm('Are you sure you want to leave this room?')) {
      if (state.socket && state.currentRoomCode) {
        state.socket.emit('leave_room', { roomCode: state.currentRoomCode });
      }
      localStorage.removeItem(STORAGE_KEY_ROOM);
      state.currentRoomCode = null;
      state.roomState = null;
      switchView('home');
    }
  };

  const btnLeaveLobby = document.getElementById('btn-leave-lobby');
  if (btnLeaveLobby) btnLeaveLobby.addEventListener('click', handleLeave);

  const btnLeaveGame = document.getElementById('btn-leave-game');
  if (btnLeaveGame) btnLeaveGame.addEventListener('click', handleLeave);

  // Result Screen: Play Again (Rematch)
  const btnRematch = document.getElementById('btn-rematch');
  if (btnRematch) {
    btnRematch.addEventListener('click', () => {
      sounds.init();
      sounds.click();
      if (state.socket && state.currentRoomCode) {
        resetSetupGrid();
        state.socket.emit('request_rematch', {
          roomCode: state.currentRoomCode,
          playerId: state.roomState?.me?.id,
          sessionId: state.sessionId,
        });
        btnRematch.disabled = true;
        btnRematch.textContent = '⏳ WAITING FOR OPPONENT...';
      }
    });
  }

  // Result Screen: Home Button
  const btnResultHome = document.getElementById('btn-result-home');
  if (btnResultHome) {
    btnResultHome.addEventListener('click', () => {
      sounds.click();
      if (state.socket && state.currentRoomCode) {
        state.socket.emit('leave_room', { roomCode: state.currentRoomCode });
      }
      localStorage.removeItem(STORAGE_KEY_ROOM);
      state.currentRoomCode = null;
      state.roomState = null;
      switchView('home');
    });
  }

  // Reveal Tabs (Your Board vs Opponent's Board)
  const tabMy = document.getElementById('tab-my-board');
  const tabOpp = document.getElementById('tab-opp-board');
  if (tabMy && tabOpp) {
    tabMy.addEventListener('click', () => {
      sounds.click();
      state.activeRevealTab = 'me';
      tabMy.classList.add('active');
      tabOpp.classList.remove('active');
      renderRevealGrid();
    });

    tabOpp.addEventListener('click', () => {
      sounds.click();
      state.activeRevealTab = 'opp';
      tabOpp.classList.add('active');
      tabMy.classList.remove('active');
      renderRevealGrid();
    });
  }

  // Initialize Setup Grid and Socket
  initSetupGrid();
  initSocket();
});
