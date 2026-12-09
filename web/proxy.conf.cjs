// Live UI (ng serve, port 4200) forwards API and WebSocket calls to the RinAgent server.
// start.ps1 -Dev sets RINAGENT_PORT from workspaces.json; 4317 is the default.
const target = `http://localhost:${process.env.RINAGENT_PORT || 4317}`;
module.exports = {
  '/api': { target, secure: false },
  '/ws': { target, secure: false, ws: true },
};
