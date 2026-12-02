const { spawn } = require('child_process');
const path = require('path');

const serverProc = spawn('node', [path.join(__dirname, '..', 'server.js')], {
  stdio: 'inherit',
});

// Wait 1.5s for server to start, then run tests
setTimeout(() => {
  const testProc = spawn('node', [path.join(__dirname, 'test_game.js')], {
    stdio: 'inherit',
  });

  testProc.on('exit', (code) => {
    if (code !== 0) {
      serverProc.kill();
      process.exit(code);
    }

    // Run readiness test
    const readyProc = spawn('node', [path.join(__dirname, 'test_readiness.js')], {
      stdio: 'inherit',
    });

    readyProc.on('exit', (readyCode) => {
      if (readyCode !== 0) {
        serverProc.kill();
        process.exit(readyCode);
      }

      // Now run reconnect test
      const reconnectProc = spawn('node', [path.join(__dirname, 'test_reconnect_isolated.js')], {
        stdio: 'inherit',
      });

      reconnectProc.on('exit', (rcCode) => {
        serverProc.kill();
        process.exit(rcCode || 0);
      });
    });
  });
}, 1500);

process.on('SIGINT', () => {
  serverProc.kill();
  process.exit(0);
});
