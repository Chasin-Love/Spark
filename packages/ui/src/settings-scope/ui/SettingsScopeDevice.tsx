import { createContext, useContext, type ReactNode } from "react";
import type { SettingsScopeDevice } from "@/settings-scope/contract.js";

interface SettingsScopeDeviceContextValue {
  device: SettingsScopeDevice;
  /** Whether this device has a "User" (old-format remotes, Direct URL, and remotes on Web / phone have none). */
  userAvailable: boolean;
}

const SettingsScopeDeviceContext = createContext<SettingsScopeDeviceContextValue>({
  device: { kind: "local" },
  userAvailable: true,
});

/**
 * The scope menu inside the edit form lists only the "User" and projects of the current device of its section:
 * the form's write target is resolved by the section as "the same device", and the form cannot switch across devices.
 */
export function SettingsScopeDeviceProvider({
  device,
  userAvailable = true,
  children,
}: {
  device: SettingsScopeDevice;
  userAvailable?: boolean;
  children?: ReactNode;
}) {
  return (
    <SettingsScopeDeviceContext.Provider value={{ device, userAvailable }}>
      {children}
    </SettingsScopeDeviceContext.Provider>
  );
}

export function useSettingsScopeDevice(): SettingsScopeDeviceContextValue {
  return useContext(SettingsScopeDeviceContext);
}
