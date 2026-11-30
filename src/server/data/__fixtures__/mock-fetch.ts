// A stand-in for fetch in a test that would otherwise read a live feed. A request
// the route answers is served from memory; any other one throws and is listed in
// `unexpected`, which each test asserts is empty (the code under test may catch
// the error). Nothing here reaches the network.
export function mockFetch(route: (url: URL) => object | Response | undefined) {
  const served: URL[] = [];
  const unexpected: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const answer = route(url);
    if (answer === undefined) {
      unexpected.push(url.hostname + url.pathname + url.search);
      throw new Error("unexpected network request in a test: " + url.href);
    }
    served.push(url);
    return answer instanceof Response ? answer : Response.json(answer);
  }) as typeof fetch;
  return { served, unexpected };
}
