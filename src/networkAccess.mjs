import { networkInterfaces } from "node:os";

const PHYSICAL_INTERFACE_PATTERN = /^(?:en\d+|eth\d+|enp\w+|ens\w+|eno\w+|wlan\w+|wl\w+)$/i;
const VIRTUAL_INTERFACE_PATTERN = /^(?:lo|utun|tun|tap|awdl|llw|bridge|br-|docker|veth|vmnet|vboxnet)/i;

export function currentNetworkAccess(interfaces = networkInterfaces()) {
  const candidates = [];
  for (const [interfaceName, entries] of Object.entries(interfaces || {})) {
    for (const entry of entries || []) {
      if (!isUsableIpv4(entry)) continue;
      candidates.push({
        interface: interfaceName,
        address: entry.address,
        virtual: VIRTUAL_INTERFACE_PATTERN.test(interfaceName),
        priority: PHYSICAL_INTERFACE_PATTERN.test(interfaceName) ? 0 : 1,
      });
    }
  }

  const physical = candidates.filter((entry) => !entry.virtual);
  const selected = (physical.length ? physical : candidates)
    .sort((left, right) => left.priority - right.priority || left.interface.localeCompare(right.interface))
    .map(({ priority: _priority, virtual: _virtual, ...entry }) => entry);

  return {
    preferredAddress: selected[0]?.address || null,
    addresses: selected,
  };
}

function isUsableIpv4(entry) {
  const family = typeof entry?.family === "string" ? entry.family : entry?.family === 4 ? "IPv4" : "";
  return family === "IPv4"
    && entry?.internal !== true
    && typeof entry?.address === "string"
    && entry.address !== "0.0.0.0";
}
