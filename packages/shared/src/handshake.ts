export interface HelloMessage {
  type: "forge-hello";
  version: string;
  platform: string;
  arch: string;
  pid: number;
}

export interface HelloAckMessage {
  type: "forge-hello-ack";
  version: string;
  clientId: string;
}
