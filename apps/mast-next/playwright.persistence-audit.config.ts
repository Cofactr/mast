import config from "./playwright.next.config";

const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer!];
const bridge = servers[0];
export default {
  ...config,
  webServer: [{ ...bridge, env: { ...bridge.env, MAST_NEXT_FIXTURE_SCENARIO: "cofactr" } }, ...servers.slice(1)],
};
