import type { HandoffServerMessage } from "./handoff-protocol";

type Bridge = {
  onservicecallback: (response: string) => void;
  call: (uri: string, body: string) => void;
  cancel: () => void;
};

type Incoming = { event: "join" | "leave" | "frame"; clientId: number; raw?: string };
type Response = Incoming | { event: "ready"; ip: string } | { event: "changed" };
type State = "off" | "starting" | "noAddress" | "failed" | { ip: string };

export function webOsSetupTransport() {
  let receive: ((frame: Incoming) => void) | undefined;
  const publishing = new Set<Bridge>();
  const base = "luna://app.harbor.tv.setup/";
  const bridge = () =>
    new (window as unknown as { PalmServiceBridge: new () => Bridge }).PalmServiceBridge();
  return {
    subscribe(fn: (frame: Incoming) => void) {
      receive = fn;
      return () => {
        if (receive === fn) receive = undefined;
      };
    },
    publish(frame: HandoffServerMessage) {
      const request = bridge();
      publishing.add(request);
      request.onservicecallback = () => publishing.delete(request);
      request.call(base + "publish", JSON.stringify({ frame }));
    },
    open(change: (state: State) => void) {
      let stream: Bridge | undefined;
      let retry = 0;
      function disconnect() {
        window.clearTimeout(retry);
        const old = stream;
        stream = undefined;
        old?.cancel();
      }
      function connect() {
        disconnect();
        if (document.hidden) {
          change("off");
          return;
        }
        change("starting");
        function failed(reason: "failed" | "noAddress") {
          disconnect();
          change(reason);
          retry = window.setTimeout(connect, 5000);
        }
        try {
          const current = bridge();
          stream = current;
          retry = window.setTimeout(() => failed("failed"), 8000);
          current.onservicecallback = (raw) => {
            if (current !== stream) return;
            const response = JSON.parse(raw) as Response & {
              returnValue: boolean;
              errorText?: string;
            };
            if (!response.returnValue) {
              failed(response.errorText === "noAddress" ? "noAddress" : "failed");
              return;
            }
            if (response.event === "ready") {
              window.clearTimeout(retry);
              change({ ip: response.ip });
            } else if (response.event === "changed") connect();
            else receive?.(response);
          };
          current.call(base + "open", JSON.stringify({ subscribe: true }));
        } catch {
          failed("failed");
        }
      }
      connect();
      document.addEventListener("visibilitychange", connect);
      return () => {
        document.removeEventListener("visibilitychange", connect);
        disconnect();
      };
    },
  };
}
export type WebOsSetupTransport = ReturnType<typeof webOsSetupTransport>;
export type WebOsSetupState = State;
