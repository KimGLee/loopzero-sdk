/** What a failure of the official MCP client is called in this SDK. @internal */
import {
  type ProtocolError,
  SdkError,
  SdkErrorCode,
  UnsupportedProtocolVersionError,
} from "@modelcontextprotocol/client";
import { NetworkError } from "../../errors.js";

/** The server answered a request with an error. */
export function rpcError(name: string, error: ProtocolError): NetworkError {
  return new NetworkError(`MCP ${name} returned an error: ${error.message}`, {
    code: "mcp_rpc_error",
    cause: error,
  });
}

export function closedError(name: string, cause: unknown): NetworkError {
  return new NetworkError(`MCP ${name} closed`, { code: "mcp_closed", cause });
}

/** The connection failed because the two sides share no revision. */
export function isRevisionRefusal(error: unknown): error is Error {
  return (
    (error instanceof SdkError && error.code === SdkErrorCode.EraNegotiationFailed) ||
    error instanceof UnsupportedProtocolVersionError ||
    (error instanceof Error && error.message.startsWith("Server's protocol version is not"))
  );
}

export function revisionError(name: string, offered: string, error: Error): NetworkError {
  return new NetworkError(
    `MCP ${name} does not speak a protocol version this client offered (${offered}): ${error.message}`,
    { code: "mcp_protocol_unsupported", cause: error },
  );
}

function isSpawnError(error: unknown): error is NodeJS.ErrnoException {
  return (
    error instanceof Error && (error as NodeJS.ErrnoException).syscall?.startsWith("spawn") === true
  );
}

/** A failure of a server process other than a missed deadline. */
export function processError(name: string, error: unknown, overflowed: boolean): unknown {
  if (isSpawnError(error)) {
    return new NetworkError(`MCP ${name} process could not be started: ${error.message}`, {
      code: "mcp_crashed",
      cause: error,
    });
  }
  if (!(error instanceof SdkError)) return error;
  if (overflowed) {
    return new NetworkError(`MCP ${name} exceeded stdout buffer limit`, {
      code: "mcp_buffer_overflow",
    });
  }
  const gone = [SdkErrorCode.ConnectionClosed, SdkErrorCode.NotConnected, SdkErrorCode.SendFailed];
  if (!gone.includes(error.code)) return error;
  return new NetworkError(`MCP ${name} disconnected`, { code: "mcp_disconnected", cause: error });
}
