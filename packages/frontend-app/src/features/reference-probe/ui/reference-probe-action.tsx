import type { ReferenceDurableProbeCreateInput } from "@app/contracts";
import { RpcClientError } from "@product-foundation/rpc-client";
import { useMutation } from "@tanstack/react-query";
import { useApiClient } from "../../../shared/api/api-client-provider";

interface ProbeCommand {
  readonly input: ReferenceDurableProbeCreateInput;
  readonly idempotencyKey: string;
}

export function ReferenceProbeAction() {
  const client = useApiClient();
  const mutation = useMutation({
    mutationFn: (command: ProbeCommand) =>
      client.createReferenceProbe(command.input, command.idempotencyKey),
    retry: false,
    networkMode: "always"
  });
  const retryCommand =
    mutation.isError &&
    mutation.error instanceof RpcClientError &&
    (mutation.error.retryable ||
      mutation.error.code === "INVALID_RESPONSE" ||
      mutation.error.code === "REQUEST_ABORTED")
      ? mutation.variables
      : undefined;

  return (
    <details>
      <summary>Test a durable write</summary>
      <p className="reference-probe__hint">
        Requires a database and global data scope. This creates a reference probe.
      </p>
      <button
        className="reference-probe__button"
        type="button"
        disabled={mutation.isPending}
        onClick={() =>
          mutation.mutate(
            retryCommand ?? {
              input: { id: crypto.randomUUID(), value: "browser-reference-probe" },
              idempotencyKey: crypto.randomUUID()
            }
          )
        }
      >
        {retryCommand ? "Retry the same probe" : "Create probe"}
      </button>
      <p className="reference-probe__result" role="status">
        {mutation.isPending && "Sending probe…"}
        {mutation.isError &&
          (retryCommand ? "The write has not been confirmed." : mutation.error.message)}
        {mutation.isSuccess &&
          `Saved probe ${mutation.data.data.id} at ${mutation.data.data.createdAt}`}
      </p>
    </details>
  );
}
