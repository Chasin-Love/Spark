import type { WebRemoteControlFailure, WebRemoteControlV2QrParams } from "@spark/shared";
import type { WebRemoteControlRelayV2Device } from "@spark/shared/web-remote-relay";
import type { WebOAuthProviderId } from "#src/auth/contract.js";
import type { WebAuthService } from "#src/auth/contract.js";

export interface WebRemoteControlDeviceGroup {
  deviceMid: string;
  name?: string;
  /** relay meta.platform (darwin / win32 / linux etc.), falling back to the locally remembered platform when offline. */
  platform?: string;
  onlineConnections: WebRemoteControlRelayV2Device[];
}

/** display info of an online device this machine has seen; at least one of name / platform is non-empty. */
export interface KnownDevice {
  name?: string;
  platform?: string;
}

/** read-only display data for the device page's account row; not a login fact - the login gate still goes by JWT. */
export interface WebRemoteControlDeviceListAccount {
  displayName: string;
  avatarUrl?: string;
  provider: WebOAuthProviderId;
}

export type WebRemoteControlDeviceListView = {
  kind: "devices";
  devices: WebRemoteControlDeviceGroup[];
  loading: boolean;
  error: boolean;
  account?: WebRemoteControlDeviceListAccount;
};

export type WebRemoteControlEntryView =
  | { kind: "callback" | "login" }
  | WebRemoteControlDeviceListView
  | { kind: "failure"; failure: WebRemoteControlFailure };

export interface WebRemoteControlEntryConnection {
  params: WebRemoteControlV2QrParams & { deviceSid: string };
  signal: AbortSignal;
  getToken(signal: AbortSignal): Promise<string>;
  onPaired(): void;
  onFailure(failure: WebRemoteControlFailure): void;
}

export interface WebRemoteControlEntryOptions {
  // browser location/history/storage are injected through existing boundaries; no second copy of login facts is stored.
  auth: Pick<
    WebAuthService,
    | "getSparkJwtToken"
    | "getSessionRevision"
    | "subscribeSessionChange"
    | "getActiveAccount"
    | "startLogin"
    | "logout"
  >;
  getHref(): string;
  replaceHref(href: string): void;
  storage: Pick<Storage, "getItem" | "setItem">;
  locale: "zh-CN" | "en-US";
  devices(jwt: string, signal: AbortSignal): Promise<WebRemoteControlRelayV2Device[]>;
  subscribeVisible(listener: () => void): () => void;
  loginOptions?: Parameters<WebAuthService["startLogin"]>[0];
  token(jwt: string, signal: AbortSignal): Promise<string>;
  connect(connection: WebRemoteControlEntryConnection): void;
  onView(view: WebRemoteControlEntryView): void;
}

export type * from "#src/web-remote-control/contracts/transport.js";
