// Core-facing remote gateway control adapter.
//
// The actual WebSocket transport lives in the built-in gateway transport
// provider running inside the dedicated binary transport worker. This module
// keeps the existing `peer:gateway` API/status shape and attaches a compatible
// adapter on `peerStore.gateway` so the peer layer dials gateway channels
// through NetworkService instead of a hard-coded Link implementation.

const links = new Map();

export function attachGatewayAdapter(owner, network) {
  const adapter = {
    get nodes() {
      return network.builtinGatewayNodes().map((node) => ({
        id: node.id,
        name: node.name,
        platform: node.platform,
        enabled: node.enabled !== false,
        ...(node.publicKey ? { publicKey: node.publicKey } : {}),
        ...(node.capabilities?.length ? { capabilities: node.capabilities } : {}),
      }));
    },
    async dial(peerId) {
      return network.openChannel(peerId, { kind: "peer" });
    },
    status() {
      return network.builtinGatewayStatus();
    },
  };
  owner.peerStore.gateway = adapter;
  return adapter;
}

function validateGatewayAddress(value) {
  if (typeof value !== "string" || value.length > 512) {
    throw new Error("请输入 HTTPS 网关地址");
  }
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("请输入 HTTPS 网关地址");
  }
  return url;
}

export async function disconnectGateway(owner) {
  const entries = owner ? [owner] : [...links.keys()];
  for (const current of entries) {
    const hadLink = links.has(current);
    if (!hadLink && owner) {
      const hasAdapter = Boolean(current?.peerStore?.gateway || current?.network?.gatewayConfig);
      if (!hasAdapter) continue;
    }
    links.delete(current);
    try {
      delete current.peerStore.gateway;
    } catch {
      /* ignore */
    }
    if (current?.network) {
      try {
        await current.network.disconnectGateway();
      } catch {
        /* ignore */
      }
    }
  }
}

export async function gateway(owner, options) {
  const network = owner?.network || null;
  if (options === undefined) {
    if (!network) return { active: false, nodes: [] };
    return network.builtinGatewayStatus();
  }
  if (options === null) {
    await disconnectGateway(owner);
    return { active: false, nodes: [] };
  }
  const url = validateGatewayAddress(options?.address);
  if (!network) throw new Error("网络服务不可用");
  await disconnectGateway(owner);
  const adapter = attachGatewayAdapter(owner, network);
  links.set(owner, { url: url.href, adapter });
  try {
    await network.connectGateway({ address: url.href });
  } catch (error) {
    // Keep the configured status visible to the UI (like the old Link, which
    // stayed active and reported an error) unless address validation failed.
    return {
      active: true,
      online: false,
      address: url.href,
      nodes: [],
      error: error?.message ? String(error.message) : String(error),
    };
  }
  return network.builtinGatewayStatus();
}
