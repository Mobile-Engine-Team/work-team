const LOOPBACK_IPV4 = "127.0.0.1";

function appendLoopbackIpv4(value) {
  const original = String(value ?? "").trim();
  const alreadyBypassed = original
    .split(",")
    .some((entry) => entry.trim() === LOOPBACK_IPV4);
  if (alreadyBypassed) return original;
  return original ? `${original},${LOOPBACK_IPV4}` : LOOPBACK_IPV4;
}

/**
 * Keep OpenCode's loopback HTTP calls off ambient enterprise proxies without
 * rewriting the user's existing no_proxy syntax. Both casings are populated
 * because proxy clients differ on which one they prefer.
 *
 * @param {NodeJS.ProcessEnv} env
 * @returns {NodeJS.ProcessEnv}
 */
export function applyOpencodeLoopbackNoProxyEnv(env) {
  const lower = env.no_proxy ?? env.NO_PROXY;
  const upper = env.NO_PROXY ?? env.no_proxy;
  env.no_proxy = appendLoopbackIpv4(lower);
  env.NO_PROXY = appendLoopbackIpv4(upper);
  return env;
}
