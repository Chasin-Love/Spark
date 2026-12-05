import type { IncomingMessage, ServerResponse } from "node:http";
import type { ApiClient } from "@spark/shared";

/** Reuse the existing share contract fake; publish, preview and continuation all stay on the isolated test control plane. */
export async function createConversationShareMockRoute() {
  // Root cause: only the first preflight request loads the contract fake, and a Windows cold load exceeds the UI wait budget.
  // Wait for the module to be ready before the server listens; keep the test-time URL loading, avoiding compiling into the product or crossing the TS rootDir.
  const fixtureUrl = new URL(
    "../../../../services/test/helpers/conversationShareMockApiClient.ts",
    import.meta.url,
  );
  const { ConversationShareMockApiClient } = await import(fixtureUrl.href);
  let client: ApiClient | undefined;
  return async (request: IncomingMessage, response: ServerResponse): Promise<boolean> => {
    if (!request.url?.startsWith("/api/v1/shares")) return false;
    const origin = `http://${request.headers.host}`;
    client ??= new ConversationShareMockApiClient({
      shareBaseUrl: `${origin}/cn/share`,
      contentBlockVersions: { workflow: 2, "tool-presentation": 1 },
    });
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const headers = Object.fromEntries(
      Object.entries(request.headers).flatMap(([name, value]) =>
        typeof value === "string" ? [[name, value]] : [],
      ),
    );
    const bytes = Buffer.concat(chunks);
    // The HTTP upload is binary multipart; converting to UTF-8 loses the FormData type and breaks the file digest.
    // Restore the FormData the service contract fake received with a standard parser; JSON requests keep the original string.
    const body = request.headers["content-type"]?.startsWith("multipart/form-data")
      ? await new Response(bytes, { headers }).formData()
      : bytes.toString("utf8");
    const result = await client!.request(new URL(request.url, origin), {
      method: request.method,
      headers,
      ...(chunks.length ? { body } : {}),
    });
    response.writeHead(result.status, Object.fromEntries(result.headers));
    response.end(Buffer.from(await result.arrayBuffer()));
    return true;
  };
}
