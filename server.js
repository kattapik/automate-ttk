require('./env');
const { buildServer } = require('./dist/server/server/index.js');
const port = Number(process.env.PORT || 3456);
buildServer()
  .listen({ host: '127.0.0.1', port })
  .then(() => {
    console.log('Open http://localhost:' + port);
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
