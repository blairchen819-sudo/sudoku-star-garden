import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { request } from 'node:http';

const project = 'sudoku-direct-synthetic';
const context = JSON.parse(execFileSync('docker', ['context', 'inspect'], { encoding: 'utf8' }))[0];
const socket = new URL(context.Endpoints.docker.Host);
assert.equal(socket.protocol, 'unix:', 'Use a local Unix Docker socket');
const docker = (method, path, body) => new Promise((resolve, reject) => {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const headers = payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {};
  const req = request({ socketPath: socket.pathname, path, method, headers }, response => {
    let text = '';
    response.setEncoding('utf8');
    response.on('data', chunk => { text += chunk; });
    response.on('end', () => {
      if (response.statusCode >= 400) return reject(new Error(`Docker ${method} ${path} returned ${response.statusCode}`));
      resolve(text ? JSON.parse(text) : null);
    });
  });
  req.on('error', reject);
  req.end(payload);
});

// Docker Desktop can override the bridge's IPv4 default for published ports.
// Recreate only this synthetic stack's published containers, preserving volumes.
for (const [service, port, hostPort] of [['kong', '8443/tcp', '54621'], ['db', '5432/tcp', '54622']]) {
  const name = 'supabase_' + service + '_' + project;
  const container = await docker('GET', '/containers/' + name + '/json');
  assert.equal(container.Name, '/' + name);
  const networkMode = container.HostConfig.NetworkMode;
  assert.ok(['sudoku-direct-loopback', 'supabase_network_' + project].includes(networkMode));
  const bindings = container.HostConfig.PortBindings;
  assert.deepEqual(Object.keys(bindings), [port]);
  assert.equal(bindings[port][0].HostPort, hostPort);
  if (bindings[port][0].HostIp === '127.0.0.1') continue;
  const network = container.NetworkSettings.Networks[networkMode];
  assert.ok(network.Aliases.includes(service));
  assert.ok(container.Mounts.every(mount => mount.Type === 'bind' || mount.Type === 'volume'));
  const config = {
    ...container.Config,
    HostConfig: { ...container.HostConfig, PortBindings: { [port]: [{ HostIp: '127.0.0.1', HostPort: hostPort }] } },
    NetworkingConfig: { EndpointsConfig: { [networkMode]: { Aliases: network.Aliases } } },
  };
  // An automatically set hostname identifies the old container; use its new ID.
  if (config.Hostname === container.Id.slice(0, 12)) config.Hostname = '';
  await docker('POST', '/containers/' + container.Id + '/stop?t=5');
  await docker('DELETE', '/containers/' + container.Id + '?v=false');
  const replacement = await docker('POST', '/containers/create?name=' + name, config);
  await docker('POST', '/containers/' + replacement.Id + '/start');
  console.log(name + ' listening at 127.0.0.1:' + hostPort);
}
