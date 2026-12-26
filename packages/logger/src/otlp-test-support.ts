export function requestBody(init: RequestInit | undefined): Promise<string> {
  const response = new Response(init?.body)
  if (new Headers(init?.headers).get('content-encoding') === 'gzip' && response.body) {
    return new Response(
      response.body.pipeThrough(new DecompressionStream('gzip'))
    ).text()
  }
  return response.text()
}
