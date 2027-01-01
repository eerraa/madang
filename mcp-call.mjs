// One request to an MCP server: every request says for itself which protocol it speaks and who sends it.
export const PROTOCOL = '2026-07-28';
export const META = {
  version: 'io.modelcontextprotocol/protocolVersion', client: 'io.modelcontextprotocol/clientInfo',
  capabilities: 'io.modelcontextprotocol/clientCapabilities', server: 'io.modelcontextprotocol/serverInfo',
};

export function mcpRequest(method, params = {}, id = 1, client = 'madang') {
  return {
    headers: {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': PROTOCOL, 'Mcp-Method': method,
      ...(typeof params.name === 'string' && { 'Mcp-Name': params.name }),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params: { ...params,
      _meta: { ...params._meta, [META.version]: PROTOCOL, [META.client]: { name: client, version: '1' }, [META.capabilities]: {} } } }),
  };
}
