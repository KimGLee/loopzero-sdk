/** `loopzero-sandbox-modal`: an agent's commands in a Modal Sandbox. */

export {
  type EphemeralModalSpec,
  type EphemeralRunOptions,
  type ModalImageSpec,
  type ModalNetwork,
  withEphemeralModalSandbox,
} from "./ephemeral.js";
export {
  type CallModalFunctionOptions,
  callModalFunction,
  ModalCallError,
} from "./function-call.js";
export type {
  ModalClientLike,
  ModalFunctionCallLike,
  ModalImageLike,
  ModalProcess,
  ModalSandbox,
  ModalSandboxCreateParams,
} from "./modal-client.js";
export { connectModalSandbox, type ModalSandboxOptions } from "./modal-sandbox.js";
