# App control reverse RPC

\`appControlProtocol\` defines twelve dedicated methods, each with a strict input/result schema. The model only fills input; callerSessionId and callId are injected by the CLI tool run context, and the Host must verify session identity and authorization over the actual live connection, never treating wire fields themselves as permission.

Success is \`{ ok: true, result }\`; domain rejection is \`{ ok: false, error: { code, message } }\`. No arbitrary service/method executor is provided; App/CLI references are isolated by their own discriminant schemas.

\`appControl/cancel\` cancels only in-flight calls and wait subscriptions of the same calling session, not the target execution. Requests and replies follow the existing CLI requestClient reverse RPC; ordinary model input may not swap tool sets or self-declare bypass.
