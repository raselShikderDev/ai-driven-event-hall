import { app } from './app';
import { apiConfig } from './config';

const server = app.listen(apiConfig.port, apiConfig.host, () => {
  console.log('EventHall API listening on http://' + apiConfig.host + ':' + apiConfig.port);
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('Received ' + signal + '; closing API server.');
  server.close((error?: Error) => {
    if (error) {
      console.error('API server shutdown failed.', error);
      process.exitCode = 1;
    }
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
