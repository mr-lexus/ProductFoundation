import {
  type ReferenceDurableProbeCreateInput,
  referenceDurableProbeCreateRpcContract,
  type SystemPingInput,
  systemPingRpcContract
} from "@app/contracts";
import {
  callRpcProcedure,
  type RpcCallOptions,
  type RpcClientConfig
} from "@product-foundation/rpc-client";

export function createApiClient(config: RpcClientConfig & { fetch: typeof fetch }) {
  return {
    createReferenceProbe(input: ReferenceDurableProbeCreateInput, idempotencyKey: string) {
      return callRpcProcedure(config, referenceDurableProbeCreateRpcContract, input, {
        idempotencyKey
      });
    },
    pingSystem(input: SystemPingInput, options: RpcCallOptions = {}) {
      return callRpcProcedure(config, systemPingRpcContract, input, options);
    }
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
